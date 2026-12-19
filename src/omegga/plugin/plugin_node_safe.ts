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
  #outInterface: readline.Interface | undefined;
  #errInterface: readline.Interface | undefined;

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
    this.plugin.on('error', (resp, ...args) => {
      recordPluginError(name);
      Logger.error(name.brightRed.underline, '!>'.red, ...args);
      this.notify(resp);
    });
    this.plugin.on('log', (resp, ...args) => {
      Logger.log(name.underline, '>>'.green, ...args);
      this.notify(resp);
    });

    // let the worker write commands to brickadia
    this.plugin.on('exec', (_, cmd) => omegga.writeln(cmd));
    // watchLogChunk in the worker, with the remote console
    this.plugin.on('execCapture', async (resp, cmd) => {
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
    this.plugin.on(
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

    // storage interface
    this.plugin.on('store.get', async (resp, key) => {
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
      }
    });
    this.plugin.on('store.set', async (resp, key, value) => {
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
    this.plugin.on('store.delete', async (resp, key) => {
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
    this.plugin.on('store.wipe', async resp => {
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
    this.plugin.on('store.count', async resp => {
      try {
        this.notify(resp, await this.storage.count());
      } catch (e) {
        Logger.error(
          name.brightRed.underline,
          '!>'.red,
          'error in store.count',
          e,
        );
      }
    });
    this.plugin.on('store.keys', async resp => {
      try {
        this.notify(resp, await this.storage.keys());
      } catch (e) {
        Logger.error(
          name.brightRed.underline,
          '!>'.red,
          'error in store.keys',
          e,
        );
      }
    });

    // plugin fetching
    this.plugin.on('getPlugin', async (resp, name) => {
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

    this.plugin.on('emitPlugin', async (resp, target, ev, args) => {
      const plugin = this.omegga?.pluginLoader?.plugins.find(
        p => p.getName() === target,
      );

      if (plugin) {
        const r = await plugin.emitPlugin(ev, name, args);
        this.notify(resp, r);
      } else {
        Logger.error(name.brightRed.underline, '!>'.red, 'error in emitPlugin');
      }
    });

    // periodic metric snapshots from the worker. the payload crosses a process
    // boundary from plugin-controlled code, so the host re-validates and
    // re-caps it rather than trusting the worker to have done so
    this.plugin.on('metrics.snapshot', (resp, families) => {
      this.omegga?.metrics?.plugins.setSnapshot(this.getName(), families);
      this.notify(resp);
    });

    // command registration
    this.plugin.on('command.registers', async (_, blob) => {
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
    const [r]: unknown[] = await this.emit('emitPlugin', ev, from, args);
    return r;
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
    // can't load the plugin if it's already loaded
    if (typeof this.#worker !== 'undefined') return false;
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

    try {
      const config = await this.storage.getConfig();
      if (this.pluginConfig?.emitConfig) {
        await fs.promises.writeFile(
          path.join(this.path, this.pluginConfig.emitConfig),
          JSON.stringify(config),
        );
      }
      const worker = this.createWorker();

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
      // kill the worker
      await this.emit('kill');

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
        if (typeof worker === 'undefined') return false;

        try {
          // stop the plugin (cleanly)
          await this.emit('stop');

          // remove listeners
          this.omegga?.off('*', this.eventPassthrough);

          // let the unload function wait for the worker to properly cleanup
          const promise = new Promise(res => {
            worker.once('exit', res);
          });

          // kill the worker
          await this.emit('kill');

          // wait for the worker to exit
          await promise;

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

  // emit an action to the worker and return a promise with its response
  emit(action: string, ...args: unknown[]): Promise<unknown[]> {
    // no worker means no response; callers treat empty results as failure
    if (!this.#worker) return Promise.resolve([]);

    const messageId = 'message:' + this.messageCounter++;

    // promise waits for the message to resolve
    const promise = new Promise<unknown[]>(resolve =>
      this.plugin.once(messageId, (_, ...x) => resolve(x)),
    );

    // post the message
    try {
      this.#worker.postMessage({
        action,
        args: [messageId, ...args],
      });
    } catch (e) {
      return Promise.reject(e);
    }

    // return the promise
    return promise;
  }

  // notify a response to the worker
  notify(action: string, ...args: unknown[]) {
    if (!this.#worker) return;

    // post the message
    try {
      this.#worker.postMessage({
        action,
        args: [...args],
      });
    } catch {
      // do nothing here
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
    worker.on('message', ({ action, args }) =>
      this.plugin.emit(action, ...args),
    );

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
      this.omegga?.off('*', this.eventPassthrough);
      this.#outInterface?.removeAllListeners('line');
      this.#errInterface?.removeAllListeners('line');
      try {
        if (this.#worker) this.#worker.terminate();
      } catch (err) {
        Logger.error(
          '!>'.red,
          'Error terminating worker for',
          this.getName().brightRed.underline,
          err,
        );
      }
      this.#worker = undefined;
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
