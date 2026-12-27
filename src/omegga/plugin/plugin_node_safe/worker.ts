// The safe node plugin is run inside of a worker
// so if the plugin inevitably crashes, only the worker dies
// this also lets plugins get terminated easier by killing the worker
// rather than unloading and reloading code

import Logger from '@/logger';
import { NOOP_PLUGIN_METRICS, PluginMetricsFacade } from '@/metrics/plugin';
import { PLUGIN_LIMITS, Registry } from '@/metrics/registry';
import OmeggaPlugin, {
  ConsoleCompletions,
  ConsoleInstanceInfo,
  ConsoleResult,
  LogLineInfo,
  OmeggaLike,
  PluginConfig,
  PluginInterop,
  PluginMetrics,
  PluginStore,
} from '@/plugin';
import { type CapturedOutput } from '@brickadia/remoteTransport';
import Player from '@omegga/player';
import Omegga from '@omegga/server';
import OmeggaUtil from '@util';
import 'colors';
import { cloneDeepWith, isPlainObject } from 'lodash';
import EventEmitter from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { parentPort } from 'node:worker_threads';
import { NodeVM } from 'vm2';
import { buildTypedPlugin, PLUGIN_BUILD_DIR } from '../build';
import {
  injectOmeggaPrototypes,
  ProxyOmegga,
  type RemoteConsoleMethod,
} from './proxyOmegga';
Logger.VERBOSE = process.env.VERBOSE === 'true';

const MAIN_FILE = 'omegga.plugin.js';
const MAIN_FILE_TS = 'omegga.plugin.ts';
const TS_BUILD_FILE = 'plugin.js';
let vm: NodeVM | undefined,
  PluginClass:
    | {
        new (
          omegga: OmeggaLike,
          config: PluginConfig,
          store: PluginStore,
          metrics: PluginMetrics,
        ): OmeggaPlugin;
      }
    | undefined,
  pluginInstance: OmeggaPlugin | undefined;
let pluginName = 'unnamed plugin';
let messageCounter = 0;
// emitter that receives messages from the parent
const parent = new EventEmitter();

// this file only runs inside a worker thread, where parentPort is set
if (!parentPort) throw new Error('plugin worker must run in a worker thread');
const port = parentPort;

// stringify an unknown thrown value for logging
const errStr = (e: unknown): string => {
  try {
    return e instanceof Error ? (e.stack ?? String(e)) : String(e);
  } catch {
    return 'an error that has no text';
  }
};

// the vm hands out proxies, which can't be posted, so a copy goes out. lodash
// copies a proxy of a Map or a Set as an empty one, so containers are copied
// here, each one once however often the value holds it
const copy = <T>(value: T): T => {
  const seen = new Map<unknown, unknown>();
  const deep = (v: unknown): unknown => {
    if (typeof v !== 'object' || v === null) return v;
    const known = seen.get(v);
    if (known) return known;
    // what most data is made of comes first: every look at a proxy is slow
    if (Array.isArray(v)) {
      const list: unknown[] = [];
      seen.set(v, list);
      for (let i = 0; i < v.length; i++) list.push(deep(v[i]));
      return list;
    }
    if (isPlainObject(v)) {
      const object: Record<string, unknown> = {};
      seen.set(v, object);
      const from = v as Record<string, unknown>;
      for (const k of Object.keys(from)) object[k] = deep(from[k]);
      return object;
    }
    if (v instanceof Map) {
      const map = new Map();
      seen.set(v, map);
      for (const [k, item] of v) map.set(deep(k), deep(item));
      return map;
    }
    if (v instanceof Set) {
      const set = new Set();
      seen.set(v, set);
      for (const item of v) set.add(deep(item));
      return set;
    }
    // in a list, as lodash turns what it can't copy into {} on its own but
    // leaves it alone inside something, and posting it then fails
    const list = [v];
    const [out] = cloneDeepWith(list, part =>
      part === list || part === v ? undefined : deep(part),
    ) as unknown[];
    seen.set(v, out);
    return out;
  };
  return deep(value) as T;
};

// handle message passing
port.on('message', ({ action, args }) => parent.emit(action, ...args));

// emit a message to the parent port - async wait for a reponse
const emit = (action: string, ...args: unknown[]) => {
  const messageId = 'message:' + messageCounter++;

  // promise waits for the message to resolve; the host sends an error's
  // message second
  return new Promise((resolve, reject) => {
    parent.once(messageId, (value?: unknown, error?: string) =>
      error === undefined ? resolve(value) : reject(new Error(error)),
    );

    try {
      // post the message
      port.postMessage({ action, args: [messageId, ...args] });
    } catch (err) {
      reject(err);
    }
  });
};

// tell the host something that has no answer
const tell = (action: string, ...args: unknown[]) =>
  port.postMessage({ action, args: ['', ...args] });

// answer a request from the host with a value from the plugin; throws when the
// value has something in it (a function, say) that can't be posted
const answer = (resp: string, value: unknown) =>
  tell(resp, copy(value) ?? null);

// tell omegga to exec a command
const exec = (cmd: string) => emit('exec', cmd);
// run a command in omegga and get back what it logged
const execCapture = async (cmd: string) => {
  const output = (await emit('execCapture', cmd)) as CapturedOutput | null;
  if (!output) throw new Error('execCapture needs the remote console');
  return output;
};

// create the proxy omegga
injectOmeggaPrototypes(ProxyOmegga, Omegga);
const omegga = new ProxyOmegga(exec, execCapture);

// add plugin fetcher
omegga.getPlugin = async name => {
  const plugin = (await emit('getPlugin', name)) as PluginInterop & {
    emitPlugin(event: string, ...args: unknown[]): Promise<unknown>;
  };
  if (plugin) {
    plugin.emitPlugin = async (ev: string, ...args: unknown[]) => {
      return await emit('emitPlugin', name, ev, copy(args));
    };
    return plugin;
  } else {
    return null;
  }
};

// the remote console connection lives in the main thread, which answers with
// the value or the error's message
const remoteConsole = async (
  method: RemoteConsoleMethod,
  ...args: unknown[]
) => {
  const reply = (await emit('remoteConsole', method, ...copy(args))) as {
    value?: unknown;
    error?: string;
  } | null;
  if (!reply || reply.error !== undefined)
    throw new Error(reply?.error ?? `${method} failed`);
  return reply.value;
};
omegga.execCommand = command =>
  remoteConsole('execCommand', command) as Promise<ConsoleResult>;
omegga.evalLuau = script =>
  remoteConsole('evalLuau', script) as Promise<ConsoleResult>;
omegga.getInstanceInfo = () =>
  remoteConsole('getInstanceInfo') as Promise<ConsoleInstanceInfo>;
omegga.getConsoleCompletions = (text, offset) =>
  remoteConsole(
    'getConsoleCompletions',
    text,
    offset,
  ) as Promise<ConsoleCompletions>;

/*
  Plugin metrics live in this worker, not in the host: writes are local and
  cheap, and the host only ever receives a periodic snapshot. That keeps the
  scrape path free of any dependency on this worker being responsive - a stuck
  plugin's metrics go stale rather than stalling prometheus.
*/
const metricsRegistry = new Registry(PLUGIN_LIMITS);
let metrics: PluginMetrics = NOOP_PLUGIN_METRICS;
let metricsFlush: ReturnType<typeof setInterval> | undefined;
let lastSnapshot = '';

const flushMetrics = () => {
  try {
    const snapshot = metricsRegistry.snapshot();
    // gauges with collect callbacks change on their own, so compare the
    // rendered snapshot rather than tracking writes
    const serialized = JSON.stringify(snapshot);
    if (serialized === lastSnapshot) return;
    lastSnapshot = serialized;
    emit('metrics.snapshot', snapshot).catch(() => {});
  } catch (err) {
    Logger.errorp(
      pluginName.brightRed,
      'error collecting metrics',
      errStr(err),
    );
  }
};

// interface with plugin store
const store: PluginStore = {
  get: <T>(key: string) => emit('store.get', key) as Promise<T>,
  set: <T>(key: string, value: T) =>
    emit('store.set', key, JSON.stringify(value)) as Promise<void>,
  delete: (key: string) => emit('store.delete', key) as Promise<void>,
  wipe: () => emit('store.wipe') as Promise<void>,
  count: () => emit('store.count') as Promise<number>,
  keys: () => emit('store.keys') as Promise<string[]>,
};

// generic brickadia events are forwarded to the proxy omegga
parent.on('brickadiaEvent', (type, ...args) => {
  if (!vm) return;
  if (type === 'error') {
    Logger.errorp(pluginName.brightRed, 'Received error', ...args);
    return;
  }
  try {
    if (type === 'line')
      omegga.handleLine(args[0] as string, args[1] as LogLineInfo | undefined);
    else omegga.emit(type, ...args);
  } catch (e) {
    Logger.errorp(
      pluginName.brightRed,
      `Error in safe plugin worker's brickadiaEvent (${type}):`,
      errStr(e),
    );
  }
});

// create the node vm
async function createVm(
  pluginPath: string,
  { builtin = ['*'], external = true, isTypeScript = false } = {},
): Promise<[boolean, string] | undefined> {
  let pluginCode: string | undefined;

  if (isTypeScript) {
    const output = await buildTypedPlugin(
      pluginName,
      pluginPath,
      MAIN_FILE_TS,
      TS_BUILD_FILE,
      { allowErrors: true },
    );
    if (output === undefined)
      return [false, 'failed compiling building typescript'];
    try {
      pluginCode = fs.readFileSync(output).toString();
    } catch (err) {
      Logger.errorp(pluginName.brightRed, err);
      return [false, 'failed compiling building typescript'];
    }
  }
  if (vm !== undefined) return [false, 'vm is already created'];
  const sandbox: Record<string, unknown> = {};
  for (const name of [
    'fetch',
    'Headers',
    'Request',
    'Response',
    'FormData',
    'Blob',
    'File',
    'AbortController',
    'AbortSignal',
    'URL',
    'URLSearchParams',
    'TextEncoder',
    'TextDecoder',
    'crypto',
    'structuredClone',
    'queueMicrotask',
    'btoa',
    'atob',
  ]) {
    const value = (globalThis as Record<string, unknown>)[name];
    if (value !== undefined) sandbox[name] = value;
  }

  // create the vm
  vm = new NodeVM({
    console: 'redirect',
    sandbox,
    require: {
      external,
      builtin,
      root: pluginPath,
    },
  });

  // plugin log generator function
  const ezLog =
    (
      logFn: 'log' | 'error' | 'info' | 'debug' | 'warn' | 'trace',
      name: string,
      symbol: string,
    ) =>
    (...args: unknown[]) =>
      console[logFn](name.underline, symbol, ...args);

  // special formatting for stdout
  vm.on('console.log', ezLog('log', pluginName, '>>'.green));
  vm.on('console.error', ezLog('error', pluginName.brightRed, '!>'.red));
  vm.on('console.info', ezLog('info', pluginName, '#>'.blue));
  vm.on('console.debug', ezLog('debug', pluginName, '?>'.blue));
  vm.on('console.warn', ezLog('warn', pluginName.brightYellow, ':>'.yellow));
  vm.on('console.trace', ezLog('trace', pluginName, 'T>'.grey));

  global.OMEGGA_UTIL = OmeggaUtil;
  // pass in util functions
  vm.freeze(global.OMEGGA_UTIL, 'OMEGGA_UTIL');
  vm.freeze(omegga, 'Omegga');
  vm.freeze(Player, 'Player');

  const file = path.join(
    pluginPath,
    isTypeScript ? path.join(PLUGIN_BUILD_DIR, TS_BUILD_FILE) : MAIN_FILE,
  );
  if (!isTypeScript) {
    try {
      pluginCode = fs.readFileSync(file).toString();
    } catch (e) {
      tell('error', 'failed to read plugin source: ' + errStr(e));
      throw 'failed to read plugin source: ' + errStr(e);
    }
  }

  if (pluginCode === undefined) {
    tell('error', 'plugin source was not loaded');
    throw 'plugin source was not loaded';
  }

  // proxy the plugin out of the vm
  // potential for performance improvement by using VM.script to precompile plugins
  try {
    const pluginOutput = vm.run(pluginCode, file);
    PluginClass = pluginOutput?.default ?? pluginOutput;
  } catch (e) {
    tell('error', 'plugin failed to init');
    Logger.errorp(pluginName.brightRed, e);
    throw 'plugin failed to init: ' + errStr(e);
  }

  if (
    !PluginClass ||
    typeof PluginClass !== 'function' ||
    typeof PluginClass.prototype !== 'object'
  ) {
    PluginClass = undefined;
    tell('error', 'plugin does not export a class');
    throw 'plugin does not export a class';
  }

  if (typeof PluginClass.prototype.init !== 'function') {
    PluginClass = undefined;
    tell('error', 'plugin is missing init() function');
    throw 'plugin is missing init() function';
  }

  if (typeof PluginClass.prototype.stop !== 'function') {
    PluginClass = undefined;
    tell('error', 'plugin is missing stop() function');
    throw 'plugin is missing stop() function';
  }
}

// kill this plugin
parent.on('kill', resp => {
  tell(resp);
  process.exit(0);
});

// set plugin name
parent.on('name', (resp, name) => {
  pluginName = name;
  // temp save prefix changes to avoid collision
  omegga._tempSavePrefix = 'omegga_' + name + '_temp';
  tell(resp);
});

// enable metrics. The host sends this only when the endpoint is on, so
// plugins on a server without metrics keep the no-op facade and cost nothing
parent.on('metrics.enable', (resp, flushInterval: number) => {
  metrics = new PluginMetricsFacade(metricsRegistry, pluginName, message =>
    Logger.warnp(pluginName.brightYellow, message),
  );
  clearInterval(metricsFlush);
  metricsFlush = setInterval(flushMetrics, flushInterval);
  // the worker must never be held open by a metrics timer
  metricsFlush.unref();
  tell(resp);
});

// get memory usage for this plugin
parent.on('mem', resp => tell(resp, 'mem', process.memoryUsage()));

// create the vm
parent.on('load', async (resp, pluginPath, options) => {
  try {
    await createVm(pluginPath, options);

    tell(resp, true);
  } catch (err) {
    Logger.errorp(pluginName.brightRed, 'error creating vm', errStr(err));
    tell(resp, false);
  }
});

// start the plugin with a faux omegga
// resp is an action sent back to the parent process
// to coordinate async funcs
parent.on('start', async (resp, config) => {
  try {
    if (!PluginClass) throw new Error('plugin is not loaded');
    pluginInstance = new PluginClass(omegga, config, store, metrics);
    const result = await pluginInstance.init();
    // if a plugin init returns a list of strings, treat them as the list of commands
    if (typeof result === 'object' && result) {
      // if registeredCommands is in the results, register the provided strings as commands
      const cmds = result.registeredCommands;
      if (
        cmds &&
        cmds instanceof Array &&
        cmds.every(i => typeof i === 'string')
      ) {
        tell('command.registers', JSON.stringify(cmds));
      }
    }
    tell(resp, true);
  } catch (err) {
    tell(
      'error',
      'error starting plugin',
      err instanceof Error ? (err.stack ?? String(err)) : JSON.stringify(err),
    );
    tell(resp, false);
    Logger.errorp(pluginName.brightRed, 'Error starting plugin', err);
  }
});

// stop the plugin
parent.on('stop', async resp => {
  try {
    if (pluginInstance) {
      await pluginInstance.stop.bind(pluginInstance)();
    }
    pluginInstance = undefined;
    clearInterval(metricsFlush);
    metricsFlush = undefined;
    metricsRegistry.clear();
    lastSnapshot = '';
    tell(resp, true);
  } catch (err) {
    tell('error', 'error stopping plugin', errStr(err));
    tell(resp, false);
  }
});

// HTTP requests to the plugin's routes; null tells the host there's no answer
parent.on('http', async (resp, request) => {
  if (typeof pluginInstance?.http !== 'function') return tell(resp, null);
  try {
    answer(resp, await pluginInstance.http(request));
  } catch (err) {
    tell('error', 'error in http handler', errStr(err));
    tell(resp, { status: 500, body: 'plugin error' });
  }
});

// handle emitPlugins
parent.on('emitPlugin', async (resp, ev, from, args) => {
  if (typeof pluginInstance?.pluginEvent !== 'function')
    return tell(resp, null);
  try {
    answer(resp, await pluginInstance.pluginEvent(ev, from, ...args));
  } catch (err) {
    tell('error', `error in pluginEvent of ${ev} from ${from}`, errStr(err));
    tell(resp, null);
  }
});
