import Logger from '@/logger';
import { recordPluginError } from '@/metrics/errors';
import type { PluginHttpRequest } from '@/plugin';
import { METRICS_DEFAULTS } from '@/softconfig';
import Omegga from '@omegga/server';
import EventEmitter from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { asHttpResponse } from './http';
import { Worker } from 'node:worker_threads';
import readline from 'readline';
import { Plugin } from './interface';
import {
  bootstrap,
  REMOTE_CONSOLE_METHODS,
  type RemoteConsoleMethod,
} from './plugin_node_safe/proxyOmegga';

// Main plugin file (like index.js)
// this isn't named 'index.js' or 'plugin.js' because those may be filenames
// used with other loaders (rpc loader) and are too generic
// omegga.main.js is rather unique and helps avoid collision
const MAIN_FILE = 'omegga.plugin.js';
const MAIN_FILE_TS = 'omegga.plugin.ts';

// Documentation file (contains name, description, author, command helptext)
const DOC_FILE = 'doc.json';
const ACCESS_FILE = 'access.json';
const PLUGIN_FILE = 'plugin.json';

export default class NodeVmPlugin extends Plugin {
  // undefined until load() creates the worker and after the worker exits
  #worker: Worker | undefined;
  #loading = false;
  #outInterface: readline.Interface | undefined;
  #errInterface: readline.Interface | undefined;
  /** the requests the worker has not answered, each with its reject */
  #pending = new Map<string, (err: Error) => void>();

  // every node vm plugin requires a main file, a doc file, and an access file
  // may evolve this so it checks the contents of the doc file later
  static canLoad(pluginPath: string) {
    return (
      (fs.existsSync(path.join(pluginPath, MAIN_FILE)) ||
        fs.existsSync(path.join(pluginPath, MAIN_FILE_TS))) &&
      fs.existsSync(path.join(pluginPath, DOC_FILE)) &&
      fs.existsSync(path.join(pluginPath, ACCESS_FILE))
    );
  }

  // safe node plugins are limited
  static getFormat() {
    return 'node_safe';
  }

  plugin: EventEmitter;
  messageCounter: number;
  access: string[];
  isTypeScript: boolean;

  constructor(pluginPath: string, omegga: Omegga) {
    super(pluginPath, omegga);

    // event emitter and message counter for keeping track of worker events
    this.plugin = new EventEmitter();
    this.messageCounter = 0;

    // TODO: validate documentation
    this.documentation = Plugin.readJSON(path.join(pluginPath, DOC_FILE));
    this.isTypeScript = fs.existsSync(path.join(pluginPath, MAIN_FILE_TS));
    this.pluginConfig = Plugin.readJSON(path.join(pluginPath, PLUGIN_FILE));

    // access list is a list of builtin requires
    // can be ['*'] for everything
    this.access = Plugin.readJSON(path.join(pluginPath, ACCESS_FILE)) || [];

    // list of registered commands
    this.commands = [];

    // verify access is an array of strings
    if (
      !(this.access instanceof Array) ||
      !this.access.every(s => typeof s === 'string')
    ) {
      throw new Error('access list not a string array');
    }

    // plugin name
    const name = this.getName();

    // when the worker emits an error or a log, pass it up to omegga
    this.#handle('error', (resp, ...args) => {
      recordPluginError(name);
      Logger.error(name.brightRed.underline, '!>'.red, ...args);
      this.notify(resp);
    });
    this.#handle('log', (resp, ...args) => {
      Logger.log(name.underline, '>>'.green, ...args);
      this.notify(resp);
    });

    // let the worker write commands to brickadia
    this.#handle('exec', (resp, cmd) => {
      if (typeof cmd !== 'string')
        throw new TypeError(`writeln needs a string, not ${typeof cmd}`);
      omegga.writeln(cmd);
      this.notify(resp);
    });
    // watchLogChunk in the worker, with the remote console
    this.#handle('execCapture', async (resp, cmd) => {
      try {
        this.notify(
          resp,
          omegga.consoleMode === 'remote'
            ? await omegga.execCapture(cmd)
            : null,
        );
      } catch (e) {
        Logger.verbose(name, 'execCapture of', cmd, 'failed:', e);
        this.notify(resp, null);
      }
    });

    // the worker's execCommand, evalLuau, getInstanceInfo and
    // getConsoleCompletions; an error goes back as its message
    this.#handle(
      'remoteConsole',
      async (resp, method: RemoteConsoleMethod, ...args: unknown[]) => {
        if (!REMOTE_CONSOLE_METHODS.includes(method)) {
          this.notify(resp, { error: `unknown request ${String(method)}` });
          return;
        }
        const fn = omegga[method] as (...args: unknown[]) => Promise<unknown>;
        try {
          this.notify(resp, { value: await fn.apply(omegga, args) });
        } catch (e) {
          this.notify(resp, {
            error: e instanceof Error ? e.message : String(e),
          });
        }
      },
    );

    // storage interface. A failed read rejects in the plugin, which would
    // otherwise take it for an empty store
    this.#handle('store.get', async (resp, key) => {
      try {
        this.notify(resp, await this.storage.get(key));
      } catch (e) {
        Logger.error(
          name.brightRed.underline,
          '!>'.red,
          'error in store.get of',
          key,
          e,
        );
        this.notify(resp, undefined, `store.get failed: ${e}`);
      }
    });
    this.#handle('store.set', async (resp, key, value) => {
      try {
        await this.storage.set(key, JSON.parse(value));
      } catch (e) {
        Logger.error(
          name.brightRed.underline,
          '!>'.red,
          'error in store.set of',
          key,
          value,
          e,
        );
      }
      this.notify(resp);
    });
    this.#handle('store.delete', async (resp, key) => {
      try {
        await this.storage.delete(key);
      } catch (e) {
        Logger.error(
          name.brightRed.underline,
          '!>'.red,
          'error in store.delete of',
          key,
          e,
        );
      }
      this.notify(resp);
    });
    this.#handle('store.wipe', async resp => {
      try {
        await this.storage.wipe();
      } catch (e) {
        Logger.error(
          name.brightRed.underline,
          '!>'.red,
          'error in store.wipe',
          e,
        );
      }
      this.notify(resp);
    });
    this.#handle('store.count', async resp => {
      try {
        this.notify(resp, await this.storage.count());
      } catch (e) {
        Logger.error(
          name.brightRed.underline,
          '!>'.red,
          'error in store.count',
          e,
        );
        this.notify(resp, undefined, `store.count failed: ${e}`);
      }
    });
    this.#handle('store.keys', async resp => {
      try {
        this.notify(resp, await this.storage.keys());
      } catch (e) {
        Logger.error(
          name.brightRed.underline,
          '!>'.red,
          'error in store.keys',
          e,
        );
        this.notify(resp, undefined, `store.keys failed: ${e}`);
      }
    });

    // plugin fetching
    this.#handle('getPlugin', async (resp, name) => {
      const plugin = this.omegga?.pluginLoader?.plugins.find(
        p => p.getName() === name,
      );

      if (plugin) {
        this.notify(resp, {
          name,
          documentation: plugin.getDocumentation(),
          loaded: plugin.isLoaded(),
        });
      } else {
        this.notify(resp);
      }
    });

    this.#handle('emitPlugin', async (resp, target, ev, args) => {
      const plugin = this.omegga?.pluginLoader?.plugins.find(
        p => p.getName() === target,
      );

      // the worker waits for an answer, so a failure is one too
      let answer: unknown = null;
      if (plugin) {
        try {
          answer = await plugin.emitPlugin(ev, name, args);
        } catch (e) {
          Logger.error(
            name.brightRed.underline,
            '!>'.red,
            `error in emitPlugin of ${ev} to ${target}`,
            e,
          );
        }
      } else {
        Logger.error(
          name.brightRed.underline,
          '!>'.red,
          `emitPlugin of ${ev} to ${target}, which is not installed`,
        );
      }
      if (!this.notify(resp, answer) && this.isLoaded()) {
        Logger.error(
          name.brightRed.underline,
          '!>'.red,
          `the answer of ${target} to ${ev} could not be sent`,
        );
        this.notify(resp, null);
      }
    });

    // periodic metric snapshots from the worker. the payload crosses a process
    // boundary from plugin-controlled code, so the host re-validates and
    // re-caps it rather than trusting the worker to have done so
    this.#handle('metrics.snapshot', (resp, families) => {
      this.omegga?.metrics?.plugins.setSnapshot(this.getName(), families);
      this.notify(resp);
    });

    // command registration
    this.#handle('command.registers', async (_, blob) => {
      if (typeof blob !== 'string') return;
      const registers = JSON.parse(blob);
      // ensure registers is an array of strings
      if (
        !(registers instanceof Array) ||
        registers.some(i => typeof i !== 'string')
      )
        return;

      this.commands = registers;
    });

    // listen on every message, post them to to the worker
    this.eventPassthrough = this.eventPassthrough.bind(this);
  }

  // listen for messages of one kind from the worker. They hold whatever plugin
  // code sent, so a handler that fails is logged rather than ending omegga
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- each handler names its own arguments, as with EventEmitter
  #handle(action: string, handler: (...args: any[]) => unknown) {
    this.plugin.on(action, async (...args) => {
      try {
        await handler(...args);
      } catch (e) {
        Logger.error(
          this.getName().brightRed.underline,
          '!>'.red,
          `error in ${action}`,
          e,
        );
        this.notify(args[0]);
      }
    });
  }

  // the worker answers with whatever the plugin returned; it crossed a process
  // boundary from plugin code, so it is checked before the web server uses it
  async http(request: PluginHttpRequest) {
    const [r]: unknown[] = await this.emit('http', request);
    return asHttpResponse(r);
  }

  // the worker hands brickadiaEvents of any name to the plugin's omegga
  async emitConsoleCommand(name: string, args: string[]) {
    this.eventPassthrough('consolecmd:' + name, ...args);
  }

  // emit a custom plugin event
  async emitPlugin(ev: string, from: string, args: unknown[]) {
    try {
      const [r]: unknown[] = await this.emit('emitPlugin', ev, from, args);
      return r;
    } catch (e) {
      // a plugin that ended before it answered has no answer; the sender is
      // not at fault, and may not expect an error
      if (!this.isLoaded()) return undefined;
      throw e;
    }
  }

  // documentation is based on doc.json file
  getDocumentation() {
    return this.documentation;
  }

  // loaded state is based on if a worker exists
  isLoaded() {
    return !!this.#worker;
  }

  // determing if a command is registered
  isCommand(cmd: string) {
    return this.commands.includes(cmd);
  }

  // require the plugin into the system, run the init func
  async load() {
    // can't load the plugin if it's already loaded, or about to be
    if (this.#loading || typeof this.#worker !== 'undefined') return false;
    // plugins constructed without a server (CLI) cannot be loaded
    if (!this.omegga) return false;
    const omegga = this.omegga;

    // vm restriction settings, default is access to everything
    const vmOptions = {
      builtin: this.access, // TODO: reference access file
      external: true, // TODO: reference access file
      isTypeScript: this.isTypeScript,
    };
    this.commands = [];

    let worker: Worker | undefined;
    this.#loading = true;
    try {
      const config = await this.storage.getConfig();
      if (this.pluginConfig?.emitConfig) {
        await fs.promises.writeFile(
          path.join(this.path, this.pluginConfig.emitConfig),
          JSON.stringify(config),
        );
      }
      worker = this.createWorker();
      // the worker counts from here on. A plugin that never finishes starting
      // is terminated, and can be loaded again before this gets to know
      this.#loading = false;

      // tell the worker its name :)
      await this.emit('name', this.getName());

      // hand the worker a metrics registry, but only when the endpoint is on -
      // otherwise it keeps a no-op facade and never flushes anything
      const metricsHost = omegga.metrics;
      if (metricsHost && metricsHost.config.plugins !== false) {
        await this.emit('metrics.enable', METRICS_DEFAULTS.pluginFlushInterval);
      }

      // create the vm, export the plugin's class
      Logger.verbose('Loading safe plugin');
      if (!(await this.emit('load', this.path, vmOptions))[0]) throw '';

      // get some initial information to create an omegga proxy
      const initialData = bootstrap(omegga);
      // send all of the mock events to the proxy omegga
      Logger.verbose('Sending initial data to safe plugin');
      for (const ev in initialData) {
        try {
          worker.postMessage({
            action: 'brickadiaEvent',
            args: [ev, ...initialData[ev]],
          });
        } catch {
          /* just writing 'safe' code :) */
        }
      }

      // pass events through
      omegga.on('*', this.eventPassthrough);
      Logger.verbose('Starting safe plugin');
      // actually start the plugin
      if (!(await this.emit('start', config))[0]) throw 'plugin failed start';

      this.emitStatus();
      return true;
    } catch (e) {
      if (!worker) this.#loading = false;
      else if (this.#worker === worker) await this.#killWorker();

      recordPluginError(this.getName());
      Logger.error(
        '!>'.red,
        'error loading node vm plugin',
        this.getName().brightRed.underline,
        e,
      );
      this.emitStatus();
      return false;
    }
  }

  // disrequire the plugin into the system, run the stop func
  unload() {
    let frozen = true,
      timed = false;

    return Promise.race([
      (async () => {
        // can't unload the plugin if it hasn't been loaded
        const worker = this.#worker;
        if (typeof worker === 'undefined') {
          frozen = false;
          return false;
        }

        try {
          // let the unload function wait for the worker to properly cleanup
          const exited = new Promise(res => {
            worker.once('exit', res);
          });

          // stop the plugin (cleanly)
          try {
            await this.emit('stop');
          } catch (e) {
            // a worker that exited while stopping is as stopped as can be
            if (this.#worker) throw e;
          }

          // remove listeners
          this.omegga?.off('*', this.eventPassthrough);

          await this.#killWorker();

          // wait for the worker to exit
          await exited;

          frozen = false;
          if (timed) return false;
          this.dropMetrics();
          this.emitStatus();
          this.commands = [];
          return true;
        } catch (e) {
          frozen = false;
          if (timed) return false;

          Logger.error(
            '!>'.red,
            'error unloading node plugin',
            this.getName().brightRed.underline,
            e,
          );
          this.emitStatus();
          return false;
        }
      })(),
      new Promise<boolean>(resolve => {
        // check if the worker is frozen (while true)
        setTimeout(() => {
          if (!frozen) return;
          this.plugin.emit(
            'error',
            0,
            'I appear to be in an unresponsive state - terminating worker',
          );

          // remove listeners
          this.omegga?.off('*', this.eventPassthrough);

          // tell the worker to exit
          if (this.#worker) this.#worker.emit('exit');

          // terminate the worker if it still exists
          try {
            if (this.#worker) this.#worker.terminate();
          } catch (err) {
            console.error('error terminating worker:', err);
          }

          timed = true;
          resolve(true);
          this.emitStatus();
        }, 5000);
      }),
    ]);
  }

  // ask the worker to exit; one that already has needs nothing more
  async #killWorker() {
    try {
      await this.emit('kill');
    } catch (e) {
      Logger.verbose(this.getName(), 'worker ended before it was told to', e);
    }
  }

  // emit an action to the worker and return a promise with its response, which
  // rejects when the worker exits without one
  emit(action: string, ...args: unknown[]): Promise<unknown[]> {
    // no worker means no response; callers treat empty results as failure
    const worker = this.#worker;
    if (!worker) return Promise.resolve([]);

    const messageId = 'message:' + this.messageCounter++;

    return new Promise<unknown[]>((resolve, reject) => {
      const onAnswer = (_: unknown, ...x: unknown[]) => {
        this.#pending.delete(messageId);
        resolve(x);
      };
      const fail = (err: unknown) => {
        this.#pending.delete(messageId);
        this.plugin.off(messageId, onAnswer);
        reject(err);
      };
      this.plugin.once(messageId, onAnswer);
      this.#pending.set(messageId, fail);

      // post the message
      try {
        worker.postMessage({ action, args: [messageId, ...args] });
      } catch (e) {
        fail(e);
      }
    });
  }

  // notify a response to the worker; false when it could not be sent
  notify(action: string, ...args: unknown[]): boolean {
    if (!this.#worker) return false;

    // post the message
    try {
      this.#worker.postMessage({
        action,
        args: [...args],
      });
      return true;
    } catch {
      return false;
    }
  }

  // create the worker for this plugin, attach emitter
  createWorker(): Worker {
    const worker = new Worker(
      // vite transpiles worker.ts to dist/worker.js
      path.join(__dirname, '../../worker.js'),
      {
        // without both, node also pipes worker output to the parent and every
        // line the readlines below feed to Logger prints twice
        stdout: true,
        stderr: true,
        env: {
          VERBOSE: Logger.VERBOSE + '',
        },
      },
    );
    this.#worker = worker;

    // pipe plugin output into omegga
    this.#outInterface = readline.createInterface({
      input: worker.stdout,
      terminal: false,
    });
    this.#errInterface = readline.createInterface({
      input: worker.stderr,
      terminal: false,
    });
    this.#outInterface.on('line', Logger.log);
    this.#errInterface.on('line', Logger.error);

    // attach message emitter
    worker.on('message', message => {
      // a terminated worker can still have messages on the way when the plugin
      // is loaded again
      if (this.#worker !== worker) return;
      // a plugin with access to worker_threads can post anything
      if (typeof message?.action !== 'string' || !Array.isArray(message.args))
        return;
      this.plugin.emit(message.action, ...message.args);
    });

    // broadcast an error if there is one
    worker.on('error', err => {
      Logger.error(
        '!>'.red,
        'error in plugin',
        this.getName().brightRed.underline,
        err,
      );
    });

    // when the worker exits - set its variable to undefined this knows it's stopped
    worker.on('exit', () => {
      // a frozen worker was already dealt with when it was terminated, and by
      // now the plugin can have a new one
      if (this.#worker !== worker) return;
      this.omegga?.off('*', this.eventPassthrough);
      this.#outInterface?.removeAllListeners('line');
      this.#errInterface?.removeAllListeners('line');
      try {
        worker.terminate();
      } catch (err) {
        Logger.error(
          '!>'.red,
          'Error terminating worker for',
          this.getName().brightRed.underline,
          err,
        );
      }
      this.#worker = undefined;
      // whoever still waits for an answer would wait forever
      for (const reject of [...this.#pending.values()])
        reject(new Error('the plugin exited before it answered'));
      // this fires on a crash as well as a clean unload. without it a crashed
      // plugin's last metric snapshot would keep being scraped as if live
      this.dropMetrics();
      this.emitStatus();
    });

    return worker;
  }

  eventPassthrough(...args: unknown[]) {
    // worker does not exist
    if (!this.#worker) return;

    try {
      // post the message
      this.#worker.postMessage({
        action: 'brickadiaEvent',
        args,
      });
    } catch (e) {
      // make sure post message doesn't crash the entire app
      Logger.error('!>'.red, 'error sending to plugin', ...args, e);
    }
  }
}
