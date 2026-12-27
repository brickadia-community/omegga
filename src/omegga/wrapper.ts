/*
  The wrapper combines the things looking at or waiting for logs with the actual server logs
*/

import Logger from '@/logger';
import {
  type ConsoleCompletions,
  type ConsoleInstanceInfo,
  type ConsoleResult,
  type ConsoleStatus,
  type LogLineInfo,
  type OmeggaPlatform,
} from '@/plugin';
import soft from '@/softconfig';
import { type AnswerStatus } from '@brickadia/remoteConsole';
import { type CapturedOutput } from '@brickadia/remoteTransport';
import BrickadiaServer from '@brickadia/server';
import { type IConfig } from '@config/types';
import EventEmitter from 'events';
import path from 'path';
import { migrateConsoleCommand } from './commands';
import { type LaunchOptions } from './launch';
import LogWrangler from './logWrangler';
import { PLATFORM } from './plugin/platform';
import type Omegga from './server';

const STATUS_NAMES: Record<AnswerStatus, ConsoleStatus> = {
  0: 'ok',
  1: 'failed',
  2: 'unknownVerb',
  3: 'unavailable',
};

const consoleResult = ({
  status,
  value,
  lines,
  lineInfo,
}: CapturedOutput): ConsoleResult => ({
  status: STATUS_NAMES[status] ?? 'failed',
  value,
  lines,
  ...(lineInfo ? { lineInfo } : {}),
});

// plugins in other processes pass anything, so the arguments are checked
// before they reach the game
function checkText(name: string, text: unknown): asserts text is string {
  if (typeof text !== 'string') throw new TypeError(`${name} must be a string`);
}

class OmeggaWrapper extends EventEmitter {
  #server: BrickadiaServer;
  dataPath: string;
  path: string;

  logWrangler: LogWrangler;
  addMatcher: LogWrangler['addMatcher'];
  addWatcher: LogWrangler['addWatcher'];
  watchLogArray: LogWrangler['watchLogArray'];
  watchLogChunk: LogWrangler['watchLogChunk'];

  config: IConfig;

  constructor(serverPath: string, cfg: IConfig) {
    super();
    this.setMaxListeners(Infinity);

    this.config = cfg;
    this.path =
      path.isAbsolute(serverPath) || serverPath.startsWith('/')
        ? serverPath
        : path.join(process.cwd(), serverPath);
    this.dataPath = path.join(this.path, soft.DATA_PATH);
    this.#server = new BrickadiaServer(this.dataPath, cfg);

    // log wrangler wrangles logs... it reads brickadia logs and clumps them together
    // this is cursed but the OmeggaWrapper will never be used without omegga...
    this.logWrangler = new LogWrangler(this as unknown as Omegga);
    this.#server.on('line', (line: string, info: LogLineInfo) => {
      this.logWrangler.callback(line, info);
      this.#emitLine(line, info);
    });
    this.#server.on('err', (line: string) => this.emit('err', line));
    this.#server.on('closed', (code, signal) =>
      this.emit('closed', code, signal),
    );

    this.addMatcher = this.logWrangler.addMatcher;
    this.addWatcher = this.logWrangler.addWatcher;
    this.watchLogArray = this.logWrangler.watchLogArray;
    this.watchLogChunk = this.logWrangler.watchLogChunk;
  }

  // passthrough to server
  write(str: string) {
    this.#server.write(str);
  }
  writeln(str: string) {
    // auto-migrate stale console command names to the running game version's
    // name (e.g. `Bricks.Clear` -> `br.Bricks.Clear`) so older plugins keep
    // working. OmeggaWrapper is never used without Omegga, so `version` exists.
    this.#server.writeln(
      migrateConsoleCommand(str, (this as unknown as Omegga).version),
    );
  }
  /**
   * Run a console command and collect the lines it logged. Needs the remote
   * console (see {@link consoleMode}).
   */
  execCapture(cmd: string) {
    return this.#server.execCapture(
      migrateConsoleCommand(cmd, (this as unknown as Omegga).version),
    );
  }

  /** Run a console command and wait for its output (remote console only). */
  async execCommand(command: string): Promise<ConsoleResult> {
    checkText('command', command);
    return consoleResult(
      await this.#server.execCapture(
        migrateConsoleCommand(command, (this as unknown as Omegga).version),
      ),
    );
  }

  /** Run a Luau script in the game (remote console only). */
  async evalLuau(script: string): Promise<ConsoleResult> {
    checkText('script', script);
    return consoleResult(await this.#server.evalLuau(script));
  }

  /** The game's state (remote console only). */
  async getInstanceInfo(): Promise<ConsoleInstanceInfo> {
    return await this.#server.getInstanceInfo();
  }

  /** Console commands and variables matching `text` (remote console only). */
  async getConsoleCompletions(
    text: string,
    offset?: number,
  ): Promise<ConsoleCompletions> {
    checkText('text', text);
    if (offset !== undefined && !Number.isInteger(offset))
      throw new TypeError('offset must be an integer');
    return await this.#server.getConsoleCompletions(text, offset);
  }

  start(launch?: LaunchOptions) {
    return this.#server.start(launch);
  }
  /** resolves once the game process is gone */
  stop() {
    return this.#server.stop();
  }

  /** kill the game at once, for when omegga itself is about to be ended */
  kill() {
    this.#server.kill();
  }

  /** Decide the console transport for the next start; throws when it can't work. */
  resolveConsoleMode() {
    return this.#server.resolveConsoleMode();
  }

  /** the console transport of the running (or last) game, or null */
  get consoleMode() {
    return this.#server.consoleMode;
  }

  /** the system omegga runs on */
  get platform(): OmeggaPlatform {
    return PLATFORM as OmeggaPlatform;
  }

  /**
   * `line` listeners get the text alone, as they always have. The `*`
   * listeners that pass events on to plugin processes get where the line came
   * from too, for the patterns those processes match.
   */
  #emitLine(line: string, info: LogLineInfo) {
    try {
      super.emit('*', 'line', line, info);
    } catch (e) {
      Logger.errorp('Error in emitted event', 'line', e);
    }
    return super.emit('line', line);
  }

  // event emitter to catch everything
  emit(type: string, ...args: unknown[]) {
    if (type !== 'line') Logger.verbose('Emitting event', type);
    try {
      (super.emit as EventEmitter['emit'])('*', type, ...args);
    } catch (e) {
      Logger.errorp('Error in emitted event', type, e);
      // error emitting
    }
    return (super.emit as EventEmitter['emit'])(type, ...args);
  }

  /** Get which world will be loaded on startup (form file, config, or env) */
  getNextWorld() {
    return this.#server.getNextWorld();
  }

  /** Get the configured default world */
  getActiveWorld() {
    return this.#server.getActiveWorld();
  }

  /** Configure the default world  */
  setActiveWorld(world: string | null): boolean {
    return this.#server.setActiveWorld(world);
  }

  /** Check if a world exists */
  worldExists(file: string) {
    return this.#server.worldExists(file);
  }

  /** Resolve the game server binary path (steam/override installs; null for launcher) */
  getGameBinaryPath(): string | null {
    return this.#server.getGameBinaryPath();
  }

  /** Resolve the directory containing the game server binary */
  getGameBinaryDir(): string | null {
    return this.#server.getGameBinaryDir();
  }

  /** pid of the running game process, or null when it isn't running */
  get gamePid(): number | null {
    return this.#server.pid;
  }
}

export default OmeggaWrapper;
