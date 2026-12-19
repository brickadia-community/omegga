/*
  Brickadia remote console client
  Authenticates with the console key, streams the log and runs requests
*/

import { createHmac } from 'node:crypto';
import EventEmitter from 'node:events';
import net from 'node:net';
import {
  encodeFrame,
  type Frame,
  FrameDecoder,
  MAX_INSTANCE_FRAME,
  MAX_KEY_FRAME,
} from './framing';
import {
  type AnswerStatus,
  type BlobFrame,
  type CompletionEntry,
  type Completions,
  type InstanceInfo,
  InstanceMessage,
  LogStart,
  type LogFrame,
  PROTOCOL_VERSION,
  ToolMessage,
  type Verb,
  type WorldSelector,
} from './types';

/** The instance stops reading from a tool with more unanswered requests. */
export const MAX_UNANSWERED = 256;

const MAX_REQUEST_ID = 0x7fffffff;

export interface RemoteConsoleOptions {
  /** the console key; only an HMAC of it is sent */
  key: string;
  /** which log lines a fresh connection starts with (default: only new ones) */
  logStart?: LogStart;
  /** first line to send when `logStart` is `FromLine` */
  line?: number;
  /**
   * When reconnecting to the same process (same `pid` in Hello), resume the
   * log after the last line seen instead of using `logStart` (default true).
   */
  resume?: boolean;
  /** ms to wait for Hello and Verdict (default 10 s) */
  handshakeTimeout?: number;
}

export interface ConnectResult {
  pid: number;
  /** number of the next log line */
  line: number;
  /** ms since the game thread last ran; high while busy or hung */
  idleMs: number;
  build: string;
  /** the log continues where the previous connection to this pid stopped */
  resumed: boolean;
}

export interface Answer<T = unknown> {
  status: AnswerStatus;
  /** execution number of the request's log lines, or 0 */
  execution: number;
  /** a string, or a map for `info`; the reason when status is not Ok */
  value: T;
  /** files sent before the answer (`screenshot-data`) */
  blobs: Uint8Array[];
}

export interface RequestOptions {
  text?: string;
  world?: WorldSelector;
}

export interface RemoteConsoleEvents {
  log: [frame: LogFrame];
  /** lines dropped out of memory before we read them */
  gap: [lines: number];
  blob: [blob: BlobFrame];
  close: [];
  error: [err: Error];
}

interface Pending {
  id: number;
  frame: Buffer;
  resolve: (value: Record<string, unknown>) => void;
  reject: (err: Error) => void;
  blobs: Uint8Array[];
}

interface Handshake {
  resolve: (result: ConnectResult) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
  logStart: LogStart;
  resumed: boolean;
}

/** HMAC-SHA256 of the Hello nonce, with the key's UTF-8 bytes as the key. */
export function keyDigest(key: string, nonce: Uint8Array): Buffer {
  return createHmac('sha256', Buffer.from(key, 'utf8')).update(nonce).digest();
}

const num = (v: unknown, fallback = 0) =>
  typeof v === 'number' ? v : typeof v === 'bigint' ? Number(v) : fallback;
const str = (v: unknown) => (typeof v === 'string' ? v : '');

/**
 * One connection at a time to a Brickadia instance. The same client can
 * `connect` again after `close`; with `resume`, the log picks up after the
 * last line it saw when the instance is the same process.
 */
export class RemoteConsoleClient extends EventEmitter<RemoteConsoleEvents> {
  #options: RemoteConsoleOptions;
  #socket: net.Socket | null = null;
  #decoder = new FrameDecoder(MAX_INSTANCE_FRAME);
  #state: 'idle' | 'hello' | 'verdict' | 'open' = 'idle';
  #handshake: Handshake | null = null;
  #closeReason: Error | null = null;

  #nextId = 1;
  #idsWrapped = false;
  /** sent and unanswered, by request id */
  #inflight = new Map<number, Pending>();
  /** waiting for a free slot under MAX_UNANSWERED */
  #queue: Pending[] = [];

  #pid: number | null = null;
  #lastLine: number | null = null;
  #nextLine: number | null = null;
  #build = '';

  constructor(options: RemoteConsoleOptions) {
    super();
    this.#options = options;
  }

  /** process id from the last Hello */
  get pid() {
    return this.#pid;
  }

  /** number of the last log line received, or null */
  get lastLine() {
    return this.#lastLine;
  }

  /** the line a resumed connection would start at, or null */
  get nextLine() {
    return this.#nextLine;
  }

  get build() {
    return this.#build;
  }

  /** authenticated and not closed */
  get connected() {
    return this.#state === 'open';
  }

  /** requests sent and not answered yet */
  get unanswered() {
    return this.#inflight.size;
  }

  /** requests held back locally until others are answered */
  get queued() {
    return this.#queue.length;
  }

  /** Connect and authenticate. Rejects on a wrong key or protocol mismatch. */
  connect(host: string, port: number): Promise<ConnectResult> {
    if (this.#socket) return Promise.reject(new Error('already connected'));

    return new Promise<ConnectResult>((resolve, reject) => {
      this.#decoder = new FrameDecoder(MAX_INSTANCE_FRAME);
      this.#closeReason = null;
      this.#state = 'hello';
      this.#handshake = {
        resolve,
        reject,
        timer: setTimeout(
          () => this.#fail(new Error('remote console handshake timed out')),
          this.#options.handshakeTimeout ?? 10_000,
        ),
        logStart: LogStart.New,
        resumed: false,
      };

      const socket = net.connect({ host, port });
      this.#socket = socket;
      socket.setNoDelay(true);
      socket.on('data', chunk => this.#onData(chunk));
      socket.on('error', err => this.#fail(err));
      socket.on('close', () => this.#onClose(socket));
    });
  }

  /** Close the connection; resolves once the socket is closed. */
  close(): Promise<void> {
    const socket = this.#socket;
    if (!socket) return Promise.resolve();
    return new Promise(resolve => {
      socket.once('close', () => resolve());
      socket.destroy();
    });
  }

  /**
   * Send a request and resolve with its answer, whatever the status. Rejects
   * only if the request can't be sent or the connection closes first.
   */
  request<T = unknown>(
    verb: Verb | string,
    { text, world }: RequestOptions = {},
  ): Promise<Answer<T>> {
    return this.#send(ToolMessage.Request, { verb, world, text }).then(a => ({
      status: num(a.status, -1) as AnswerStatus,
      execution: num(a.execution),
      value: a.value as T,
      blobs: (a.blobs as Uint8Array[]) ?? [],
    }));
  }

  /** Run a console command. Its output is the log lines with `execution`. */
  exec(command: string, world?: WorldSelector) {
    return this.request<string>('exec', { text: command, world });
  }

  /** Run a Luau script; the value is what it printed, then its return values. */
  eval(script: string, world?: WorldSelector) {
    return this.request<string>('eval', { text: script, world });
  }

  info(world?: WorldSelector) {
    return this.request<InstanceInfo | string>('info', { world });
  }

  /** Answered first, then the instance shuts down. */
  quit() {
    return this.request<string>('quit');
  }

  /** Commands and variables matching the text typed so far. */
  query(text: string, offset?: number): Promise<Completions> {
    return this.#send(ToolMessage.Query, { offset, text }).then(c => ({
      offset: num(c.offset),
      total: num(c.total),
      entries: (Array.isArray(c.entries) ? c.entries : []).map(
        (e: Record<string, unknown>): CompletionEntry => ({
          name: str(e?.name),
          value: str(e?.value),
          help: str(e?.help),
        }),
      ),
    }));
  }

  #send(
    type: string,
    fields: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    if (this.#state !== 'open')
      return Promise.reject(new Error('remote console is not connected'));

    return new Promise((resolve, reject) => {
      const id = this.#takeId();
      let frame: Buffer;
      try {
        frame = encodeFrame(type, { request: id, ...fields });
      } catch (err) {
        reject(err as Error);
        return;
      }
      const pending = { id, frame, resolve, reject, blobs: [] };
      if (this.#inflight.size < MAX_UNANSWERED) this.#write(pending);
      else this.#queue.push(pending);
    });
  }

  #takeId() {
    for (;;) {
      const id = this.#nextId;
      if (id >= MAX_REQUEST_ID) this.#idsWrapped = true;
      this.#nextId = id >= MAX_REQUEST_ID ? 1 : id + 1;
      // ids are unique until they wrap around, after ~2 billion requests
      if (
        !this.#idsWrapped ||
        (!this.#inflight.has(id) && !this.#queue.some(p => p.id === id))
      )
        return id;
    }
  }

  #write(pending: Pending) {
    this.#inflight.set(pending.id, pending);
    this.#socket?.write(pending.frame);
  }

  #settle(id: number, payload: Record<string, unknown>) {
    const pending = this.#inflight.get(id);
    if (!pending) return;
    this.#inflight.delete(id);
    pending.resolve({ ...payload, blobs: pending.blobs });
    while (this.#queue.length && this.#inflight.size < MAX_UNANSWERED)
      this.#write(this.#queue.shift()!);
  }

  #onData(chunk: Buffer) {
    let frames: Frame[];
    try {
      frames = this.#decoder.push(chunk);
    } catch (err) {
      this.#fail(err as Error);
      return;
    }
    for (const frame of frames) {
      // a frame can close the connection (wrong key, bad version)
      if (!this.#socket || this.#socket.destroyed) return;
      this.#onFrame(frame);
    }
  }

  #onFrame({ type, payload: p }: Frame) {
    switch (this.#state) {
      case 'hello':
        if (type === InstanceMessage.Hello) this.#onHello(p);
        return;
      case 'verdict':
        if (type === InstanceMessage.Verdict) this.#onVerdict(p);
        return;
      case 'open':
        break;
      default:
        return;
    }

    switch (type) {
      case InstanceMessage.Log: {
        const frame: LogFrame = {
          line: num(p.line),
          execution: num(p.execution),
          verbosity: num(p.verbosity),
          category: str(p.category),
          message: str(p.message),
        };
        this.#lastLine = frame.line;
        this.#nextLine = frame.line + 1;
        this.emit('log', frame);
        break;
      }
      case InstanceMessage.Gap:
        this.emit('gap', num(p.lines));
        break;
      case InstanceMessage.Answer:
      case InstanceMessage.Completions:
        this.#settle(num(p.request, -1), p);
        break;
      case InstanceMessage.Blob: {
        const blob: BlobFrame = {
          request: num(p.request, -1),
          data: p.data instanceof Uint8Array ? p.data : new Uint8Array(),
        };
        this.#inflight.get(blob.request)?.blobs.push(blob.data);
        this.emit('blob', blob);
        break;
      }
      // unknown message types are ignored, as the spec requires
    }
  }

  #onHello(p: Record<string, unknown>) {
    const handshake = this.#handshake!;
    if (p.version !== PROTOCOL_VERSION) {
      this.#fail(
        new Error(
          `unsupported remote console version ${String(p.version)}, expected ${PROTOCOL_VERSION}`,
        ),
      );
      return;
    }
    if (!(p.nonce instanceof Uint8Array)) {
      this.#fail(new Error('remote console Hello has no nonce'));
      return;
    }

    const pid = num(p.pid, -1);
    const { logStart = LogStart.New, resume = true } = this.#options;
    const samePid = pid === this.#pid;
    if (!samePid) {
      this.#lastLine = null;
      this.#nextLine = null;
    }
    this.#pid = pid;

    let line: number | undefined;
    if (
      resume &&
      samePid &&
      this.#nextLine !== null &&
      logStart !== LogStart.None
    ) {
      handshake.logStart = LogStart.FromLine;
      handshake.resumed = true;
      line = this.#nextLine;
    } else {
      handshake.logStart = logStart;
      if (logStart === LogStart.FromLine) line = this.#options.line ?? 0;
    }

    try {
      this.#socket!.write(
        encodeFrame(
          ToolMessage.Key,
          {
            digest: keyDigest(this.#options.key, p.nonce),
            log_start: handshake.logStart,
            line,
          },
          MAX_KEY_FRAME,
        ),
      );
    } catch (err) {
      this.#fail(err as Error);
      return;
    }
    this.#state = 'verdict';
  }

  #onVerdict(p: Record<string, unknown>) {
    const handshake = this.#handshake!;
    if (p.accepted !== true) {
      this.#fail(new Error('remote console key rejected'));
      return;
    }
    const line = num(p.line);
    // with only new lines, a reconnect should start where this one started
    if (handshake.logStart === LogStart.New) this.#nextLine = line;
    this.#build = str(p.build);
    this.#state = 'open';
    this.#handshake = null;
    clearTimeout(handshake.timer);
    handshake.resolve({
      pid: this.#pid!,
      line,
      idleMs: num(p.idle_ms),
      build: this.#build,
      resumed: handshake.resumed,
    });
  }

  /** Report an error and drop the connection. */
  #fail(err: Error) {
    this.#closeReason ??= err;
    const handshake = this.#handshake;
    if (handshake) {
      this.#handshake = null;
      clearTimeout(handshake.timer);
      handshake.reject(err);
    } else if (this.listenerCount('error') > 0) {
      this.emit('error', err);
    }
    this.#socket?.destroy();
  }

  #onClose(socket: net.Socket) {
    if (this.#socket !== socket) return;
    this.#socket = null;
    this.#state = 'idle';

    const reason = this.#closeReason ?? new Error('remote console closed');
    const handshake = this.#handshake;
    if (handshake) {
      this.#handshake = null;
      clearTimeout(handshake.timer);
      handshake.reject(reason);
    }
    const pending = [...this.#inflight.values(), ...this.#queue];
    this.#inflight.clear();
    this.#queue = [];
    for (const p of pending) p.reject(reason);
    this.emit('close');
  }
}
