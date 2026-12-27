import 'colors';
import Logger from '@/logger';
import { type PluginStorage } from '@omegga/plugin';
import type Omegga from '@omegga/server';
import EventEmitter from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import NodeVmPlugin from './plugin_node_safe';

type Message = { action: string; args: unknown[] };

/** the worker's side of the conversation: undefined leaves a request open */
type Script = (action: string, worker: FakeWorker) => unknown;

// stands in for the worker thread, whose code only exists once omegga is built
class FakeWorker extends EventEmitter {
  static script: Script;
  static last: FakeWorker;

  stdout = new PassThrough();
  stderr = new PassThrough();
  received: Message[] = [];

  constructor() {
    super();
    FakeWorker.last = this;
  }

  postMessage(message: Message) {
    // refuses what a real worker's port would
    const { action, args } = structuredClone(message);
    this.received.push({ action, args });
    setImmediate(() => {
      if (action === 'kill') {
        this.send(args[0] as string, '');
        this.emit('exit', 0);
        return;
      }
      const answer = FakeWorker.script(action, this);
      if (answer !== undefined) this.send(args[0] as string, '', answer);
    });
  }

  send(action: string, ...args: unknown[]) {
    this.emit('message', { action, args });
  }

  /** ask the host something, and wait for its answer's arguments */
  async request(action: string, ...args: unknown[]) {
    const id = `message:${action}`;
    this.send(action, id, ...args);
    return await vi.waitFor(() => {
      const answer = this.received.find(m => m.action === id);
      if (!answer) throw new Error(`no answer to ${action}`);
      return answer.args;
    });
  }

  terminate() {}
}

vi.mock('node:worker_threads', () => ({
  // the mock is made before the class above exists
  Worker: function () {
    return new FakeWorker();
  },
}));

/** answers everything the host asks while a plugin loads and unloads */
const WORKING: Script = action =>
  ['name', 'load', 'start', 'stop'].includes(action) ? true : undefined;

describe('NodeVmPlugin', () => {
  let dir: string;
  let errors: string[];

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'omegga-safe-'));
    fs.writeFileSync(path.join(dir, 'doc.json'), '{"name":"safe"}');
    fs.writeFileSync(path.join(dir, 'access.json'), '[]');
    FakeWorker.script = WORKING;
    errors = [];
    vi.spyOn(Logger, 'error').mockImplementation((...args) => {
      errors.push(args.map(String).join(' '));
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function makePlugin(
    others: { name: string; emitPlugin: () => Promise<unknown> }[] = [],
    storage: Partial<PluginStorage> = {},
  ) {
    const sent: string[] = [];
    const omegga = Object.assign(new EventEmitter(), {
      path: dir,
      players: [],
      host: {},
      writeln: (line: string) => sent.push(line),
      pluginLoader: {
        plugins: others.map(({ name, emitPlugin }) => ({
          getName: () => name,
          emitPlugin,
        })),
      },
    }) as unknown as Omegga;
    const plugin = new NodeVmPlugin(dir, omegga);
    plugin.setStorage({
      getConfig: async () => ({}),
      ...storage,
    } as PluginStorage);
    return { plugin, omegga, sent };
  }

  it.each(['name', 'load', 'start'])(
    'fails to load when the worker exits during "%s"',
    async step => {
      FakeWorker.script = (action, worker) => {
        if (action !== step) return WORKING(action, worker);
        worker.emit('exit', 1);
      };
      const { plugin, omegga } = makePlugin();
      expect(await plugin.load()).toBe(false);
      expect(plugin.isLoaded()).toBe(false);
      expect(omegga.listenerCount('*')).toBe(0);

      // and it can be loaded again
      FakeWorker.script = WORKING;
      expect(await plugin.load()).toBe(true);
    },
  );

  it('waits for a plugin that is slow to start', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'Date'] });
    try {
      let started = () => {};
      const starting = new Promise<void>(resolve => {
        FakeWorker.script = (action, worker) => {
          if (action !== 'start') return WORKING(action, worker);
          started = () =>
            worker.send(worker.received.at(-1)?.args[0] as string, '', true);
          resolve();
        };
      });
      const { plugin } = makePlugin();
      const load = plugin.load();
      await starting;
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      started();
      expect(await load).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('starts one worker when it is loaded twice at once', async () => {
    const { plugin } = makePlugin([], {
      getConfig: () => new Promise(resolve => setImmediate(resolve, {})),
    });
    const loads = Promise.all([plugin.load(), plugin.load()]);
    expect(await loads).toEqual([true, false]);
    expect(plugin.isLoaded()).toBe(true);
  });

  it('unloads a plugin whose worker exits while it stops', async () => {
    const { plugin } = makePlugin();
    await plugin.load();
    FakeWorker.script = (_action, worker) => void worker.emit('exit', 1);
    expect(await plugin.unload()).toBe(true);
    expect(plugin.isLoaded()).toBe(false);
  });

  it('answers the sender of an event when the plugin exits', async () => {
    const { plugin } = makePlugin();
    await plugin.load();
    FakeWorker.script = (_action, worker) => void worker.emit('exit', 1);
    expect(await plugin.emitPlugin('hi', 'other', [])).toBeUndefined();
  });

  it('writes only strings to the game', async () => {
    const { plugin, sent } = makePlugin();
    await plugin.load();
    for (const value of [5, null, undefined, {}])
      FakeWorker.last.send('exec', '', value);
    FakeWorker.last.send('exec', '', 'Chat.Broadcast hi');
    expect(sent).toEqual(['Chat.Broadcast hi']);
    expect(errors).toHaveLength(4);
    expect(errors[0]).toMatch(/writeln needs a string, not number/);
  });

  it('answers a command it wrote', async () => {
    const { plugin } = makePlugin();
    await plugin.load();
    expect(await FakeWorker.last.request('exec', 'Chat.Broadcast hi')).toEqual(
      [],
    );
  });

  it('loads again before the worker it terminated has exited', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      const { plugin, sent } = makePlugin();
      await plugin.load();
      const frozen = FakeWorker.last;
      FakeWorker.script = () => undefined;
      const unload = plugin.unload();
      await vi.advanceTimersByTimeAsync(5000);
      expect(await unload).toBe(true);

      FakeWorker.script = WORKING;
      const load = plugin.load();
      await vi.waitFor(() => expect(FakeWorker.last).not.toBe(frozen));
      frozen.emit('exit', 1);
      frozen.send('exec', 'message:0', 'Chat.Broadcast late');
      expect(await load).toBe(true);
      expect(plugin.isLoaded()).toBe(true);
      expect(sent).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('loads again when it was terminated while it started', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      const { plugin, omegga } = makePlugin();
      FakeWorker.script = action =>
        action === 'start' || action === 'stop' ? undefined : true;
      const stuck = plugin.load();
      await vi.waitFor(() =>
        expect(FakeWorker.last?.received.at(-1)?.action).toBe('start'),
      );
      const reload = plugin.unload().then(() => {
        FakeWorker.script = WORKING;
        return plugin.load();
      });
      await vi.advanceTimersByTimeAsync(5000);
      expect(await stuck).toBe(false);
      expect(await reload).toBe(true);
      expect(plugin.isLoaded()).toBe(true);
      expect(omegga.listenerCount('*')).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('is left alone by an unload from before it was loaded', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      const { plugin } = makePlugin();
      expect(await plugin.unload()).toBe(false);
      await plugin.load();
      await vi.advanceTimersByTimeAsync(5000);
      expect(plugin.isLoaded()).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('survives messages that are not its own', async () => {
    const { plugin } = makePlugin();
    await plugin.load();
    const worker = FakeWorker.last;
    for (const message of [null, 5, {}, { action: 'exec' }])
      expect(() => worker.emit('message', message)).not.toThrow();
    worker.send('command.registers', '', '{not json');
    await vi.waitFor(() =>
      expect(errors.join()).toMatch(/error in command\.registers/),
    );
  });

  it('answers an event for another plugin whatever happens', async () => {
    const targets = {
      works: async () => 'hello',
      fails: async () => {
        throw new Error('no such method');
      },
      'cannot be sent': async () => () => {},
    };
    const { plugin } = makePlugin(
      Object.entries(targets).map(([name, emitPlugin]) => ({
        name,
        emitPlugin,
      })),
    );
    const answerOf = async (target: string) => {
      await plugin.load();
      const answer = await FakeWorker.last.request('emitPlugin', target, 'hi', [
        1,
      ]);
      await plugin.unload();
      return answer;
    };

    expect(await answerOf('works')).toEqual(['hello']);
    expect(errors).toEqual([]);
    expect(await answerOf('fails')).toEqual([null]);
    expect(errors.pop()).toMatch(/hi to fails.*no such method/);
    expect(await answerOf('cannot be sent')).toEqual([null]);
    expect(errors.pop()).toMatch(/could not be sent/);
    expect(await answerOf('missing')).toEqual([null]);
    expect(errors.pop()).toMatch(/hi to missing, which is not installed/);
  });

  it('answers a store read that fails with its error', async () => {
    const fail = async () => {
      throw new Error('disk is full');
    };
    const { plugin } = makePlugin([], { get: fail, count: fail, keys: fail });
    await plugin.load();
    for (const op of ['get', 'count', 'keys'])
      expect(await FakeWorker.last.request(`store.${op}`, 'key')).toEqual([
        undefined,
        expect.stringMatching(`store.${op} failed: Error: disk is full`),
      ]);
  });
});
