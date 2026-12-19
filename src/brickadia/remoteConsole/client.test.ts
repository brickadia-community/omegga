import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import net from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  type Answer,
  keyDigest,
  MAX_UNANSWERED,
  RemoteConsoleClient,
} from './client';
import {
  encodeFrame,
  type Frame,
  FrameDecoder,
  MAX_INSTANCE_FRAME,
  MAX_TOOL_FRAME,
} from './framing';
import { LogStart } from './types';

const KEY = '0123456789abcdef0123456789abcdef';
const NONCE = Buffer.from('000102030405060708090a0b0c0d0e0f', 'hex');
const PID = 10000;

/** One tool connection, seen from the instance side. */
class FakeConnection {
  socket: net.Socket;
  #decoder = new FrameDecoder(MAX_TOOL_FRAME);
  #frames: Frame[] = [];
  #waiters: ((frame: Frame) => void)[] = [];
  /** every byte the tool sent */
  received = Buffer.alloc(0);

  constructor(socket: net.Socket) {
    this.socket = socket;
    // the client resetting the connection is part of several tests
    socket.on('error', () => undefined);
    socket.on('data', chunk => {
      this.received = Buffer.concat([this.received, chunk]);
      for (const frame of this.#decoder.push(chunk)) {
        const waiter = this.#waiters.shift();
        if (waiter) waiter(frame);
        else this.#frames.push(frame);
      }
    });
  }

  next(): Promise<Frame> {
    const frame = this.#frames.shift();
    if (frame) return Promise.resolve(frame);
    return new Promise(resolve => this.#waiters.push(resolve));
  }

  /** frames received and not taken with next() yet */
  get backlog() {
    return this.#frames.length;
  }

  send(type: string, payload: Record<string, unknown>) {
    this.socket.write(encodeFrame(type, payload, MAX_INSTANCE_FRAME));
  }

  /** Hello, check the digest, then an accepting Verdict. */
  async handshake(pid = PID, line = 100) {
    this.send('H', { version: 4, nonce: NONCE, pid });
    const key = await this.next();
    expect(key.type).toBe('K');
    expect(Buffer.from(key.payload.digest as Uint8Array)).toEqual(
      keyDigest(KEY, NONCE),
    );
    this.send('V', { accepted: true, line, idle_ms: 3, build: 'test build' });
    return key.payload;
  }

  answer(request: number, value: unknown = '', status = 0, execution = 0) {
    this.send('A', { request, status, execution, value });
  }
}

class FakeInstance {
  server = net.createServer();
  #pending: FakeConnection[] = [];
  #waiters: ((conn: FakeConnection) => void)[] = [];
  connections: FakeConnection[] = [];

  async listen() {
    this.server.on('connection', socket => {
      const conn = new FakeConnection(socket);
      this.connections.push(conn);
      const waiter = this.#waiters.shift();
      if (waiter) waiter(conn);
      else this.#pending.push(conn);
    });
    this.server.listen(0, '127.0.0.1');
    await once(this.server, 'listening');
    return (this.server.address() as net.AddressInfo).port;
  }

  accept(): Promise<FakeConnection> {
    const conn = this.#pending.shift();
    if (conn) return Promise.resolve(conn);
    return new Promise(resolve => this.#waiters.push(resolve));
  }

  close() {
    for (const conn of this.connections) conn.socket.destroy();
    return new Promise(resolve => this.server.close(resolve));
  }
}

const hex = (s: string) => Buffer.from(s.replace(/\s+/g, ''), 'hex');
const ascii = (s: string) => Buffer.from(s, 'ascii');

describe('RemoteConsoleClient', () => {
  let fake: FakeInstance;
  let port: number;
  let client: RemoteConsoleClient;

  beforeEach(async () => {
    fake = new FakeInstance();
    port = await fake.listen();
  });

  afterEach(async () => {
    await client?.close();
    await fake.close();
  });

  /** A client connected through the fake's handshake. */
  async function connected(options: Partial<{ logStart: LogStart }> = {}) {
    client = new RemoteConsoleClient({ key: KEY, ...options });
    const result = client.connect('127.0.0.1', port);
    const conn = await fake.accept();
    const key = await conn.handshake();
    return { conn, key, result: await result };
  }

  it('matches the spec example for a wrong key, byte for byte', async () => {
    const hello = Buffer.concat([
      hex('2A 00 00 00  48  83'),
      hex('A7'),
      ascii('version'),
      hex('04'),
      hex('A5'),
      ascii('nonce'),
      hex('C4 10'),
      NONCE,
      hex('A3'),
      ascii('pid'),
      hex('CD 27 10'),
    ]);
    const verdict = Buffer.concat([
      hex('0C 00 00 00  56  81  A8'),
      ascii('accepted'),
      hex('C2'),
    ]);
    // our encoder writes the same bytes for both instance frames
    expect(encodeFrame('H', { version: 4, nonce: NONCE, pid: PID })).toEqual(
      hello,
    );
    expect(encodeFrame('V', { accepted: false })).toEqual(verdict);

    client = new RemoteConsoleClient({
      key: 'not the right key at all',
      logStart: LogStart.None,
    });
    const result = client.connect('127.0.0.1', port);
    const conn = await fake.accept();
    conn.socket.write(hello);
    await conn.next();

    const digest = createHmac('sha256', Buffer.from('not the right key at all'))
      .update(NONCE)
      .digest();
    expect(conn.received).toEqual(
      Buffer.concat([
        hex('36 00 00 00  4B  82  A6'),
        ascii('digest'),
        hex('C4 20'),
        digest,
        hex('A9'),
        ascii('log_start'),
        hex('03'),
      ]),
    );

    conn.socket.end(verdict);
    await expect(result).rejects.toThrow(/key rejected/);
    expect(client.connected).toBe(false);
  });

  it('connects with the right key and streams the log', async () => {
    client = new RemoteConsoleClient({ key: KEY, logStart: LogStart.Oldest });
    const result = client.connect('127.0.0.1', port);
    const conn = await fake.accept();
    const key = await conn.handshake(PID, 2);
    expect(key).toEqual({ digest: expect.any(Uint8Array), log_start: 0 });
    expect(await result).toEqual({
      pid: PID,
      line: 2,
      idleMs: 3,
      build: 'test build',
      resumed: false,
    });
    expect(client.connected).toBe(true);
    expect(client.pid).toBe(PID);

    const logs: unknown[] = [];
    client.on('log', frame => logs.push(frame));
    conn.send('L', {
      line: 0,
      execution: 0,
      verbosity: 5,
      category: 'LogInit',
      message: 'Build: x',
    });
    conn.send('L', {
      line: 1,
      execution: 0,
      verbosity: 3,
      category: 'LogNet',
      message: 'hi',
      future_field: [1, 2, 3],
    });
    await expect.poll(() => logs.length).toBe(2);
    expect(logs[1]).toEqual({
      line: 1,
      execution: 0,
      verbosity: 3,
      category: 'LogNet',
      message: 'hi',
    });
    expect(client.lastLine).toBe(1);
    expect(client.nextLine).toBe(2);
  });

  it('disconnects on a protocol version other than 4', async () => {
    client = new RemoteConsoleClient({ key: KEY });
    const result = client.connect('127.0.0.1', port);
    const conn = await fake.accept();
    conn.send('H', { version: 5, nonce: NONCE, pid: PID });
    await expect(result).rejects.toThrow(/version 5/);
    expect(conn.received.length).toBe(0);
  });

  it('times out a handshake with no Hello', async () => {
    client = new RemoteConsoleClient({ key: KEY, handshakeTimeout: 50 });
    const result = client.connect('127.0.0.1', port);
    await fake.accept();
    await expect(result).rejects.toThrow(/timed out/);
  });

  it('matches answers to requests by id, in any order', async () => {
    const { conn } = await connected();
    const a = client.exec('first');
    const b = client.eval('return 2', 'server');
    const c = client.info();

    const frames = [await conn.next(), await conn.next(), await conn.next()];
    expect(frames.map(f => [f.type, f.payload])).toEqual([
      ['R', { request: 1, verb: 'exec', text: 'first' }],
      ['R', { request: 2, verb: 'eval', world: 'server', text: 'return 2' }],
      ['R', { request: 3, verb: 'info' }],
    ]);

    conn.answer(3, { name: 'n', state: 'world' }, 0, 3);
    conn.answer(99, 'not ours');
    conn.answer(1, 'Command not recognized.', 1, 1);
    conn.answer(2, '2', 0, 2);

    expect(await a).toEqual({
      status: 1,
      execution: 1,
      value: 'Command not recognized.',
      blobs: [],
    });
    expect((await b).value).toBe('2');
    expect((await c).value).toEqual({ name: 'n', state: 'world' });
    expect(client.unanswered).toBe(0);
  });

  it('reads frames split into tiny chunks and many in one chunk', async () => {
    const { conn } = await connected();
    const lines: number[] = [];
    client.on('log', f => lines.push(f.line));

    const frames = Buffer.concat(
      Array.from({ length: 200 }, (_, i) =>
        encodeFrame('L', {
          line: i,
          execution: 0,
          verbosity: 5,
          category: 'LogTemp',
          message: `line ${i}`,
        }),
      ),
    );
    // first half in one write, second half 3 bytes at a time
    const half = Math.floor(frames.length / 2) + 1;
    conn.socket.write(frames.subarray(0, half));
    for (let i = half; i < frames.length; i += 3) {
      conn.socket.write(frames.subarray(i, i + 3));
      if (i % 300 === 0) await new Promise(r => setImmediate(r));
    }

    await expect.poll(() => lines.length).toBe(200);
    expect(lines).toEqual([...Array(200).keys()]);
  });

  it('emits Gap', async () => {
    const { conn } = await connected();
    const gap = once(client, 'gap');
    conn.send('G', { lines: 42 });
    expect(await gap).toEqual([42]);
  });

  it('ignores unknown message types', async () => {
    const { conn } = await connected();
    const answer = client.exec('x');
    await conn.next();
    conn.send('Z', { anything: 1 });
    conn.send('h', {});
    conn.answer(1, '');
    expect((await answer).status).toBe(0);
    expect(client.connected).toBe(true);
  });

  it('drops the connection on an oversized frame', async () => {
    const { conn } = await connected();
    const errors: Error[] = [];
    client.on('error', err => errors.push(err));
    const pending = expect(client.exec('x')).rejects.toThrow(/over/);
    // not events.once, which rejects on 'error'
    const closed = new Promise<void>(resolve => client.once('close', resolve));

    const head = Buffer.alloc(5);
    head.writeUInt32LE(MAX_INSTANCE_FRAME + 1, 0);
    head[4] = 'L'.charCodeAt(0);
    conn.socket.write(head);

    await closed;
    await pending;
    expect(errors).toHaveLength(1);
    expect(client.connected).toBe(false);
  });

  it('refuses an oversized request locally and stays connected', async () => {
    const { conn } = await connected();
    await expect(client.exec('x'.repeat(MAX_TOOL_FRAME))).rejects.toThrow(
      /over/,
    );
    const ok = client.exec('small');
    const frame = await conn.next();
    expect(frame.payload.text).toBe('small');
    conn.answer(frame.payload.request as number);
    expect((await ok).status).toBe(0);
  });

  it(`keeps at most ${MAX_UNANSWERED} requests unanswered`, async () => {
    const { conn } = await connected();
    const total = MAX_UNANSWERED + 44;
    const answers: Promise<Answer>[] = [];
    for (let i = 0; i < total; i++) answers.push(client.exec(`c${i}`));
    expect(client.unanswered).toBe(MAX_UNANSWERED);
    expect(client.queued).toBe(44);

    const first: Frame[] = [];
    for (let i = 0; i < MAX_UNANSWERED; i++) first.push(await conn.next());
    await new Promise(r => setTimeout(r, 20));
    expect(conn.backlog).toBe(0);

    // each answer frees a slot for one queued request, in order
    const seen = [...first];
    for (let answered = 0; answered < total; answered++) {
      const frame = seen[answered];
      conn.answer(frame.payload.request as number, frame.payload.text);
      if (seen.length < total) seen.push(await conn.next());
      expect(client.unanswered).toBeLessThanOrEqual(MAX_UNANSWERED);
    }
    expect(seen.map(f => f.payload.text)).toEqual(
      Array.from({ length: total }, (_, i) => `c${i}`),
    );
    const values = (await Promise.all(answers)).map(a => a.value);
    expect(values).toEqual(Array.from({ length: total }, (_, i) => `c${i}`));
    expect(client.queued).toBe(0);
  });

  it('rejects unanswered and queued requests when the connection closes', async () => {
    const { conn } = await connected();
    const answers = Array.from({ length: MAX_UNANSWERED + 1 }, () =>
      client.exec('x'),
    );
    conn.socket.destroy();
    const results = await Promise.allSettled(answers);
    expect(results.every(r => r.status === 'rejected')).toBe(true);
    await expect(client.exec('y')).rejects.toThrow(/not connected/);
  });

  it('answers queries with completions', async () => {
    const { conn } = await connected();
    const completions = client.query('br.server', 100);
    const frame = await conn.next();
    expect(frame).toEqual({
      type: 'Q',
      payload: { request: 1, offset: 100, text: 'br.server' },
    });
    conn.send('C', {
      request: 1,
      offset: 100,
      total: 101,
      entries: [{ name: 'br.Server.Status', value: '', help: 'Status' }],
    });
    expect(await completions).toEqual({
      offset: 100,
      total: 101,
      entries: [{ name: 'br.Server.Status', value: '', help: 'Status' }],
    });
  });

  it('attaches blobs to their answer', async () => {
    const { conn } = await connected();
    const shot = client.request('screenshot-data');
    await conn.next();
    conn.send('B', { request: 1, data: Buffer.from('png') });
    conn.answer(1, '/shots/a.png');
    const answer = await shot;
    expect(answer.blobs.map(b => Buffer.from(b).toString())).toEqual(['png']);
    expect(answer.value).toBe('/shots/a.png');
  });

  it('resumes the log after the last line on the same pid', async () => {
    const { conn } = await connected();
    expect(client.nextLine).toBe(100);
    conn.send('L', { line: 100, verbosity: 5, category: 'X', message: 'a' });
    conn.send('L', { line: 101, verbosity: 5, category: 'X', message: 'b' });
    await expect.poll(() => client.lastLine).toBe(101);
    conn.socket.destroy();
    await once(client, 'close');

    // same process: continue at 102
    let result = client.connect('127.0.0.1', port);
    let next = await fake.accept();
    expect(await next.handshake(PID, 150)).toEqual({
      digest: expect.any(Uint8Array),
      log_start: 2,
      line: 102,
    });
    expect((await result).resumed).toBe(true);
    await client.close();

    // a new process: back to the configured start
    result = client.connect('127.0.0.1', port);
    next = await fake.accept();
    expect((await next.handshake(PID + 1, 7)).log_start).toBe(1);
    expect((await result).resumed).toBe(false);
    expect(client.lastLine).toBeNull();
    expect(client.nextLine).toBe(7);
  });

  it('sends log_start 2 with the configured line', async () => {
    client = new RemoteConsoleClient({
      key: KEY,
      logStart: LogStart.FromLine,
      line: 55,
    });
    const result = client.connect('127.0.0.1', port);
    const conn = await fake.accept();
    expect(await conn.handshake()).toMatchObject({ log_start: 2, line: 55 });
    await result;
  });

  it('sends quit as a request', async () => {
    const { conn } = await connected();
    const quit = client.quit();
    expect((await conn.next()).payload).toEqual({ request: 1, verb: 'quit' });
    conn.answer(1, '');
    conn.socket.destroy();
    expect((await quit).status).toBe(0);
  });
});
