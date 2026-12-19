import Logger from '@/logger';
import { type IPluginLaunch } from '@/plugin';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { PLATFORM, platformName } from './plugin/platform';

/**
 * Runtime check of a doc.json `launch` block (see IPluginLaunch); doc.json is
 * plugin-supplied JSON, so the declared type alone proves nothing.
 */
export const PluginLaunchSchema: z.ZodType<IPluginLaunch> = z
  .object({
    wrapper: z
      .union([z.string().min(1), z.record(z.string(), z.string().min(1))])
      .optional(),
    args: z.array(z.string()).optional(),
    env: z.record(z.string(), z.string()).optional(),
    crashReports: z.boolean().optional(),
  })
  .strict();

export interface LaunchOptions {
  /** outermost first: each wrapper runs the rest of the command */
  wrappers: string[];
  args: string[];
  env: Record<string, string>;
  /** plugins that asked for the game's crash reporting to be off */
  crashReportsOffBy: string[];
}

export interface LaunchSource {
  name: string;
  /** absolute plugin directory */
  dir: string;
  /** plugin format; sandboxed formats can't change the launch */
  format: string;
  launch: unknown;
}

// a wrapper runs native code next to the game, which would let a sandboxed
// plugin escape its sandbox
const SANDBOXED_FORMATS = new Set(['node_safe']);

// Windows has no execute bit (X_OK only checks that the file exists), so
// there the extension decides what can be run. Batch files are left out: node
// only runs them through cmd.exe, which would reparse the game's command line
const WINDOWS_EXECUTABLES = new Set(['.exe', '.com']);

function isExecutable(file: string, platform: string) {
  try {
    fs.accessSync(file, fs.constants.X_OK);
  } catch {
    return false;
  }
  return (
    platform !== 'windows' ||
    WINDOWS_EXECUTABLES.has(path.extname(file).toLowerCase())
  );
}

/** `${pluginDir}` and `${dataDir}` are the only placeholders. */
function expand(value: string, pluginDir: string, dataDir: string) {
  return value
    .split('${pluginDir}')
    .join(pluginDir)
    .split('${dataDir}')
    .join(dataDir);
}

/**
 * Merge the launch blocks of the given plugins, in load order. Invalid blocks
 * are logged and skipped rather than failing the server start. Later plugins
 * win on env conflicts; wrappers nest with the first plugin outermost.
 */
export function collectLaunchOptions(
  sources: LaunchSource[],
  dataDir: string,
  platform: string = PLATFORM,
): LaunchOptions {
  const options: LaunchOptions = {
    wrappers: [],
    args: [],
    env: {},
    crashReportsOffBy: [],
  };

  for (const source of sources) {
    if (source.launch === undefined) continue;

    if (SANDBOXED_FORMATS.has(source.format)) {
      Logger.warn(
        'Ignoring launch options from sandboxed plugin',
        source.name.yellow,
      );
      continue;
    }

    const parsed = PluginLaunchSchema.safeParse(source.launch);
    if (!parsed.success) {
      Logger.warn(
        'Ignoring invalid launch options from plugin',
        source.name.yellow,
        parsed.error.message,
      );
      continue;
    }
    const launch = parsed.data;
    const dir = path.resolve(source.dir);

    const wrapperFile =
      typeof launch.wrapper === 'string'
        ? launch.wrapper
        : Object.entries(launch.wrapper ?? {}).find(
            ([name]) => platformName(name) === platform,
          )?.[1];
    if (launch.wrapper && !wrapperFile)
      Logger.verbose(
        'Plugin',
        source.name.yellow,
        'has no launch wrapper for',
        platform,
      );

    if (wrapperFile) {
      const wrapper = path.resolve(dir, wrapperFile);
      if (!wrapper.startsWith(dir + path.sep)) {
        Logger.warn(
          'Ignoring launch options from plugin',
          source.name.yellow,
          '(wrapper is outside the plugin directory)',
        );
        continue;
      }
      if (!isExecutable(wrapper, platform)) {
        Logger.warn(
          'Ignoring launch options from plugin',
          source.name.yellow,
          `(wrapper ${wrapperFile} is missing or not executable)`,
        );
        continue;
      }
      options.wrappers.push(wrapper);
    }

    for (const arg of launch.args ?? [])
      options.args.push(expand(arg, dir, dataDir));
    for (const [key, value] of Object.entries(launch.env ?? {}))
      options.env[key] = expand(value, dir, dataDir);
    if (launch.crashReports === false)
      options.crashReportsOffBy.push(source.name);
  }

  return options;
}
