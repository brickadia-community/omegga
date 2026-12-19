/*
  Remote console transport
  Finds the console of a game omegga spawned, streams its log as stdout-style
  lines, and runs commands with their output
*/

import Logger from '@/logger';
import type { LogLineInfo } from '@/plugin';
import {
  type Answer,
  type AnswerStatus,
  type Completions,
  formatLogFrame,
  type InstanceInfo,
  type InstanceRecord,
  instanceRecordDir,
  type LogFrame,
  LogStart,
  parseInstanceRecord,
  parseListeningLine,
  RemoteConsoleClient,
} from '@brickadia/remoteConsole';
import EventEmitter from 'node:events';
import { readdirSync, readFileSync, unlinkSync } from 'node:fs';
import path from 'node:path';

/** What a command logged, collected by its execution number. */
export interface CapturedOutput {
  status: AnswerStatus;
  /** the answer's value; the reason when status is not Ok */
  value: string;
  /** the lines it logged, as stdout shows them without the `[date][frame]` prefix */
  lines: string[];
  /** where each of `lines` came from */
  lineInfo?: LogLineInfo[];
}

export interface RemoteTransportOptions {
  /** directory with the `<pid>.txt` instance records */
  recordDir?: string;
  /** ms between instance record reads */
  pollInterval?: number;
  /**
   * The key file this start wrote. Set it when the spawned process is a
   * launch wrapper: the game is then another process, so its record is
   * found by this key file instead of by pid.
   */
  keyFile?: string;
}

// lines of requests that are never answered to us (another tool's) are
// dropped on our next answer; this only bounds a long quiet stretch
const MAX_HELD_LINES = 50_000;

/** ms to wait after a dropped connection before reconnecting */
const RECONNECT_DELAY = 500;

/**
 * seconds a record's `started` may come before the spawn time and still be
 * this game's, for clocks read at whole seconds
 */
const START_SLACK = 2;

interface HeldLine {
  execution: number;
  line: string;
  info: LogLineInfo;
}

/**
 * The lines stdout would show for a Log frame, each with where it came from.
 * Every line after the first is text of the same message, whatever the text
 * looks like.
 */
export function logFrameLines(frame: LogFrame): HeldLine[] {
  const category = frame.category || 'None';
  return formatLogFrame(frame).map((line, i) => ({
    execution: frame.execution,
    line,
    info: { continuation: i > 0, category, execution: frame.execution },
  }));
}

const captured = ({
  answer,
  lines,
}: {
  answer: Answer<string>;
  lines: HeldLine[];
}): CapturedOutput => ({
  status: answer.status,
  value: typeof answer.value === 'string' ? answer.value : '',
  lines: lines.map(l => l.line),
  lineInfo: lines.map(l => l.info),
});

/** whether two paths name the same file; Windows paths ignore case */
function samePath(a: string, b: string): boolean {
  if (!a) return false;
  const norm = (p: string) =>
    process.platform === 'win32'
      ? path.resolve(p).toLowerCase()
      : path.resolve(p);
  return norm(a) === norm(b);
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export default class RemoteTransport extends EventEmitter<{
  line: [line: string, info: LogLineInfo];
}> {
  /** the spawned process's pid */
  #pid: number;
  /** the game's pid once known; the spawned pid unless a wrapper started it */
  #gamePid: number | null;
  #keyFile: string | null;
  #recordDir: string;
  #spawned: number;
  #client: RemoteConsoleClient;
  #recordFile: string;
  #pollInterval: number;

  /** the port last tried */
  #port: number | null = null;
  /** the port the game printed on stdout */
  #stdoutPort: number | null = null;
  #portFound: ((port: number) => void) | null = null;
  #open = false;
  #closed = false;
  /** quit was sent: the connection is expected to drop */
  #quitting = false;
  #ready: { resolve: () => void; reject: (err: Error) => void }[] = [];

  /** our exec requests in the order sent, to hide the echoes they log */
  #echoes: { text: string; seen: boolean }[] = [];
  /** lines logged by requests that have no answer yet */
  #held: HeldLine[] = [];

  /**
   * @param spawned Unix time in seconds, taken just before the game was
   * spawned. A record with this pid that started earlier was left by another
   * process: Windows reuses pids quickly, and a crash leaves its record behind.
   */
  constructor(
    pid: number,
    key: string,
    spawned: number,
    options: RemoteTransportOptions = {},
  ) {
    super();
    this.#pid = pid;
    this.#keyFile = options.keyFile ? path.resolve(options.keyFile) : null;
    this.#gamePid = this.#keyFile ? null : pid;
    this.#spawned = spawned;
    this.#recordDir = options.recordDir ?? instanceRecordDir();
    this.#recordFile = path.join(this.#recordDir, `${pid}.txt`);
    this.#pollInterval = options.pollInterval ?? 100;
    this.#client = new RemoteConsoleClient({
      key,
      logStart: LogStart.Oldest,
      // a busy game thread (a world loading) can hold up the handshake
      handshakeTimeout: 30_000,
    });
    this.#client.on('log', frame => this.#onLog(frame));
    this.#client.on('gap', lines =>
      Logger.warn('Remote console skipped', lines, 'log lines'),
    );
    this.#client.on('error', err =>
      Logger.verbose('Remote console error', err.message),
    );
    this.#client.on('close', () => this.#onClose());
  }

  /** authenticated and not closed */
  get connected() {
    return this.#open;
  }

  /**
   * The game's own pid: the spawned process's, or with a launch wrapper the
   * pid in the game's record or Hello. Null until a wrapped game is found.
   */
  get gamePid() {
    return this.#gamePid;
  }

  /** the console port, once found */
  get port() {
    return this.#port;
  }

  /**
   * Find the console port and connect. Resolves on the first connection,
   * rejects after `timeout` ms or when closed first.
   */
  start(timeout: number): Promise<void> {
    const ready = new Promise<void>((resolve, reject) =>
      this.#ready.push({ resolve, reject }),
    );
    const timer = setTimeout(
      () =>
        this.#rejectReady(
          new Error(
            this.#port === null
              ? `no remote console instance record at ${this.#recordFile}`
              : `could not connect to the remote console on port ${this.#port}`,
          ),
        ),
      timeout,
    );
    ready.then(
      () => clearTimeout(timer),
      () => clearTimeout(timer),
    );

    this.#connectLoop();
    return ready;
  }

  /** a stdout line, for the `Remote console listening on port N` fallback */
  offerStdoutLine(line: string) {
    if (this.#stdoutPort !== null) return;
    const port = parseListeningLine(line);
    if (port === null) return;
    this.#stdoutPort = port;
    this.#portFound?.(port);
  }

  /**
   * Delete this game's instance record, once it has exited. The game deletes
   * it on a normal exit, but not when it crashes or is killed.
   */
  removeRecord() {
    if (!this.#readRecord()) return;
    try {
      unlinkSync(this.#recordFile);
    } catch {
      // already gone
    }
  }

  /** Run a console command. Waits for the connection if there is none yet. */
  async exec(command: string): Promise<Answer<string>> {
    return (await this.#run('exec', command)).answer;
  }

  /** Run a console command and collect what it logged. */
  async execCapture(command: string): Promise<CapturedOutput> {
    return captured(await this.#run('exec', command));
  }

  /**
   * Run a Luau script. The value is what it printed, then its return values;
   * the lines are what it logged.
   */
  async eval(script: string): Promise<CapturedOutput> {
    return captured(await this.#run('eval', script));
  }

  /** The instance's state; rejects when the answer is not Ok. */
  async info(): Promise<InstanceInfo> {
    await this.#waitReady();
    const answer = await this.#client.info();
    if (answer.status !== 0 || typeof answer.value !== 'object')
      throw new Error(`info failed: ${String(answer.value)}`);
    return answer.value;
  }

  /** Commands and variables matching the text typed so far. */
  async query(text: string, offset?: number): Promise<Completions> {
    await this.#waitReady();
    return this.#client.query(text, offset);
  }

  /** Ask the game to shut down; resolves with its answer, before it exits. */
  quit() {
    this.#quitting = true;
    return this.#client.quit();
  }

  /** Stop reconnecting and drop the connection. */
  close(): Promise<void> {
    this.#closed = true;
    this.#rejectReady(new Error('remote console closed'));
    return this.#client.close();
  }

  /** Resolves once the connection is closed, or after `ms`. */
  waitClosed(ms: number): Promise<void> {
    if (!this.#open) return Promise.resolve();
    return new Promise(resolve => {
      const done = () => {
        clearTimeout(timer);
        this.#client.off('close', done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.#client.on('close', done);
    });
  }

  async #run(verb: 'exec' | 'eval', text: string) {
    await this.#waitReady();

    // the game logs `> command` for every exec, before its output
    const echo = verb === 'exec' ? { text, seen: false } : null;
    if (echo) this.#echoes.push(echo);
    let answer: Answer<string>;
    try {
      answer = await this.#client.request<string>(verb, { text });
    } finally {
      if (echo) this.#echoes.splice(this.#echoes.indexOf(echo), 1);
    }

    // requests run one at a time, in order: every line held now belongs to
    // this request or to an earlier one that was already answered
    const { execution } = answer;
    const lines =
      execution === 0 ? [] : this.#held.filter(l => l.execution === execution);
    this.#held = this.#held.filter(l => l.execution > execution);
    return { answer, lines };
  }

  #onLog(frame: LogFrame) {
    if (this.#isOwnEcho(frame)) return;
    const lines = logFrameLines(frame);
    if (frame.execution !== 0) {
      for (const line of lines) this.#held.push(line);
      if (this.#held.length > MAX_HELD_LINES)
        this.#held.splice(0, this.#held.length - MAX_HELD_LINES);
    }
    for (const { line, info } of lines) this.emit('line', line, info);
  }

  #isOwnEcho(frame: LogFrame) {
    if (frame.execution !== 0 || frame.category !== 'LogBRRemoteConsole')
      return false;
    if (!frame.message.startsWith('> ')) return false;
    const text = frame.message.slice(2);
    const echo = this.#echoes.find(e => !e.seen && e.text === text);
    if (!echo) return false;
    echo.seen = true;
    return true;
  }

  /** This game's complete instance record, or null. */
  #readRecord(): InstanceRecord | null {
    const own = this.#readRecordFile(this.#recordFile);
    if (own) {
      this.#gamePid ??= own.pid;
      return own;
    }
    if (!this.#keyFile || this.#gamePid !== null) return null;
    // a wrapped game: look for the record naming our key file
    let names: string[];
    try {
      names = readdirSync(this.#recordDir);
    } catch {
      return null;
    }
    for (const name of names) {
      if (!name.endsWith('.txt')) continue;
      const file = path.join(this.#recordDir, name);
      const record = this.#readRecordFile(file);
      if (!record) continue;
      this.#recordFile = file;
      this.#gamePid = record.pid;
      return record;
    }
    return null;
  }

  /** The record in `file` if it is this game's, else null. */
  #readRecordFile(file: string): InstanceRecord | null {
    let record: InstanceRecord | null;
    try {
      record = parseInstanceRecord(readFileSync(file, 'utf8'));
    } catch {
      return null; // not written yet
    }
    if (!record || record.started < this.#spawned - START_SLACK) return null;
    if (this.#gamePid !== null)
      return record.pid === this.#gamePid ? record : null;
    // a wrapper that execs in place (on Linux) leaves the game our pid
    if (record.pid === this.#pid) return record;
    return this.#keyFile !== null && samePath(record.keyfile, this.#keyFile)
      ? record
      : null;
  }

  /** Wait for this game's instance record, or take the stdout port. */
  #findPort(): Promise<number> {
    return new Promise<number>((resolve, reject) => {
      let timer: NodeJS.Timeout | null = null;
      const found = (port: number) => {
        if (timer) clearTimeout(timer);
        this.#portFound = null;
        if (port !== this.#port) Logger.verbose('Remote console port', port);
        this.#port = port;
        resolve(port);
      };
      this.#portFound = found;

      const poll = () => {
        timer = null;
        if (this.#closed) {
          this.#portFound = null;
          reject(new Error('remote console closed'));
          return;
        }
        const port = this.#readRecord()?.port ?? this.#stdoutPort;
        if (port !== null) return found(port);
        timer = setTimeout(poll, this.#pollInterval);
      };
      poll();
    });
  }

  async #connectLoop() {
    let delay = 250;
    while (!this.#closed) {
      // the record is read again for every try, so a port that stopped
      // answering is not kept while the game writes a new one
      let port: number;
      try {
        port = await this.#findPort();
      } catch {
        return;
      }
      try {
        const result = await this.#client.connect('127.0.0.1', port);
        // a wrapped game found only by its stdout port has no pid to check;
        // the key, written fresh for this start, already proves it is ours
        if (this.#gamePid !== null && result.pid !== this.#gamePid) {
          await this.#client.close();
          throw new Error(
            `the console on port ${port} belongs to pid ${result.pid}, not ${this.#gamePid}`,
          );
        }
        if (this.#gamePid === null) {
          // found by its stdout port: its record is under its own pid
          this.#gamePid = result.pid;
          this.#recordFile = path.join(this.#recordDir, `${result.pid}.txt`);
        }
        if (this.#closed) {
          await this.#client.close();
          return;
        }
        Logger.verbose(
          'Connected to the remote console',
          result.resumed ? '(resumed)' : '',
          result.build,
        );
        this.#open = true;
        for (const { resolve } of this.#ready.splice(0)) resolve();
        return;
      } catch (err) {
        if (this.#closed) return;
        Logger.verbose(
          'Remote console connection failed:',
          (err as Error).message ?? err,
        );
        await sleep(delay);
        delay = Math.min(delay * 2, 2000);
      }
    }
  }

  #onClose() {
    if (!this.#open) return;
    this.#open = false;
    if (this.#closed || this.#quitting) return;
    // a game that died drops the connection just before its exit event,
    // which closes this transport
    setTimeout(() => {
      if (this.#closed) return;
      // the client resumes the log after the last line it saw
      Logger.warn('Lost the remote console connection, reconnecting...');
      this.#connectLoop();
    }, RECONNECT_DELAY);
  }

  #waitReady(): Promise<void> {
    if (this.#open) return Promise.resolve();
    if (this.#closed)
      return Promise.reject(new Error('remote console is closed'));
    return new Promise((resolve, reject) =>
      this.#ready.push({ resolve, reject }),
    );
  }

  #rejectReady(err: Error) {
    for (const { reject } of this.#ready.splice(0)) reject(err);
  }
}
