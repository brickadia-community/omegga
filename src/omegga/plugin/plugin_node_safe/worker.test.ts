import 'colors';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

type Message = { action: string; args: unknown[] };

// stands in for the port to the host: worker.ts runs in the test's own thread
const port = vi.hoisted(() => ({
  posted: [] as Message[],
  receive: (_message: Message): void => {},
}));
vi.mock('node:worker_threads', async importOriginal => ({
  ...(await importOriginal<object>()),
  parentPort: {
    on: (_event: string, listener: (message: Message) => void) => {
      port.receive = listener;
    },
    // refuses what a real port would
    postMessage: (message: Message) => {
      port.posted.push(structuredClone(message));
    },
  },
}));

const PLUGIN = `
module.exports = class {
  constructor(omegga, config, store) {
    this.omegga = omegga;
    this.store = store;
  }
  async init() {}
  async stop() {}
  async pluginEvent(event, from, ...args) {
    if (event === 'throw') throw new Error('bad event');
    if (event === 'function') return { fn() {} };
    if (event === 'nothing') return;
    if (event === 'no text') throw Object.create(null);
    if (event === 'map') {
      const map = new Map([['a', { list: [1] }], ['b', new Set([1, 2])]]);
      return { map: map.set('self', map), date: new Date(5) };
    }
    if (event === 'shared') {
      const big = Array.from({ length: 2000 }, (_, i) => ({ i }));
      return new Map(big.map(({ i }) => [i, { big }]));
    }
    if (event === 'error in a map') return new Map([['a', new Error('no')]]);
    if (event === 'function in a set') return new Set([() => {}]);
    if (event === 'store')
      return this.store.get('key').catch(e => 'rejected: ' + e.message);
    return { event, from, args: [...args], nested: [{ ok: true }] };
  }
  async http(request) {
    if (request.path === '/function') return { body() {} };
    return { status: 201, body: { path: request.path } };
  }
};`;

describe('safe plugin worker', () => {
  let dir: string;
  let requests = 0;

  /** ask the worker something as the host does, and wait for its answer */
  async function request(action: string, ...args: unknown[]) {
    const id = `host:${requests++}`;
    port.receive({ action, args: [id, ...args] });
    const answer = await vi.waitFor(() => {
      const found = port.posted.find(m => m.action === id);
      if (!found) throw new Error(`no answer to ${action}`);
      return found;
    });
    return answer.args[1];
  }
  const errors = () =>
    port.posted.filter(m => m.action === 'error').map(m => m.args.join(' '));

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'omegga-worker-'));
    fs.writeFileSync(path.join(dir, 'omegga.plugin.js'), PLUGIN);
    await import('./worker.js');
    await request('name', 'test');
    expect(await request('load', dir, { builtin: [] })).toBe(true);
    expect(await request('start', {})).toBe(true);
  }, 30_000);
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('answers an event with what the plugin returned', async () => {
    expect(await request('emitPlugin', 'hi', 'other', [1, 'a'])).toEqual({
      event: 'hi',
      from: 'other',
      args: [1, 'a'],
      nested: [{ ok: true }],
    });
    expect(await request('emitPlugin', 'nothing', 'other', [])).toBeNull();
  });

  it.each([
    'throw',
    'function',
    'no text',
    'error in a map',
    'function in a set',
  ])('answers an event whose handler fails (%s)', async event => {
    expect(await request('emitPlugin', event, 'other', [])).toBeNull();
    expect(errors().pop()).toMatch(
      `error in pluginEvent of ${event} from other`,
    );
  });

  it('answers with the Maps and Sets the plugin returned', async () => {
    const answer = (await request('emitPlugin', 'map', 'other', [])) as {
      map: Map<string, unknown>;
      date: Date;
    };
    expect(answer.date).toEqual(new Date(5));
    expect([...answer.map.keys()]).toEqual(['a', 'b', 'self']);
    expect(answer.map.get('a')).toEqual({ list: [1] });
    expect(answer.map.get('b')).toEqual(new Set([1, 2]));
    expect(answer.map.get('self')).toBe(answer.map);
  });

  it('copies what many entries share once', async () => {
    const answer = (await request('emitPlugin', 'shared', 'other', [])) as Map<
      number,
      { big: unknown[] }
    >;
    expect(answer.size).toBe(2000);
    expect(answer.get(0)!.big).toHaveLength(2000);
    expect(answer.get(1999)!.big).toBe(answer.get(0)!.big);
  });

  it('answers an http request', async () => {
    expect(await request('http', { path: '/a' })).toEqual({
      status: 201,
      body: { path: '/a' },
    });
    expect(await request('http', { path: '/function' })).toEqual({
      status: 500,
      body: 'plugin error',
    });
  });

  it('rejects a store read the host could not do', async () => {
    const answer = request('emitPlugin', 'store', 'other', []);
    const read = await vi.waitFor(() => {
      const found = port.posted.find(m => m.action === 'store.get');
      if (!found) throw new Error('no store read');
      return found;
    });
    port.receive({
      action: read.args[0] as string,
      args: [undefined, 'disk is full'],
    });
    expect(await answer).toBe('rejected: disk is full');
  });
});
