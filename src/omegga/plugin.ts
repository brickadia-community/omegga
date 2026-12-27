import Logger from '@/logger';
import { type IPluginCommand, type IPluginDocumentation } from '@/plugin';
import soft from '@/softconfig';
import { openDb } from '@/db/connection';
import { runPluginMigrations } from '@/db/migrate';
import { importNedbIfNeeded } from '@/db/nedbImport';
import * as pluginSchema from '@/db/pluginSchema';
import { and, count, eq } from 'drizzle-orm';
import {
  drizzle,
  type BetterSQLite3Database,
} from 'drizzle-orm/better-sqlite3';
import { isPlainObject, minBy } from 'lodash';
import fs from 'node:fs';
import path from 'node:path';
import { collectLaunchOptions, type LaunchOptions } from './launch';
import type Player from './player';
import { Plugin } from './plugin/interface';
import { PLATFORM, platformSupport } from './plugin/platform';
import RpcPlugin from './plugin/plugin_jsonrpc_stdio';
import NodeVmPlugin from './plugin/plugin_node_safe';
import NodePlugin from './plugin/plugin_node_unsafe';
import type Omegga from './server';

export interface IPluginJSON {
  formatVersion: number;
  omeggaVersion: string;
  emitConfig?: string;
  dependencies?: {
    [pluginName: string]: { optional?: boolean; repo?: string } | string;
  };
  loadPriority?: number;
  loadBefore?: string[];
  loadAfter?: string[];
  /**
   * Platforms the plugin runs on: `linux` or `windows` (`win32` works too,
   * as in npm); `!name` excludes one. Same rules as npm's `os` field.
   */
  os?: string[];
}

// TODO: move doc.json to this file (maybe)
// TODO: cleaner plugin error messages

// key-value storage for a plugin
export class PluginStorage {
  private db: BetterSQLite3Database;
  plugin: Plugin;
  name: string;

  constructor(db: BetterSQLite3Database, plugin: Plugin) {
    this.db = db;
    this.plugin = plugin;
    this.name = plugin.getName();
  }

  // get the initial config values
  getDefaultConfig() {
    const doc = this.plugin.getDocumentation();
    if (!doc) return {};
    if (!doc.config) return {};
    const config: Record<string, unknown> = {};
    for (const k in doc.config) {
      config[k] = doc.config[k].default;
    }
    return config;
  }

  // set the config field for this plugin
  async setConfig(value: unknown) {
    this.db
      .insert(pluginSchema.pluginConfig)
      .values({ plugin: this.name, value: value as Record<string, unknown> })
      .onConflictDoUpdate({
        target: pluginSchema.pluginConfig.plugin,
        set: { value: value as Record<string, unknown> },
      })
      .run();
  }

  // get the config for this plugin
  async getConfig(): Promise<Record<string, unknown> | null> {
    const row = this.db
      .select()
      .from(pluginSchema.pluginConfig)
      .where(eq(pluginSchema.pluginConfig.plugin, this.name))
      .get();
    if (!row) return null;
    return row.value;
  }

  /** Wipes the configs for the plugin. */
  async wipeConfig() {
    this.db
      .delete(pluginSchema.pluginConfig)
      .where(eq(pluginSchema.pluginConfig.plugin, this.name))
      .run();
  }

  /** Initializes the configs for the plugin into the database and sets default configs. */
  async init() {
    const defaultConf = this.getDefaultConfig();
    const config = await this.getConfig();
    await this.setConfig({
      // use default config
      ...defaultConf,
      // override with actual config values
      ...(config ? config : {}),
    });
  }

  // get a stored object
  async get<T>(key: string) {
    if (typeof key !== 'string' || key.length === 0) return;
    const row = this.db
      .select()
      .from(pluginSchema.pluginStore)
      .where(
        and(
          eq(pluginSchema.pluginStore.plugin, this.name),
          eq(pluginSchema.pluginStore.key, key),
        ),
      )
      .get();
    if (!row) return null;
    return row.value as T;
  }

  // delete a stored object
  async delete(key: string) {
    if (typeof key !== 'string' || key.length === 0) return;
    this.db
      .delete(pluginSchema.pluginStore)
      .where(
        and(
          eq(pluginSchema.pluginStore.plugin, this.name),
          eq(pluginSchema.pluginStore.key, key),
        ),
      )
      .run();
  }

  // clear all stored values
  async wipe() {
    this.db
      .delete(pluginSchema.pluginStore)
      .where(eq(pluginSchema.pluginStore.plugin, this.name))
      .run();
  }

  // count number of objects in store
  async count() {
    const result = this.db
      .select({ count: count() })
      .from(pluginSchema.pluginStore)
      .where(eq(pluginSchema.pluginStore.plugin, this.name))
      .get();
    return result?.count ?? 0;
  }

  // get keys of all objects in store
  async keys() {
    const rows = this.db
      .select({ key: pluginSchema.pluginStore.key })
      .from(pluginSchema.pluginStore)
      .where(eq(pluginSchema.pluginStore.plugin, this.name))
      .all();
    return rows.map(r => r.key);
  }

  // set a stored value
  async set<T = unknown>(key: string, value: T) {
    if (typeof key !== 'string' || key.length === 0) return;
    // the value column is NOT NULL and drizzle's json mode passes JS null/
    // undefined through as SQL NULL (and values that serialize to undefined,
    // e.g. functions); treat all of these as a delete, matching get()'s null
    // return for absent keys (NeDB silently stored such values)
    if (value == null || JSON.stringify(value) === undefined)
      return this.delete(key);
    this.db
      .insert(pluginSchema.pluginStore)
      .values({ plugin: this.name, key, value })
      .onConflictDoUpdate({
        target: [pluginSchema.pluginStore.plugin, pluginSchema.pluginStore.key],
        set: { value },
      })
      .run();
  }
}

/**
 * The names of plugins that each wait for another of them to load, or null
 * when no plugin without a place in the load order waits like that.
 */
function findCycle(
  graph: ReadonlyMap<string, { behind: string[]; placed: boolean }>,
): string[] | null {
  const waiting = [...graph].filter(([, node]) => !node.placed);
  if (!waiting.length) return null;

  // the plugins that load after each one
  const after = new Map(waiting.map(([name]) => [name, new Set<string>()]));
  for (const [name, node] of waiting)
    for (const before of node.behind) after.get(before)?.add(name);
  const allAfter = (name: string) => {
    const found = new Set([name]);
    for (const next of found)
      for (const other of after.get(next) ?? []) found.add(other);
    return found.size;
  };

  // while nothing can be placed, every plugin left has to load before another
  // one that is left, so following those comes back around. From the plugin
  // with the fewest after it, that is a circle nothing else has to follow
  const chain: string[] = [];
  let name = minBy(
    waiting.map(([name]) => name),
    allAfter,
  );
  while (name !== undefined && !chain.includes(name)) {
    chain.push(name);
    [name] = after.get(name) ?? [];
  }
  return name === undefined ? null : chain.slice(chain.indexOf(name));
}

/*
  Plugin Loader and Scanner
    Allows omegga to scan in plugins and load them
*/
export class PluginLoader {
  path: string;
  dataPath: string;
  // undefined when constructed from the CLI (config commands)
  omegga: Omegga | undefined;
  pluginDb: BetterSQLite3Database;
  formats: (typeof Plugin)[];
  plugins: Plugin[];

  commands: Record<string, IPluginCommand & { _plugin: Plugin }> = {};
  documentation: Record<string, IPluginDocumentation & { _plugin: Plugin }> =
    {};

  constructor(workDir: string, omegga?: Omegga) {
    this.path = path.join(workDir, soft.PLUGIN_PATH);
    this.omegga = omegga;

    this.dataPath = path.join(workDir, soft.DATA_PATH);
    const sqlite = openDb(path.join(this.dataPath, soft.PLUGINS_DB));
    this.pluginDb = drizzle(sqlite);
    runPluginMigrations(this.pluginDb);

    this.plugins = [];

    Logger.verbose('Loading plugin formats');
    this.formats = [RpcPlugin, NodeVmPlugin, NodePlugin];
    Logger.verbose('Found plugin formats:', this.formats);

    if (omegga) {
      // soon to be deprecated !help
      omegga.on('chatcmd:help', this.showHelp.bind(this));

      // use /plugins to get help
      omegga.on('cmd:plugins', this.showHelp.bind(this));
    }
  }

  // determine if this command is a command on the plugin
  isCommand(cmd: string) {
    return cmd === 'plugins' || this.plugins.some(p => p.isCommand(cmd));
  }

  // unload and load all installed plugins
  async reload() {
    let ok = true;
    Logger.verbose('Reloading plugins');
    for (const p of this.plugins) {
      try {
        // unload the plugin if it's loaded
        if (p.isLoaded()) await p.unload();

        // load the plugin if it successfully unloaded
        if (!p.isLoaded()) {
          // only load it if it is enabled
          if (p.isEnabled()) {
            Logger.verbose(
              'Loading plugin',
              p.getFormat(),
              p.getName().underline,
            );
            if (!(await p.load())) ok = false;
          }
        } else {
          Logger.errorp(
            'Did not successfully unload plugin',
            p.getName().brightRed.underline,
          );
          ok = false;
        }
      } catch (err) {
        Logger.errorp(
          'Error loading plugin',
          p.getName().brightRed.underline,
          err,
        );
        ok = false;
      }
    }
    Logger.verbose('Finished reloading plugins');
    return ok;
  }

  /** Load the enabled plugins that aren't loaded; false when one fails. */
  async loadEnabled(): Promise<boolean> {
    let ok = true;
    for (const p of this.plugins)
      if (p.isEnabled() && !p.isLoaded() && !(await p.load())) ok = false;
    return ok;
  }

  // stop all plugins from running
  async unload() {
    Logger.verbose('Unloading plugins');
    let ok = true;
    // potentually use Promise.all
    for (const p of this.plugins) {
      try {
        // unload the plugin if it's loaded
        if (p.isLoaded()) {
          if (!(await p.unload())) {
            Logger.errorp(
              'Could not unload plugin',
              p.getName().brightRed.underline,
            );
            ok = false;
            continue;
          } else {
            Logger.verbose('Unloaded', p.getName().underline);
          }
        }
      } catch {
        Logger.errorp(
          'Error unloading plugin',
          p.getName().brightRed.underline,
        );
        ok = false;
      }
    }
    return ok;
  }

  /** Scans a plugin at the specified directory and create a Plugin object. */
  async scanPlugin(dir: string): Promise<Plugin | undefined> {
    Logger.verbose('Scanning plugin', dir.underline);

    // legacy NeDB plugin data must be imported before storage.init() writes
    // defaults, even when the webserver (the other import trigger) is disabled
    await importNedbIfNeeded(this.dataPath);

    if (!fs.existsSync(dir)) {
      Logger.errorp('Plugin directory does not exist', dir.brightRed.underline);
      return;
    }
    if (!fs.statSync(dir).isDirectory()) {
      Logger.errorp('Plugin must be a directory', dir.brightRed.underline);
      return;
    }

    // find a plugin format that can load in this plugin
    const PluginFormat = this.formats.find(f => f.canLoad(dir));

    // let users know if there's a missing plugin format
    if (!PluginFormat) {
      Logger.errorp('Missing plugin format for', dir);
      return;
    }
    try {
      // create the plugin format
      const plugin = PluginFormat && new PluginFormat(dir, this.omegga);
      if (!plugin.getDocumentation()) {
        Logger.errorp('Missing/invalid plugin documentation for', dir);
        return;
      }

      const support = platformSupport(plugin.pluginConfig?.os);
      if (support === 'unsupported') {
        Logger.warnp(
          'Skipping plugin',
          path.basename(dir).yellow.underline,
          `(its plugin.json "os" excludes ${PLATFORM})`,
        );
        return;
      }
      // most plugins predate Windows support, so silence only means unknown
      if (support === 'unknown' && soft.IS_WINDOWS)
        Logger.warnp(
          'Plugin',
          path.basename(dir).yellow.underline,
          'does not say whether it supports Windows (plugin.json "os")',
        );

      // create its storage
      const storage = new PluginStorage(this.pluginDb, plugin);
      await storage.init();

      // load the storage in
      plugin.setStorage(storage);

      // if there is a plugin format, create the plugin instance (but don't load yet)
      return plugin;
    } catch (e) {
      // if a plugin format fails to load, prevent omegga from dying
      Logger.errorp(
        'Error loading plugin',
        dir.brightRed.underline,
        PluginFormat,
        e,
      );
    }
  }

  static calculateLoadOrder(unsortedPlugins: Plugin[]) {
    if (!unsortedPlugins.length) {
      return [];
    }

    // create a graph of plugins based on dependencies, loadBefore, and loadAfter
    type DependencyGraphNode = {
      plugin: Plugin;
      /** the plugins that load before this one */
      behind: string[];
      /** how many of the plugins that load after this one have no place yet */
      inDegree: number;
      placed: boolean;
    };
    const depGraph = new Map<string, DependencyGraphNode>();
    for (const plugin of unsortedPlugins) {
      const other = depGraph.get(plugin.getName());
      if (other) {
        Logger.warnp(
          'Skipping plugin',
          path.basename(plugin.path).yellow.underline + ', which has the name',
          `"${plugin.getName()}" of`,
          path.basename(other.plugin.path).yellow.underline,
        );
        continue;
      }
      depGraph.set(plugin.getName(), {
        plugin,
        behind: [],
        inDegree: 0,
        placed: false,
      });
    }

    // an order that names a plugin that isn't installed changes nothing
    const addEdge = (first: string, second: string) => {
      const [before, after] = [depGraph.get(first), depGraph.get(second)];
      if (!before || !after) return;
      after.behind.push(first);
      before.inDegree++;
    };

    for (const plugin of unsortedPlugins) {
      const name = plugin.getName();
      // a skipped plugin orders nothing
      if (depGraph.get(name)?.plugin !== plugin) continue;
      // plugin.json is written by hand, so a field can be anything
      const { dependencies, loadAfter, loadBefore } = plugin.pluginConfig ?? {};

      for (const [depName, dep] of Object.entries(
        isPlainObject(dependencies) ? dependencies! : {},
      )) {
        addEdge(depName, name);
        const { optional = false, repo = '' } =
          typeof dep === 'string' ? { repo: dep } : (dep ?? {});
        if (!optional && !depGraph.has(depName))
          Logger.warnp(
            'Plugin',
            name.yellow.underline,
            'needs',
            depName.yellow.underline + ', which is not installed',
            ...(repo ? [`(${repo})`] : []),
          );
      }
      if (Array.isArray(loadAfter))
        for (const other of loadAfter) addEdge(other, name);
      if (Array.isArray(loadBefore))
        for (const other of loadBefore) addEdge(name, other);
    }

    // find all nodes with no incoming edges to start processing
    let zeros = [...depGraph.keys()].filter(
      name => depGraph.get(name)?.inDegree === 0,
    );

    // execute a topological sort, grouping nodes where the order doesn't matter, in the order that *does* matter
    const result: Plugin[][] = [];
    for (;;) {
      if (!zeros.length) {
        // the plugins left are in a cycle, or load before one that is
        const cycle = findCycle(depGraph);
        if (!cycle) break;
        cycle.sort((a, b) => a.localeCompare(b));
        Logger.warnp(
          'The load order of these plugins goes in a circle, so part of it is ignored:',
          cycle.join(', ').yellow,
        );
        // placing one of them breaks the cycle
        zeros = cycle.slice(-1);
      }

      // these nodes can be in any order
      const group = zeros.flatMap(name => depGraph.get(name) ?? []);
      result.unshift(group.map(node => node.plugin));
      for (const node of group) node.placed = true;

      zeros = [];
      for (const neighbor of group.flatMap(node => node.behind)) {
        const node = depGraph.get(neighbor);
        if (node && --node.inDegree === 0 && !node.placed) zeros.push(neighbor);
      }
    }

    return result
      .map(interchangeablePlugins =>
        interchangeablePlugins
          // alphabetical order for the sub groups where order doesn't matter so its deterministic
          .sort((a, b) => a.getName().localeCompare(b.getName())),
      )
      .flat()
      .sort((a, b) => {
        const A = a.pluginConfig?.loadPriority;
        const B = b.pluginConfig?.loadPriority;
        // sort the result by load priority so that
        // a defined loadPriority that is negative comes before undefined (lower is earlier)
        // and a defined loadPriority that is positive comes after undefined (higher is later)
        if (A == null && B == null) return 0;
        if (A == null) return B != null && B <= 0 ? 1 : -1;
        if (B == null) return A <= 0 ? -1 : 1;
        return A - B;
      });
  }

  /** Launch changes requested by the loaded plugins, in load order. */
  getLaunchOptions(): LaunchOptions {
    return collectLaunchOptions(
      this.plugins
        .filter(p => p.isLoaded())
        .map(p => ({
          name: p.getName(),
          dir: p.path,
          format: p.getFormat(),
          launch: p.getDocumentation()?.launch,
        })),
      this.dataPath,
    );
  }

  /** Scans plugin directory for plugins and builds their documentation. */
  async scan() {
    Logger.verbose('Scanning plugin directory');
    // plugin directory doesn't exist
    if (!fs.existsSync(this.path)) {
      Logger.verbose('Plugin directory is missing');
      return false;
    }

    // make sure there are no plugins running
    if (this.plugins.some(p => p.isLoaded())) {
      Logger.errorp('Cannot re-scan plugins while a plugin is loaded');
      return false;
    }

    // find all directories in the plugin path
    const unsortedPlugins = (
      await Promise.all(
        fs
          .readdirSync(this.path)
          .map(dir => path.join(this.path, dir)) // convert from local paths
          .map(async dir => this.scanPlugin(dir)),
      )
    )
      // remove plugins without formats
      .filter(p => p !== undefined);

    this.plugins = PluginLoader.calculateLoadOrder(unsortedPlugins);

    Logger.verbose('Finished scanning plugin directory');
    Logger.verbose(
      `Found ${this.plugins.length} plugins.Loading in this order: `,
      this.plugins.map(p => p.getName()),
    );

    this.buildDocumentation();

    return true;
  }

  // show helptext
  showHelp(player: string | Player, ...args: string[]) {
    // send the message to the player (only registered when a server exists)
    const send = (msg: string) => this.omegga?.whisper(player, msg);

    // available commands and documentation from the plugin system
    const commands = this.commands ?? {};
    const docs = this.documentation ?? {};

    const splitHelper = (objs: string[]) => {
      const lines = [];
      while (objs.length > 0) {
        const [item] = objs.splice(0, 1);
        if (!lines.length || lines[lines.length - 1].length + item.length > 150)
          lines.push(item);
        else lines[lines.length - 1] += ', ' + item;
      }
      return lines;
    };

    // no arguments
    if (!args.length) {
      send(
        '"Use <code>/plugins plugin</>, <code>/plugins !command</>, <code>/plugins /command</> for more information"',
      );
      const plugins = Object.keys(docs).map(
        d =>
          `<color=\\"${
            docs[d]._plugin.isLoaded() ? 'aaffaa' : 'aaaaaa'
          }\\">${d}</>`,
      );
      if (!plugins.length) {
        send('"<b>No Installed Plugins</>"');
      } else {
        const lines = splitHelper(plugins);
        send(`"<b>Installed Plugins</>: ${lines[0]}"`);
        for (let i = 1; i < lines.length; i++) send(`"${lines[i]}"`);
      }

      // plugin or command argument
    } else if (args.length > 0) {
      const target = args.join(' ').toLowerCase();

      // argument is a plugin; render description, author, and commands
      if (target in docs) {
        const doc = docs[target];
        const desc = doc.description || 'no description';
        const color = doc._plugin.isLoaded() ? 'aaffaa' : 'aaaaaa';
        send(
          `"<b>Plugin</> <code><color=\\"${color}\\">${doc.name}</></>: ${desc}"`,
        );

        if (doc.author)
          send(`"<b>Author</>: <color=\\"c4d7f5\\"><b>${doc.author}</></>"`);

        if (doc.commands && doc.commands.length > 0) {
          const lines = splitHelper(
            doc.commands.map(c => `<code>${c.name}</>`),
          );
          send(`"<b>Commands</>: ${lines[0]}"`);
          for (let i = 1; i < lines.length; i++) send(`"${lines[i]}"`);
        }

        // argument is a command
      } else if (target in commands) {
        const cmd = commands[target];
        const desc = cmd.description || 'no description';
        const example = cmd.example || 'no example';
        const color = cmd._plugin.isLoaded() ? 'aaffaa' : 'aaaaaa';
        send(
          `"<b>Command</> <code><color=\\"${color}\\">${cmd.name}</></>: ${desc}"`,
        );
        send(`"<b>Example</>: <code>${example}</>"`);
        if (cmd.args && cmd.args.length > 0) {
          send('"<b>Arguments</>:"');
          for (const arg of cmd.args) {
            const desc = arg.description || 'no description';
            send(
              `"- <code>${arg.name}</>${
                arg.required ? ' (required)' : ''
              }: ${desc}"`,
            );
          }
        } else {
          send('"<b>Arguments</>: None"');
        }

        // user takes the helptext literally
      } else if (
        args[0] === '!command' ||
        args[0] === '/command' ||
        args[0] === 'plugin'
      ) {
        send(
          '"Use <code>/plugins [name of plugin]</> or <code>/plugins [name of !command or /command]</> for more help for the respective plugin or command"',
        );

        // argument is not found
      } else {
        send('"Could not find that command or plugin"');
      }

      // too many arguments
    } else {
      send(
        '"Use <code>/plugins</> to list plugins and <code>/plugins plugin</> or <code>!help !command or /command</> for more information"',
      );
    }
  }

  // generate documentation from loaded plugins
  buildDocumentation() {
    this.documentation = {};
    this.commands = {};
    for (const plugin of this.plugins) {
      // make sure this plugin has docs
      const doc = JSON.parse(JSON.stringify(plugin.getDocumentation()));
      if (!isPlainObject(doc)) continue;
      const name = plugin.getName();
      if (!name) continue;

      // add the documentation into a dictionary
      this.documentation[name.toLowerCase()] = doc;
      doc._plugin = plugin;

      // add all the commands into a dictionary
      if (Array.isArray(doc.commands)) {
        for (const cmd of doc.commands) {
          if (typeof cmd?.name !== 'string') continue;
          this.commands[cmd.name.toLowerCase()] = cmd;
          cmd._plugin = plugin;
        }
      }
    }
  }
}
