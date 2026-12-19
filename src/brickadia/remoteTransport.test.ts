import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  encodeFrame,
  type Frame,
  FrameDecoder,
  MAX_INSTANCE_FRAME,
  MAX_TOOL_FRAME,
} from './remoteConsole';
import RemoteTransport from './remoteTransport';

const KEY = '0123456789abcdef0123456789abcdef';
const PID = 4242;
/** when the game was spawned, in Unix seconds */
const SPAWNED = Math.floor(Date.now() / 1000);

/** The instance side of one connection: handshake, then scripted frames. */
class FakeGame {
  server = net.createServer();
  socket: net.Socket | null = null;
  #decoder = new FrameDecoder(MAX_TOOL_FRAME);
  #frames: Frame[] = [];
  #waiters: ((frame: Frame) => void)[] = [];
  #connected: (() => void)[] = [];
  /** the Key payload of every connection */
  keys: Record<string, unknown>[] = [];

  async listen() {
    this.server.on('connection', socket => {
      this.socket = socket;
      this.#decoder = new FrameDecoder(MAX_TOOL_FRAME);
      socket.on('error', () => undefined);
      socket.on('data', chunk => {
        for (const frame of this.#decoder.push(chunk)) {
          const waiter = this.#waiters.shift();
          if (waiter) waiter(frame);
          else this.#frames.push(frame);
        }
      });
      this.send('H', { version: 4, nonce: Buffer.alloc(16), pid: PID });
      this.next().then(key => {
        this.keys.push(key.payload);
        this.send('V', { accepted: true, line: 0, idle_ms: 0, build: 'x' });
        for (const resolve of this.#connected.splice(0)) resolve();
      });
    });
    this.server.listen(0, '127.0.0.1');
    await once(this.server, 'listening');
    return (this.server.address() as net.AddressInfo).port;
  }

  connected() {
    return new Promise<void>(resolve => this.#connected.push(resolve));
  }

  next(): Promise<Frame> {
    const frame = this.#frames.shift();
    if (frame) return Promise.resolve(frame);
    return new Promise(resolve => this.#waiters.push(resolve));
  }

  send(type: string, payload: Record<string, unknown>) {
    this.socket?.write(encodeFrame(type, payload, MAX_INSTANCE_FRAME));
  }

  log(line: number, execution: number, category: string, message: string) {
    this.send('L', { line, execution, verbosity: 5, category, message });
  }

  close() {
    this.socket?.destroy();
    return new Promise(resolve => this.server.close(resolve));
  }
}

describe('RemoteTransport', () => {
  let dir: string;
  let game: FakeGame;
  let port: number;
  let transport: RemoteTransport;
  let lines: string[];

  beforeEach(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'omegga-rc-'));
    game = new FakeGame();
    port = await game.listen();
    transport = new RemoteTransport(PID, KEY, SPAWNED, {
      recordDir: dir,
      pollInterval: 5,
    });
    lines = [];
    transport.on('line', line => lines.push(line));
  });

  afterEach(async () => {
    await transport.close();
    await game.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const recordFile = () => path.join(dir, `${PID}.txt`);
  const writeRecord = ({
    pid = PID,
    done = true,
    started = SPAWNED,
    recordPort = port,
  } = {}) =>
    writeFileSync(
      recordFile(),
      `pid=${pid}\nport=${recordPort}\nname=test\nstarted=${started}` +
        (done ? '\n' : ''),
    );

  /** a port with nothing listening on it */
  const deadPort = async () => {
    const server = net.createServer().listen(0, '127.0.0.1');
    await once(server, 'listening');
    const { port } = server.address() as net.AddressInfo;
    await new Promise(resolve => server.close(resolve));
    return port;
  };

  it('waits for a complete instance record with our pid', async () => {
    writeRecord({ done: false });
    const started = transport.start(5000);
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(transport.port).toBeNull();
    writeRecord();
    await started;
    expect(transport.port).toBe(port);
    expect(transport.connected).toBe(true);
  });

  it('ignores a record left by an earlier process with the same pid', async () => {
    writeRecord({ started: SPAWNED - 60, recordPort: await deadPort() });
    const started = transport.start(5000);
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(transport.port).toBeNull();
    // the game replaces it with its own
    writeRecord({ started: SPAWNED + 1 });
    await started;
    expect(transport.port).toBe(port);
  });

  it('takes a record that started just before the spawn time', async () => {
    writeRecord({ started: SPAWNED - 1 });
    await transport.start(5000);
    expect(transport.port).toBe(port);
  });

  it('reads the record again after a failed connection', async () => {
    writeRecord({ recordPort: await deadPort() });
    const started = transport.start(5000);
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(transport.connected).toBe(false);
    writeRecord();
    await started;
    expect(transport.port).toBe(port);
    expect(transport.connected).toBe(true);
  });

  it('removes its own record, and only its own', () => {
    writeRecord({ started: SPAWNED - 60 });
    transport.removeRecord();
    expect(existsSync(recordFile())).toBe(true);
    writeRecord();
    transport.removeRecord();
    expect(existsSync(recordFile())).toBe(false);
    // nothing left to remove
    transport.removeRecord();
  });

  it('takes the port from stdout when there is no record', async () => {
    const started = transport.start(5000);
    transport.offerStdoutLine(
      `[2026.11.26-20.40.04:216][0]LogBRRemoteConsole: Display: Remote console listening on port ${port}, for this machine only.`,
    );
    await started;
    expect(transport.port).toBe(port);
  });

  describe('behind a launch wrapper', () => {
    const WRAPPER = 1111;
    const keyFile = () => path.join(dir, 'Saved', 'RemoteConsole', 'key.txt');
    const wrapped = () =>
      new RemoteTransport(WRAPPER, KEY, SPAWNED, {
        recordDir: dir,
        pollInterval: 5,
        keyFile: keyFile(),
      });

    it('finds the game by the key file its record names', async () => {
      const other = path.join(dir, 'other', 'key.txt');
      writeFileSync(
        path.join(dir, '9999.txt'),
        `pid=9999\nport=1\nkeyfile=${other}\nstarted=${SPAWNED}\n`,
      );
      writeFileSync(
        recordFile(),
        `pid=${PID}\nport=${port}\nkeyfile=${keyFile()}\nstarted=${SPAWNED}\n`,
      );
      const t = wrapped();
      try {
        await t.start(5000);
        expect(t.port).toBe(port);
        expect(t.gamePid).toBe(PID);
        t.removeRecord();
        expect(existsSync(recordFile())).toBe(false);
        expect(existsSync(path.join(dir, '9999.txt'))).toBe(true);
      } finally {
        await t.close();
      }
    });

    it('takes the game pid from its Hello when only stdout had the port', async () => {
      const t = wrapped();
      try {
        const started = t.start(5000);
        t.offerStdoutLine(
          `LogBRRemoteConsole: Remote console listening on port ${port}`,
        );
        await started;
        expect(t.gamePid).toBe(PID);
        // the game's record, written later, is the one removed after a crash
        writeFileSync(
          recordFile(),
          `pid=${PID}\nport=${port}\nkeyfile=${keyFile()}\nstarted=${SPAWNED}\n`,
        );
        t.removeRecord();
        expect(existsSync(recordFile())).toBe(false);
      } finally {
        await t.close();
      }
    });

    it('still takes a record under the spawned pid', async () => {
      // a wrapper that execs in place; its key file path is spelled otherwise
      const t = new RemoteTransport(PID, KEY, SPAWNED, {
        recordDir: dir,
        pollInterval: 5,
        keyFile: keyFile(),
      });
      writeRecord();
      try {
        await t.start(5000);
        expect(t.gamePid).toBe(PID);
      } finally {
        await t.close();
      }
    });

    it('ignores an earlier start of the same server', () => {
      writeFileSync(
        recordFile(),
        `pid=${PID}\nport=${port}\nkeyfile=${keyFile()}\nstarted=${SPAWNED - 60}\n`,
      );
      const t = wrapped();
      t.removeRecord();
      expect(existsSync(recordFile())).toBe(true);
      expect(t.gamePid).toBeNull();
    });
  });

  it('rejects when nothing is found in time', async () => {
    await expect(transport.start(50)).rejects.toThrow(/instance record/);
  });

  it('collects output by execution and hides its own echo', async () => {
    writeRecord();
    // sent before the connection exists: it waits for it
    const capture = transport.execCapture('br.Server.Status');
    await transport.start(5000);

    const request = await game.next();
    expect(request.type).toBe('R');
    expect(request.payload).toMatchObject({
      verb: 'exec',
      text: 'br.Server.Status',
    });

    game.log(10, 0, 'LogBRRemoteConsole', '> br.Server.Status');
    game.log(11, 0, 'LogChat', 'someone: hi');
    game.log(12, 7, 'LogConsoleCommands', 'Server Name: test\nline two');
    // another tool's request, never answered to us
    game.log(13, 6, 'LogTemp', 'not ours');
    // someone else typing the same command echoes too
    game.log(14, 0, 'LogBRRemoteConsole', '> other');
    game.send('A', {
      request: request.payload.request,
      status: 0,
      execution: 7,
      value: '',
    });

    const info = { category: 'LogConsoleCommands', execution: 7 };
    expect(await capture).toEqual({
      status: 0,
      value: '',
      lines: ['LogConsoleCommands: Server Name: test', 'line two'],
      // the second line is text of the same message
      lineInfo: [
        { ...info, continuation: false },
        { ...info, continuation: true },
      ],
    });
    expect(lines).toEqual([
      'LogChat: someone: hi',
      'LogConsoleCommands: Server Name: test',
      'line two',
      'LogTemp: not ours',
      'LogBRRemoteConsole: > other',
    ]);
  });

  it('hides one echo per request when a command repeats', async () => {
    writeRecord();
    await transport.start(5000);
    const first = transport.exec('x');
    const second = transport.exec('x');
    const a = await game.next();
    const b = await game.next();

    game.log(1, 0, 'LogBRRemoteConsole', '> x');
    game.send('A', { request: a.payload.request, status: 0, execution: 1 });
    await first;
    game.log(2, 0, 'LogBRRemoteConsole', '> x');
    game.send('A', { request: b.payload.request, status: 0, execution: 2 });
    await second;
    // a third echo is not ours
    game.log(3, 0, 'LogBRRemoteConsole', '> x');
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(lines).toEqual(['LogBRRemoteConsole: > x']);
  });

  it('runs Luau and collects what it logged', async () => {
    writeRecord();
    await transport.start(5000);
    const result = transport.eval('print("hi") return 1 + 1');
    const request = await game.next();
    expect(request.payload).toMatchObject({
      verb: 'eval',
      text: 'print("hi") return 1 + 1',
    });
    game.log(1, 3, 'LogLuau', 'hi');
    game.send('A', {
      request: request.payload.request,
      status: 0,
      execution: 3,
      value: 'hi\n2',
    });
    expect(await result).toEqual({
      status: 0,
      value: 'hi\n2',
      lines: ['LogLuau: hi'],
      lineInfo: [{ continuation: false, category: 'LogLuau', execution: 3 }],
    });
  });

  it('returns the info map, and rejects with the reason otherwise', async () => {
    writeRecord();
    await transport.start(5000);
    const info = transport.info();
    let request = await game.next();
    expect(request.payload).toMatchObject({ verb: 'info' });
    game.send('A', {
      request: request.payload.request,
      status: 0,
      execution: 0,
      value: { name: 'test', state: 'world', players: 0 },
    });
    expect(await info).toEqual({ name: 'test', state: 'world', players: 0 });

    const missing = transport.info();
    request = await game.next();
    expect(request.payload).toMatchObject({ verb: 'info' });
    game.send('A', {
      request: request.payload.request,
      status: 3,
      execution: 0,
      value: 'the game is still starting',
    });
    await expect(missing).rejects.toThrow(/still starting/);
  });

  it('answers a query with the completions', async () => {
    writeRecord();
    await transport.start(5000);
    const completions = transport.query('server stat');
    const query = await game.next();
    expect(query.type).toBe('Q');
    expect(query.payload).toMatchObject({ text: 'server stat' });
    game.send('C', {
      request: query.payload.request,
      offset: 0,
      total: 1,
      entries: [{ name: 'br.Server.Status', value: '', help: 'Prints it' }],
    });
    expect(await completions).toEqual({
      offset: 0,
      total: 1,
      entries: [{ name: 'br.Server.Status', value: '', help: 'Prints it' }],
    });
  });

  it('reconnects to the same process and resumes the log', async () => {
    writeRecord();
    await transport.start(5000);
    game.log(0, 0, 'LogTemp', 'a');
    await new Promise(resolve => setTimeout(resolve, 20));

    const again = game.connected();
    game.socket?.destroy();
    await again;
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(transport.connected).toBe(true);
    // the Key asked to resume after line 0
    expect(game.keys[0]).toMatchObject({ log_start: 0 });
    expect(game.keys[1]).toMatchObject({ log_start: 2, line: 1 });
  });
});
