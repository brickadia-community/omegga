/*
  Runs a plugin's setup.sh. Windows has no bash, so there the script runs in
  just-bash, a bash interpreter written in TypeScript. just-bash's own
  commands (cp, rm, mkdir, sed, ...) work inside the plugin directory, and
  every other program on PATH runs as itself, from the script's directory.
  It is not a security boundary, since those programs run natively with full
  access. Linux uses the real bash unless the experimental sandbox is turned
  on.
*/

import Logger from '@/logger';
import { IS_WINDOWS, PLUGIN_POSTINSTALL } from '@/softconfig';
import crossSpawn from 'cross-spawn';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/** where the plugin directory appears inside the sandbox */
export const SANDBOX_PLUGIN_DIR = '/plugin';

/** Always runnable, from the node running omegga, whatever PATH holds. */
export const NODE_COMMANDS = ['npm', 'npx', 'node'] as const;

/**
 * The programs on PATH, by the name a script calls them: on Windows a file
 * with a PATHEXT extension, called without it; elsewhere any executable
 * file. The first directory on PATH wins, as in a shell.
 */
export function findHostPrograms(
  env: NodeJS.ProcessEnv = process.env,
  platform: string = process.platform,
): Map<string, string> {
  const windows = platform === 'win32';
  const exts = (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD')
    .split(';')
    .map(e => e.toLowerCase())
    .filter(Boolean);
  const programs = new Map<string, string>();
  for (const dir of (env.PATH ?? '').split(windows ? ';' : ':')) {
    if (!dir) continue;
    let entries: string[];
    try {
      entries = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const entry of entries) {
      const file = path.join(dir, entry);
      let name = entry;
      if (windows) {
        const ext = path.extname(entry).toLowerCase();
        if (!exts.includes(ext)) continue;
        name = entry.slice(0, -ext.length).toLowerCase();
      } else {
        try {
          if (!fs.statSync(file).isFile()) continue;
          fs.accessSync(file, fs.constants.X_OK);
        } catch {
          continue;
        }
      }
      if (name && !programs.has(name)) programs.set(name, file);
    }
  }
  return programs;
}

export interface SetupResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface HostRun {
  command: string;
  args: string[];
  /** real directory the program runs in */
  cwd: string;
  /** the program found on PATH; unset for the node commands */
  file?: string;
  /** what the script piped or redirected into it */
  stdin?: Buffer;
  /** variables the script exported, added to omegga's environment */
  env?: Record<string, string>;
}

/**
 * Runs a host command, resolving with its exit code. stdout is bytes, as a
 * pipe carries them; stderr is text.
 */
export type HostRunner = (
  run: HostRun,
  output: {
    stdout: (chunk: Buffer | string) => void;
    stderr: (s: string) => void;
  },
) => Promise<number>;

/**
 * Variables the sandbox itself exports with its own paths in them; the
 * host program keeps omegga's real ones
 */
const SANDBOX_ENV = new Set(['HOME', 'PATH', 'PWD', 'OLDPWD']);

/** Whether setup.sh runs in the sandbox rather than the system's bash. */
export function useSandbox(experimentalSandbox?: boolean) {
  return IS_WINDOWS || experimentalSandbox === true;
}

/**
 * Map a sandbox path to the real one. Only paths inside the plugin directory
 * have a real counterpart; anything else is null. A segment with `\` or `:`
 * is refused too: Windows would read it as more segments or another drive,
 * which could lead outside the plugin directory.
 */
export function toHostPath(pluginDir: string, sandboxPath: string) {
  const rel = path.posix.relative(
    SANDBOX_PLUGIN_DIR,
    path.posix.resolve(SANDBOX_PLUGIN_DIR, sandboxPath),
  );
  if (rel.startsWith('..') || path.posix.isAbsolute(rel)) return null;
  const segments = rel.split('/').filter(Boolean);
  if (segments.some(s => s.includes('\\') || s.includes(':'))) return null;
  return path.join(pluginDir, ...segments);
}

/**
 * npm and npx are .cmd shims on Windows, which node only spawns through a
 * shell, and a shell would reparse the arguments. Both ship with node as
 * scripts, so they run on node directly.
 */
function hostSpawnArgs(command: string, args: string[], file?: string) {
  if (command === 'node' && !file) return { file: process.execPath, args };
  if (!IS_WINDOWS) return { file: file ?? command, args };
  const npmCli = path.join(
    path.dirname(process.execPath),
    'node_modules/npm/bin',
    `${command}-cli.js`,
  );
  if ((command === 'npm' || command === 'npx') && fs.existsSync(npmCli))
    return { file: process.execPath, args: [npmCli, ...args] };
  return { file: file ?? command, args };
}

// .cmd and .bat files only run through cmd.exe, which reparses the command
// line; cross-spawn escapes the arguments for it
const needsCmd = (file: string) =>
  IS_WINDOWS && /\.(cmd|bat)$/i.test(path.extname(file));

export const spawnHostCommand: HostRunner = (
  { command, args, cwd, file, stdin, env },
  output,
) =>
  new Promise(resolve => {
    const spawnArgs = hostSpawnArgs(command, args, file);
    const options = {
      cwd,
      env: env ? { ...process.env, ...env } : process.env,
      stdio: [stdin?.length ? 'pipe' : 'ignore', 'pipe', 'pipe'] as (
        | 'pipe'
        | 'ignore'
      )[],
      windowsHide: true,
    };
    const child = needsCmd(spawnArgs.file)
      ? crossSpawn(spawnArgs.file, spawnArgs.args, options)
      : spawn(spawnArgs.file, spawnArgs.args, options);
    if (stdin?.length && child.stdin) {
      // a program that exits without reading all of it is not an error
      child.stdin.on('error', () => {});
      child.stdin.end(stdin);
    }
    child.stdout?.on('data', (chunk: Buffer) => output.stdout(chunk));
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => output.stderr(chunk));
    child.once('error', err => {
      output.stderr(`${command}: ${err.message}\n`);
      resolve(127);
    });
    child.once('close', code => resolve(code ?? 1));
  });

/** Run setup.sh in just-bash, with the plugin directory mounted read-write. */
export async function runSandboxedSetup(
  pluginDir: string,
  {
    runHost = spawnHostCommand,
    programs = findHostPrograms(),
  }: { runHost?: HostRunner; programs?: Map<string, string> } = {},
): Promise<SetupResult> {
  // just-bash is ESM and large, and only installs and updates need it
  const {
    Bash,
    InMemoryFs,
    MountableFs,
    ReadWriteFs,
    defineCommand,
    getCommandNames,
    latin1FromBytes,
  } = await import('just-bash');

  const fs = new MountableFs({
    base: new InMemoryFs(),
    mounts: [
      {
        mountPoint: SANDBOX_PLUGIN_DIR,
        filesystem: new ReadWriteFs({ root: pluginDir }),
      },
    ],
  });

  // just-bash's own commands win, so file changes made with cp, rm, mkdir
  // and the like stay inside the plugin directory
  const own = new Set(getCommandNames());
  const hostPrograms = new Map<string, string | undefined>(
    [...programs].filter(([name]) => !own.has(name)),
  );
  for (const command of NODE_COMMANDS) hostPrograms.set(command, undefined);

  const hostCommands = [...hostPrograms].map(([command, file]) =>
    defineCommand(command, async (args, ctx) => {
      const cwd = toHostPath(pluginDir, ctx.cwd);
      if (!cwd)
        return {
          stdout: '',
          stderr: `${command}: must run inside ${SANDBOX_PLUGIN_DIR}\n`,
          exitCode: 126,
        };
      const stdout: Buffer[] = [];
      let stderr = '';
      const env = Object.fromEntries(
        Object.entries(ctx.exportedEnv ?? {}).filter(
          ([name]) => !SANDBOX_ENV.has(name),
        ),
      );
      const stdin = Buffer.from(latin1FromBytes(ctx.stdin), 'latin1');
      const exitCode = await runHost(
        {
          command,
          args,
          cwd,
          ...(file ? { file } : {}),
          ...(stdin.length ? { stdin } : {}),
          ...(Object.keys(env).length ? { env } : {}),
        },
        {
          stdout: chunk =>
            stdout.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk),
          stderr: s => (stderr += s),
        },
      );
      // bytes, so a pipe into tar or gunzip gets them unchanged
      return {
        stdout: Buffer.concat(stdout).toString('latin1'),
        stdoutKind: 'bytes' as const,
        stderr,
        exitCode,
      };
    }),
  );

  const bash = new Bash({
    fs,
    cwd: SANDBOX_PLUGIN_DIR,
    customCommands: hostCommands,
  });
  const script = path.posix.join(SANDBOX_PLUGIN_DIR, PLUGIN_POSTINSTALL);
  return bash.exec(`bash ${script}`);
}

/** Run setup.sh with the system's bash, as omegga always has on Linux. */
function runBashSetup(pluginDir: string): Promise<SetupResult> {
  return new Promise(resolve => {
    const script = path.join(pluginDir, PLUGIN_POSTINSTALL);
    fs.chmodSync(script, 0o755);
    const child = spawn('bash', [script], { cwd: pluginDir });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => (stdout += chunk));
    child.stderr.on('data', chunk => (stderr += chunk));
    child.once('error', err =>
      resolve({ exitCode: 127, stdout, stderr: err.message }),
    );
    child.once('close', code =>
      resolve({ exitCode: code ?? 1, stdout, stderr }),
    );
  });
}

/** Run a plugin's setup.sh, in the sandbox where {@link useSandbox} says so. */
export async function runSetupScript(
  pluginDir: string,
  { experimentalSandbox }: { experimentalSandbox?: boolean } = {},
): Promise<SetupResult> {
  const sandbox = useSandbox(experimentalSandbox);
  Logger.verbose(
    'Running',
    PLUGIN_POSTINSTALL,
    sandbox ? 'in the bash sandbox' : 'with bash',
  );
  return sandbox ? runSandboxedSetup(pluginDir) : runBashSetup(pluginDir);
}
