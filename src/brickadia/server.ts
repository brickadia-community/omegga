/*
  Brickadia Server Wrapper
  Manages IO with the game server
*/

import Logger from '@/logger';
import type { LogLineInfo } from '@/plugin';
import {
  ACTIVE_WORLD_FILE,
  CONFIG_SAVED_DIR,
  GAME_BIN_PATH,
  getOverrideGameBinary,
  getSteamGameDir,
  getSteamInstallDir,
  IS_WINDOWS,
} from '@/softconfig';
import {
  AnswerStatus,
  binaryHasRemoteConsole,
  type Completions,
  type InstanceInfo,
  consoleKeyFile,
  writeConsoleKey,
} from '@brickadia/remoteConsole';
import RemoteTransport, {
  type CapturedOutput,
} from '@brickadia/remoteTransport';
import { writeListing } from '@brickadia/config';
import { getGlobalToken } from '@cli/auth';
import { type IConfig } from '@config/types';
import { type LaunchOptions } from '@omegga/launch';
import { StdoutLineTracker } from '@omegga/logLine';
import { readBinaryVersion } from '@omegga/matchers/version';
import { cpuNotice, missingCpuFlags } from '@util/cpu';
import { checkWsl } from '@util/wsl';
import 'colors';
import {
  type ChildProcessWithoutNullStreams,
  spawn,
  spawnSync,
} from 'node:child_process';
import EventEmitter from 'node:events';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { env } from 'node:process';
import { installHint } from '@util/distro';
import readline from 'readline';
import stripAnsi from 'strip-ansi';

/**
 * libgl1-mesa-glx was dropped after Debian 11 and Ubuntu 22.04; libgl1 is what
 * provides libGL.so.1 there now.
 */
const MISSING_LIBRARY_FIX = installHint({
  debian: 'libgl1 libglib2.0-0',
  fedora: 'mesa-libGL glib2',
  arch: 'libglvnd glib2',
});

// list of errors that can be solved by yelling at the user
const knownErrors: {
  name: string;
  solution?: string;
  match: RegExp;
  message?: string;
}[] = [
  {
    name: 'MISSING_LIBGL',
    solution: MISSING_LIBRARY_FIX,
    match:
      /error while loading shared libraries: libGL\.so\.1: cannot open shared object file/,
  },
  {
    name: 'MISSING_GLIB',
    solution: MISSING_LIBRARY_FIX,
    match:
      /error while loading shared libraries: libgthread-2\.0\.so\.0: cannot open shared object file/,
  },
];

/** how omegga talks to the game */
export type ConsoleMode = 'remote' | 'stdio';
export type ConsoleSetting = ConsoleMode | 'auto';

/**
 * The console transport for a `server.console` setting. `auto` is the remote
 * console when the binary has it, otherwise stdio. Windows has only the remote
 * console: the game ignores stdin there, and stdout leaves out every line
 * below Display. Throws when the setting can't work.
 */
export function resolveConsoleMode(
  setting: ConsoleSetting | undefined,
  hasRemoteConsole: () => boolean,
  isWindows = IS_WINDOWS,
): ConsoleMode {
  switch (setting ?? 'auto') {
    case 'stdio':
      if (isWindows)
        throw new Error(
          'server.console: stdio does not work on Windows, where the game ignores stdin. Use auto or remote.',
        );
      return 'stdio';
    case 'remote':
      return 'remote';
    default:
      if (hasRemoteConsole()) return 'remote';
      if (isWindows)
        throw new Error(
          'This Brickadia build has no remote console, which omegga needs on Windows. Use a build that has it (the br-main steambeta has it now).',
        );
      return 'stdio';
  }
}

/** ms to wait for the instance record and the first connection */
const REMOTE_CONNECT_TIMEOUT = 60_000;
/** most lines kept of what the game prints before its console connects */
const EARLY_OUTPUT_LINES = 40;
/** ms the game gets to exit after `quit` before it is killed */
const QUIT_TIMEOUT = 10_000;

// stdout lines the crash handler prints once the log has stopped. Anchored,
// so a chat message that quotes one is not taken for it
const STDOUT_CRASH_REGEX =
  /^(?:\[[^\]]+\]\[[^\]]+\])?(?:Engine crash handling finished; re-raising signal \d+|LogCore: === Critical error: ===)/;

/** Quote a program path for a Windows command line built by hand. */
function quoteWindowsArg(arg: string) {
  return /[\s"]/.test(arg) ? `"${arg.replace(/"/g, '\\"')}"` : arg;
}

/**
 * Quote one game argument the way the game joins its argv on Linux, so a
 * value with spaces stays one argument: `-Key="a b"`, or `"a b"` without an
 * `=`. An argument that already has quotes is left as written.
 */
function quoteGameArg(arg: string) {
  if (!/\s/.test(arg) || arg.includes('"')) return arg;
  const eq = arg.indexOf('=');
  return eq === -1 ? `"${arg}"` : `${arg.slice(0, eq)}="${arg.slice(eq + 1)}"`;
}

/**
 * The words of the game's Windows command line, joined as they are
 * (`windowsVerbatimArguments`). The game parses its own command line and
 * reads `-Key="value"`, so omegga's game arguments and `server.launchArgs`
 * go on it as they are. The program and wrapper paths are quoted, and so is
 * each plugin launch arg, which is one argument as it is on Linux.
 */
export function windowsCommandLine(
  command: string[],
  gameParams: string[],
  pluginArgs: string[],
): string[] {
  return [
    ...command.map(quoteWindowsArg),
    ...gameParams,
    ...pluginArgs.map(quoteGameArg),
  ];
}

/**
 * One of omegga's game arguments as an argv word on Linux. The game joins
 * its argv into a command line and quotes a word with spaces itself, so the
 * quotes omegga writes for Windows come off: `-World="My World"` left as it
 * is reaches the game as `-World=""My World""`, an empty world name.
 */
function unquoteGameArg(arg: string) {
  const quoted = /^(-[^\s="]+=)"([^"]*)"$/.exec(arg);
  return quoted ? quoted[1] + quoted[2] : arg;
}

/**
 * The argv for `stdbuf` on Linux, which execs the program and wrappers in
 * `command`. omegga's game arguments lose their quotes (`unquoteGameArg`),
 * `server.launchArgs` and plugin launch args go on as written.
 */
export function linuxCommandLine(
  command: string[],
  gameParams: string[],
  configArgs: string[],
  pluginArgs: string[],
): string[] {
  return [
    '--output=L',
    '--',
    ...command,
    ...gameParams.map(unquoteGameArg),
    ...configArgs,
    ...pluginArgs,
  ];
}

const SECRET_ARG = /^(-(?:User|Password|Token|Cookie)=).*$/is;
const SECRET_IN_ARGS = /(-(?:User|Password|Token|Cookie)=)(?:"[^"]*"|\S+)/gi;

/**
 * The launch command line for the log, with account and auth values hidden,
 * quoted or not: a whole word that is one of them, and any inside a word
 * that holds several arguments, as `server.launchArgs` can.
 */
export function hideLaunchSecrets(params: string[]): string {
  return params
    .map(arg =>
      SECRET_ARG.test(arg)
        ? arg.replace(SECRET_ARG, '$1<hidden>')
        : arg.replace(SECRET_IN_ARGS, '$1<hidden>'),
    )
    .join(' ');
}

/** Start a brickadia server */
/**
 * Launch args that stop crash report uploads. Brickadia's switch is
 * `-AllowCustomArchivesAndDisableCrashReporterForVersion=CL<changelist>`, honoured only
 * when the changelist matches the binary, so it is read from the binary each
 * start. The same switch also lets unsigned (custom) pak archives load.
 */
export function crashReportArgs(gameBinary: string | null): string[] {
  const cl = readBinaryVersion(gameBinary);
  if (cl == null) {
    Logger.warn(
      'Could not read the game version from the binary; crash reports may still be sent',
    );
    return ['-nocrashreports'];
  }
  return [
    '-nocrashreports',
    `-AllowCustomArchivesAndDisableCrashReporterForVersion=CL${cl}`,
  ];
}

/**
 * Warns when the game does not know a command, once per command word: a
 * plugin may run one the running build has renamed or removed, and the
 * command then does nothing.
 */
export class UnknownCommandWarnings {
  #warned = new Set<string>();

  /** check a command's answer; true when it warned */
  check(
    command: string,
    { status, value }: { status: number; value: unknown },
  ) {
    if (status !== AnswerStatus.Failed) return false;
    if (typeof value !== 'string' || !/not recognized/i.test(value))
      return false;
    const word = command.trim().split(/\s+/)[0];
    const key = word.toLowerCase();
    if (!word || this.#warned.has(key)) return false;
    this.#warned.add(key);
    Logger.warn(
      `Console command "${word}" is not recognized by the running Brickadia build.`,
      'It may have been renamed or removed, so it had no effect.',
    );
    return true;
  }

  /** forget the warnings, for a new game process */
  clear() {
    this.#warned.clear();
  }
}

export default class BrickadiaServer extends EventEmitter {
  #child: ChildProcessWithoutNullStreams | null = null;
  #errInterface: readline.Interface | null = null;
  #outInterface: readline.Interface | null = null;
  #transport: RemoteTransport | null = null;
  #consoleMode: ConsoleMode | null = null;
  #stopping: Promise<void> | null = null;
  #unknownCommands = new UnknownCommandWarnings();
  #stdoutLines = new StdoutLineTracker();
  // with the remote console, what the game prints before its console
  // connects; shown if it exits before then, as nothing else shows it
  #earlyOutput: string[] = [];
  #consoleReached = false;

  config: IConfig;
  path: string;

  constructor(dataPath: string, config: IConfig) {
    super();

    this.config = config;
    // use the data path if it's absolute, otherwise build an absolute path
    this.path =
      path.isAbsolute(dataPath) || dataPath.startsWith('/')
        ? dataPath
        : path.join(process.cwd(), dataPath);

    this.lineListener = this.lineListener.bind(this);
    this.errorListener = this.errorListener.bind(this);
    this.exitListener = this.exitListener.bind(this);
    this.stdoutListener = this.stdoutListener.bind(this);
    this.stdioListener = this.stdioListener.bind(this);
  }

  getActiveWorldFile(): string {
    return path.join(this.path, ACTIVE_WORLD_FILE);
  }

  /** A world specified by the active world file */
  getActiveWorld(): string | null {
    const activeWorldFile = this.getActiveWorldFile();
    if (existsSync(activeWorldFile)) {
      try {
        return readFileSync(activeWorldFile, 'utf8').trim();
      } catch (err) {
        Logger.errorp(
          'Failed to read active world file',
          activeWorldFile.yellow,
          err,
        );
        return null;
      }
    }
    return null;
  }

  /** Set the world to use next startup */
  setActiveWorld(world: string | null): boolean {
    const activeWorldFile = this.getActiveWorldFile();
    if (!world || world === null) {
      if (existsSync(activeWorldFile)) {
        Logger.verbose('Removing active world file', activeWorldFile.yellow);
        unlinkSync(activeWorldFile);
      }
      return true;
    }

    if (!this.worldExists(world)) {
      Logger.verbose(
        'Cannot set active world to',
        world.yellow,
        'as it does not exist',
      );
      return false;
    }

    Logger.verbose('Setting active world to', world.yellow);
    try {
      writeFileSync(activeWorldFile, world, 'utf8');
      return true;
    } catch (err) {
      Logger.errorp(
        'Failed to write active world file',
        activeWorldFile.yellow,
        err,
      );
      return false;
    }
  }

  /** A world specified by the config */
  getConfigWorld(): string | null {
    return this.config?.server?.world ?? null;
  }

  /** A world specified by the BRICKADIA_WORLD env variable */
  getEnvWorld(): string | null {
    return env.BRICKADIA_WORLD || null;
  }

  /** Check if a world exists */
  worldExists(world: string): boolean {
    const savedDir = this.config?.server?.savedDir ?? CONFIG_SAVED_DIR;
    const worldPath = path.join(this.path, savedDir, 'Worlds', world + '.brdb');
    return existsSync(worldPath);
  }

  /** Get the world that will be used next startup */
  getNextWorld(): { source: string; file: string } | null {
    const candidates = [
      { source: 'file', file: this.getActiveWorld() },
      { source: 'config', file: this.getConfigWorld() },
      { source: 'env', file: this.getEnvWorld() },
    ];

    return (
      candidates.find(
        (c): c is { source: string; file: string } =>
          !!c.file && this.worldExists(c.file),
      ) ?? null
    );
  }

  /**
   * Resolve the path to the game server binary for steam/override installs.
   * Returns null for launcher-managed installs, where the binary lives in a
   * branch directory the launcher owns and isn't known statically here.
   */
  getGameBinaryPath(): string | null {
    const overrideBinary = getOverrideGameBinary();
    if (overrideBinary) return overrideBinary;

    // a configured branch means the launcher manages the install, not steam
    const isSteam = !this.config.server.branch;
    if (!isSteam) return null;

    const steamBeta = this.config.server.steambeta ?? 'main';
    return path.join(
      getSteamInstallDir(), // steam install directory
      steamBeta, // steam beta branch (or main)
      getSteamGameDir(), // Brickadia
      GAME_BIN_PATH, // path to binary
    );
  }

  /**
   * Resolve the directory the game server binary lives in. Null whenever
   * {@link getGameBinaryPath} can't resolve a binary.
   */
  getGameBinaryDir(): string | null {
    const binary = this.getGameBinaryPath();
    return binary && path.dirname(binary);
  }

  /**
   * Decide the console transport for the next start from `server.console`
   * and the game binary. Throws when the setting can't work here.
   */
  resolveConsoleMode(): ConsoleMode {
    this.#consoleMode = resolveConsoleMode(this.config.server.console, () =>
      binaryHasRemoteConsole(this.getGameBinaryPath()),
    );
    Logger.verbose('Console transport', this.#consoleMode.yellow);
    return this.#consoleMode;
  }

  /** the console transport of the running (or last) game, or null */
  get consoleMode(): ConsoleMode | null {
    return this.#consoleMode;
  }

  // start the server child process
  start(launch?: LaunchOptions) {
    const {
      email,
      password,
      token: confToken,
    }: { email?: string; password?: string; token?: string } = this.config
      .credentials || {};

    const token = confToken || process.env.BRICKADIA_TOKEN || getGlobalToken();

    if (token) {
      Logger.verbose('Starting server with hosting token');
    } else {
      Logger.verbose(
        'Starting server',
        (!email && !password ? 'without' : 'with').yellow,
        'credentials',
      );
    }

    const isSteam = !this.config.server.branch;
    const steamBeta = this.config.server.steambeta ?? 'main';
    const overrideBinary = getOverrideGameBinary();
    const steamBinary = path.join(
      getSteamInstallDir(), // steam install directory
      steamBeta, // steam beta branch (or main)
      getSteamGameDir(), // Brickadia
      GAME_BIN_PATH, // path to binary
    );

    let gameBinary = this.getGameBinaryPath() ?? steamBinary;

    if (overrideBinary) {
      if (!existsSync(overrideBinary)) {
        Logger.error(
          'Override binary',
          overrideBinary.yellow,
          'does not exist!',
        );
        throw new Error(`Override binary ${overrideBinary} does not exist!`);
      }

      Logger.verbose(
        'Using override binary',
        overrideBinary.yellow,
        'instead of',
        steamBinary.yellow,
      );
      gameBinary = overrideBinary;
    } else if (isSteam) {
      Logger.verbose('Using steam binary', steamBeta.yellow);
    } else {
      Logger.verbose(
        'Running',
        (this.config.server.__LOCAL
          ? path.join(__dirname, '../../tools/brickadia.sh')
          : 'brickadia launcher'
        ).yellow,
      );
      if (typeof this.config.server.branch === 'string')
        Logger.verbose('Using branch', this.config.server.branch.yellow);
    }

    // handle local launcher support
    if (launch?.wrappers.length)
      Logger.verbose('Launch wrappers', launch.wrappers.join(' ').yellow);
    if (launch?.crashReportsOffBy.length)
      Logger.verbose(
        'Crash reporting off for plugins',
        launch.crashReportsOffBy.join(', ').yellow,
      );

    const launchArgs = [
      // plugin wrappers each exec the rest of the command line
      ...(launch?.wrappers ?? []),
      ...(isSteam
        ? [gameBinary]
        : [
            this.config.server.__LOCAL
              ? path.join(__dirname, '../../tools/brickadia.sh')
              : 'brickadia',
            this.config.server.branch &&
              `--branch=${this.config.server.branch}`,
            '--server',
            '--',
          ]),
    ];

    const consoleMode = this.#consoleMode ?? this.resolveConsoleMode();
    let consoleKey: string | null = null;
    let keyFile: string | null = null;
    if (consoleMode === 'remote') {
      const savedDir = path.join(
        this.path,
        this.config.server.savedDir ?? CONFIG_SAVED_DIR,
      );
      consoleKey = writeConsoleKey(savedDir);
      keyFile = consoleKeyFile(savedDir);
    }

    const world = this.getNextWorld();
    if (world) {
      Logger.verbose(
        'Using world',
        world.file.yellow,
        'from',
        world.source.yellow,
      );
    } else if (this.config.server.map) {
      Logger.verbose('Using map', this.config.server.map.yellow, 'from config');
    }

    const gameParams = [
      !world &&
        this.config.server.map &&
        `-Environment="${this.config.server.map}"`,
      world && `-World="${world.file}"`,
      '-NotInstalled',
      // -log adds nothing to stdout on Windows
      IS_WINDOWS ? null : '-log',
      // remote file access is on unless explicitly disabled in the config
      this.config.server.remoteFiles === false ? '-NoRemoteFileAccess' : null,
      // crash reports are on unless the config or a plugin turns them off
      ...(this.config.server.crashreports === false ||
      launch?.crashReportsOffBy.length
        ? crashReportArgs(gameBinary)
        : []),
      checkWsl() === 1 ? '-OneThread' : null,
      this.path ? `-UserDir="${this.path}"` : null,
      token ? `-Token="${token}"` : null, // remove token argument if not provided
      !token && email ? `-User="${email}"` : null, // remove email argument if not provided or token is provided
      !token && password ? `-Password="${password}"` : null, // remove password argument if not provided or token is provided
      `-port="${this.config.server.port}"`,
      // console port 0 lets the system pick; the instance record says which.
      // The key is in the key file, never here, where `ps` would show it
      ...(consoleMode === 'remote'
        ? [
            '-RemoteConsole',
            '-RemoteConsolePort=0',
            `-RemoteConsoleName="${path.basename(path.dirname(this.path)).replace(/"/g, '')}"`,
          ]
        : []),
    ];
    // remove unused/empty arguments
    const notEmpty = (arg: unknown): arg is string =>
      typeof arg === 'string' && arg.length > 0;
    const command = launchArgs.filter(notEmpty);
    const ownArgs = gameParams.filter(notEmpty);
    const configArgs = [this.config.server.launchArgs].filter(notEmpty);
    const pluginArgs = (launch?.args ?? []).filter(notEmpty);
    const params = IS_WINDOWS
      ? windowsCommandLine(command, [...ownArgs, ...configArgs], pluginArgs)
      : linuxCommandLine(command, ownArgs, configArgs, pluginArgs);
    Logger.verbose('Params for spawn', hideLaunchSecrets(params));

    // the game only reads its listing setting from its settings file
    if (this.path) {
      try {
        writeListing(this.path, this.config);
      } catch (err) {
        Logger.warnp(
          'Could not set the server listing in the game settings:',
          (err as Error)?.message ?? err,
        );
      }
    }

    // the remote console ignores instance records that started before this
    const spawned = Math.floor(Date.now() / 1000);
    let child: ChildProcessWithoutNullStreams;
    try {
      if (IS_WINDOWS) {
        const [argv0, ...args] = params;
        child = spawn(command[0], args, {
          argv0,
          env: { ...env, ...launch?.env },
          windowsHide: true,
          windowsVerbatimArguments: true,
        });
      } else {
        // Either unbuffer or stdbuf must be used because brickadia's output is buffered
        // this means that multiple lines can be bundled together if the output buffer is not full
        // unfortunately without stdbuf or unbuffer, the output would not happen immediately
        child = spawn('stdbuf', params, {
          env: { ...env, ...launch?.env },
        });
      }
    } catch (err) {
      // some failures (EINVAL, a file that is not a program) throw rather
      // than emit an error event
      process.nextTick(() => this.spawnErrorListener(err as Error));
      return;
    }
    this.#child = child;
    child.on('error', err => {
      if (this.#child !== child) return;
      // with a pid the game is running, and its exit event still comes
      if (child.pid) Logger.verbose('Game process error', err.message);
      else this.spawnErrorListener(err);
    });

    Logger.verbose('Spawn process', child.pid ?? 'failed'.red);

    if (consoleMode === 'remote' && consoleKey && child.pid) {
      // behind a launch wrapper the game is another process (a Windows
      // wrapper can't exec in place), found by the key file instead
      const transport = new RemoteTransport(child.pid, consoleKey, spawned, {
        keyFile: launch?.wrappers.length && keyFile ? keyFile : undefined,
      });
      this.#transport = transport;
      this.#unknownCommands.clear();
      this.#earlyOutput = [];
      this.#consoleReached = false;
      transport.on('line', this.lineListener);
      transport.start(REMOTE_CONNECT_TIMEOUT).then(
        () => {
          if (this.#transport === transport) this.#consoleReached = true;
        },
        err => {
          if (this.#transport !== transport) return;
          Logger.error(
            'Could not reach the game through its remote console:',
            err.message,
          );
          Logger.error('Stopping the server, as omegga cannot control it');
          this.#killGame(child, transport);
        },
      );
    }

    child.stdin.setDefaultEncoding('utf8');
    this.#stdoutLines = new StdoutLineTracker();
    this.#outInterface = readline.createInterface({
      input: child.stdout,
      terminal: false,
    });
    this.#errInterface = readline.createInterface({
      input: child.stderr,
      terminal: false,
    });
    this.attachListeners();
    Logger.verbose('Attached listeners');
  }

  // write a string to the child process
  write(line: string) {
    if (this.#transport) {
      // the remote console has no line length limit
      for (const command of line.split(/\r?\n/)) {
        if (!command) continue;
        Logger.verbose('WRITE'.green, command);
        this.#transport.exec(command).then(
          answer => {
            if (answer.status !== 0)
              Logger.verbose('Command failed:', command, answer.value);
            this.#unknownCommands.check(command, answer);
          },
          err => Logger.verbose('Command not sent:', command, err.message),
        );
      }
      return;
    }
    if (line.length >= 512) {
      // show a warning
      Logger.warn(
        'WARNING'.yellow,
        'The following line was called and is',
        'longer than allowed limit'.red,
      );
      Logger.warn(line.replace(/\n$/, ''));
      // throw a fake error to get the line number
      try {
        throw new Error('Console Line Too Long');
      } catch (err) {
        Logger.warn(err);
      }
      return;
    }
    if (this.#child) {
      Logger.verbose('WRITE'.green, line.replace(/\n$/, ''));
      this.#child.stdin.write(line);
    }
  }

  // write a line to the child process
  writeln(line: string) {
    this.write(line + '\n');
  }

  /**
   * Run a console command and collect the lines it logged, by its execution
   * number. Needs the remote console; rejects when the game isn't running.
   */
  execCapture(command: string): Promise<CapturedOutput> {
    return this.#withRemote(transport => {
      Logger.verbose('WRITE'.green, command);
      return transport.execCapture(command).then(output => {
        this.#unknownCommands.check(command, output);
        return output;
      });
    });
  }

  /** Run a Luau script through the remote console. */
  evalLuau(script: string): Promise<CapturedOutput> {
    return this.#withRemote(transport => {
      Logger.verbose('EVAL'.green, script);
      return transport.eval(script);
    });
  }

  /** The game's state, from the remote console. */
  getInstanceInfo(): Promise<InstanceInfo> {
    return this.#withRemote(transport => transport.info());
  }

  /** Console commands and variables matching the text typed so far. */
  getConsoleCompletions(text: string, offset?: number): Promise<Completions> {
    return this.#withRemote(transport => transport.query(text, offset));
  }

  // the stdio console has none of the remote console's requests, so these
  // reject at once instead of waiting for a connection that never comes
  #withRemote<T>(fn: (transport: RemoteTransport) => Promise<T>): Promise<T> {
    if (this.#transport) return fn(this.#transport);
    return Promise.reject(
      new Error(
        this.#consoleMode === 'stdio'
          ? 'the remote console is unavailable: this server uses the stdio console'
          : 'the remote console is unavailable: the server is not running',
      ),
    );
  }

  /**
   * pid of the running game process, or null when it isn't running.
   *
   * On Linux the child is spawned through `stdbuf`, which execs the game in
   * place, so this is the game's own pid and /proc entry. Behind a launch
   * wrapper with the remote console it is the pid the game's console reports.
   */
  get pid(): number | null {
    if (!this.#child) return null;
    return this.#transport?.gamePid ?? this.#child.pid ?? null;
  }

  /**
   * Kill the game at once, without `quit` or plugin unloading: for when
   * omegga itself is about to be ended. stop() still settles afterwards.
   */
  kill() {
    if (this.#child) this.#killGame(this.#child);
  }

  /**
   * SIGKILL the spawned process, and the game too when a launch wrapper
   * started it as another process: a Windows child outlives its parent.
   */
  #killGame(
    child: ChildProcessWithoutNullStreams,
    transport = this.#transport,
  ) {
    const running = child.exitCode === null && child.signalCode === null;
    if (IS_WINDOWS && running && child.pid) {
      // the whole tree, so a wrapped game goes too, found or not
      spawnSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], {
        stdio: 'ignore',
        windowsHide: true,
      });
    }
    // a game outside the tree (its wrapper gone): only while its console is
    // still connected, so the pid can't have been given to another process
    const game = transport?.gamePid;
    if (game && game !== child.pid && transport?.connected) {
      try {
        process.kill(game, 'SIGKILL');
      } catch {
        // already gone
      }
    }
    child.kill('SIGKILL');
  }

  /**
   * Stop the server; resolves once the game process is gone. With the remote
   * console the game gets `quit` and some time to exit before it is killed.
   * With stdio it is killed at once.
   */
  stop(): Promise<void> {
    const child = this.#child;
    if (!child) {
      Logger.verbose('Cannot stop server as no subprocess exists');
      return Promise.resolve();
    }
    if (child.exitCode !== null || child.signalCode !== null)
      return Promise.resolve();
    const exited = new Promise<void>(resolve =>
      child.once('exit', () => resolve()),
    );

    if (this.#consoleMode === 'remote') {
      this.#stopping ??= this.#quit(child, exited).finally(
        () => (this.#stopping = null),
      );
      return this.#stopping;
    }

    Logger.verbose('Forcibly stopping server');
    // kill the process
    child.kill('SIGINT');

    // ...kill it again just to make sure it's dead. this signals the pid
    // directly rather than shelling out: slim container images have no
    // `kill` binary, only the shell builtin, and spawn cannot use that.
    child.kill('SIGKILL');
    return exited;
  }

  async #quit(child: ChildProcessWithoutNullStreams, exited: Promise<void>) {
    const transport = this.#transport;
    if (transport?.connected) {
      Logger.verbose('Stopping server with quit');
      transport
        .quit()
        .catch(err => Logger.verbose('quit request failed:', err.message));
    } else if (!IS_WINDOWS) {
      // the game also shuts down cleanly on SIGINT
      Logger.verbose('Stopping server with SIGINT');
      child.kill('SIGINT');
    } else {
      // a Windows process can't be asked to stop without the console
      Logger.verbose('Killing server, as the remote console is not connected');
      this.#killGame(child);
    }

    let timer: NodeJS.Timeout | undefined;
    const timedOut = await Promise.race([
      exited.then(() => false),
      new Promise<boolean>(resolve => {
        timer = setTimeout(() => resolve(true), QUIT_TIMEOUT);
      }),
    ]);
    clearTimeout(timer);
    if (!timedOut) return;

    Logger.warn(
      `Server did not exit within ${QUIT_TIMEOUT / 1000} seconds, killing it`,
    );
    this.#killGame(child);
    await Promise.race([
      exited,
      new Promise<void>(resolve => {
        timer = setTimeout(resolve, 2000);
      }),
    ]);
    clearTimeout(timer);
  }

  // detaches listeners
  cleanup() {
    if (!this.#child) return;

    Logger.verbose('Cleaning up brickadia server');

    // detach listener
    this.detachListeners();

    this.#transport?.off('line', this.lineListener);
    this.#transport?.close();
    this.#transport = null;
    this.#child = null;
    this.#outInterface = null;
    this.#errInterface = null;
  }

  // attaches proxy event listeners
  attachListeners() {
    this.#outInterface?.on(
      'line',
      this.#transport ? this.stdoutListener : this.stdioListener,
    );
    this.#errInterface?.on('line', this.errorListener);
    this.#child?.on('exit', this.exitListener);
    this.#child?.on('close', () => {});
  }

  // removes previously attached proxy event listeners
  detachListeners() {
    this.#outInterface?.off('line', this.stdioListener);
    this.#outInterface?.off('line', this.stdoutListener);
    this.#errInterface?.off('line', this.errorListener);
    this.#child?.off('exit', this.exitListener);
    this.#child?.removeAllListeners('close');
  }

  // -- listeners for basic events (line, err, exit)
  errorListener(line: string) {
    this.#keepEarlyOutput(line);
    Logger.verbose('ERROR'.red, line);
    this.emit('err', line);
    for (const { match, solution, name, message } of knownErrors) {
      if (line.match(match)) {
        Logger.error(
          `Encountered ${name.red}. ${
            solution ? 'Known fix:\n  ' + solution : message || 'Unknown error.'
          }`,
        );
      }
    }
  }

  #keepEarlyOutput(line: string) {
    if (!this.#transport || this.#consoleReached) return;
    if (this.#earlyOutput.length < EARLY_OUTPUT_LINES)
      this.#earlyOutput.push(stripAnsi(line));
  }

  /**
   * The game exited before its remote console connected, so none of its
   * output was shown: show it, once its output streams have closed.
   */
  async #reportEarlyExit(
    child: ChildProcessWithoutNullStreams | null,
    code: number | null,
    signal: NodeJS.Signals | null,
  ) {
    if (child && !child.stdout.closed)
      await new Promise<void>(resolve => {
        const timer = setTimeout(resolve, 1000);
        child.once('close', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    Logger.error(
      'The game exited before omegga could connect to it',
      signal ? `(signal ${signal})` : `(exit code ${code})`,
    );
    if (this.#earlyOutput.length) {
      Logger.error('The game printed:');
      for (const line of this.#earlyOutput) Logger.error('  ' + line);
    } else {
      Logger.error('The game printed nothing');
    }
  }

  /** The game hit an instruction the CPU doesn't have: say why, when it can be told. */
  #explainIllegalInstruction() {
    const cpu = cpuNotice(missingCpuFlags());
    Logger.error(
      cpu ??
        'The game crashed with an illegal instruction (SIGILL). This usually means the CPU is missing an instruction set the game needs.',
    );
  }

  /** The game could not be started: stop as if it had exited. */
  spawnErrorListener(err: Error) {
    Logger.error('Could not start the game server:', err.message);
    this.emit('closed', null, null);
    this.cleanup();
  }

  exitListener(code: number | null, signal: NodeJS.Signals | null) {
    Logger.verbose('Exit listener fired');
    const transport = this.#transport;
    if (!transport) {
      if (signal === 'SIGILL') this.#explainIllegalInstruction();
      this.emit('closed', code, signal);
      this.cleanup();
      return;
    }
    transport.removeRecord();
    const child = this.#child;
    const early = this.#consoleReached
      ? Promise.resolve()
      : this.#reportEarlyExit(child, code, signal);
    // the last log lines (LogExit) can still be on their way
    Promise.all([transport.waitClosed(1000), early]).then(() => {
      if (signal === 'SIGILL') this.#explainIllegalInstruction();
      // a launch wrapper that exited while its game still runs: the game
      // would keep the server's ports with nothing left to stop it. Its
      // console still being connected means the pid is still the game's
      const game = transport.gamePid;
      if (transport.connected && game && game !== child?.pid) {
        Logger.warn('The launch wrapper exited before the game, killing it');
        try {
          process.kill(game, 'SIGKILL');
        } catch {
          // already gone
        }
      }
      // stop() resolved on the exit, so a new game may have started since:
      // this game's late cleanup must not detach that one
      if (this.#child !== child) {
        transport.off('line', this.lineListener);
        transport.close();
        return;
      }
      this.emit('closed', code, signal);
      this.cleanup();
    });
  }

  /**
   * stdout with the remote console: the log comes from the console, so this
   * only looks for the port and for what the crash handler prints after the
   * log has stopped.
   */
  stdoutListener(line: string) {
    this.#keepEarlyOutput(line);
    this.#transport?.offerStdoutLine(line);
    if (STDOUT_CRASH_REGEX.test(line)) this.emit('err', stripAnsi(line));
  }

  /** a log line from the stdio console */
  stdioListener(line: string) {
    const text = stripAnsi(line);
    this.emit('line', text, this.#stdoutLines.info(text));
  }

  /** a log line, with where it came from */
  lineListener(line: string, info: LogLineInfo) {
    this.emit('line', stripAnsi(line), info);
  }
}
