import 'colors';
import type Omegga from '@omegga/server';
import type * as ChildProcessModule from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import EventEmitter from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Logger from '@/logger';
import { type PluginStorage } from '@omegga/plugin';
import RpcPlugin, { resolveMainFile } from './plugin_jsonrpc_stdio';

// the processes the plugins under test spawned
const children = vi.hoisted((): ChildProcess[] => []);
vi.mock('node:child_process', async importOriginal => {
  const original = await importOriginal<typeof ChildProcessModule>();
  return {
    ...original,
    spawn: (...args: Parameters<typeof original.spawn>) => {
      const child = original.spawn(...args);
      children.push(child);
      return child;
    },
  };
});

let dir: string;

beforeEach(() => {
  children.length = 0;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'omegga-rpc-'));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const touch = (name: string) => fs.writeFileSync(path.join(dir, name), '');

describe('resolveMainFile', () => {
  it('uses the bash launcher off Windows', () => {
    touch('omegga_plugin');
    touch('omegga_plugin.exe');
    expect(resolveMainFile(dir, 'linux')).toBe(path.join(dir, 'omegga_plugin'));
  });

  it('prefers an exe, then a cmd, on Windows', () => {
    touch('omegga_plugin');
    expect(resolveMainFile(dir, 'windows')).toBeNull();
    touch('omegga_plugin.cmd');
    expect(resolveMainFile(dir, 'windows')).toBe(
      path.join(dir, 'omegga_plugin.cmd'),
    );
    touch('omegga_plugin.exe');
    expect(resolveMainFile(dir, 'windows')).toBe(
      path.join(dir, 'omegga_plugin.exe'),
    );
  });

  it('is null without any launcher', () => {
    expect(resolveMainFile(dir, 'linux')).toBeNull();
    expect(resolveMainFile(dir, 'windows')).toBeNull();
  });
});

describe('RpcPlugin', () => {
  // a launcher that reads the first message, notes the run, and exits
  const writeExitingLauncher = () => {
    if (process.platform === 'win32') {
      fs.writeFileSync(
        path.join(dir, 'omegga_plugin.cmd'),
        [
          '@echo off',
          'set /p line=',
          'echo run>>"%~dp0runs.txt"',
          'exit /b 1',
          '',
        ].join('\r\n'),
      );
    } else {
      fs.writeFileSync(
        path.join(dir, 'omegga_plugin'),
        [
          '#!/bin/sh',
          'read line',
          'echo run >> "$(dirname "$0")/runs.txt"',
          'exit 1',
          '',
        ].join('\n'),
      );
      fs.chmodSync(path.join(dir, 'omegga_plugin'), 0o755);
    }
    fs.writeFileSync(path.join(dir, 'doc.json'), '{"name":"exits"}');
  };

  const fakeOmegga = () =>
    Object.assign(new EventEmitter(), {
      path: dir,
      players: [],
      host: {},
    }) as unknown as Omegga;

  const runs = () =>
    fs
      .readFileSync(path.join(dir, 'runs.txt'), 'utf8')
      .split(/\r?\n/)
      .filter(Boolean).length;

  it('passes the remote console methods both argument forms', async () => {
    fs.writeFileSync(path.join(dir, 'doc.json'), '{"name":"rc"}');
    const calls: unknown[][] = [];
    const record =
      (name: string) =>
      async (...args: unknown[]) => {
        calls.push([name, ...args]);
        return name;
      };
    const omegga = Object.assign(fakeOmegga(), {
      execCommand: record('execCommand'),
      evalLuau: record('evalLuau'),
      getInstanceInfo: record('getInstanceInfo'),
      getConsoleCompletions: record('getConsoleCompletions'),
    });
    const rpc = new RpcPlugin(dir, omegga).initRPC();
    const call = async (method: string, params?: unknown) =>
      (await rpc.server.receive({ jsonrpc: '2.0', id: 1, method, params }))
        ?.result;

    expect(await call('execCommand', 'br.Server.Status')).toBe('execCommand');
    await call('execCommand', { command: 'x' });
    await call('evalLuau', 'return 1');
    await call('evalLuau', { script: 'return 2' });
    await call('getInstanceInfo');
    await call('getConsoleCompletions', { text: 'server', offset: 100 });
    expect(calls).toEqual([
      ['execCommand', 'br.Server.Status'],
      ['execCommand', 'x'],
      ['evalLuau', 'return 1'],
      ['evalLuau', 'return 2'],
      ['getInstanceInfo'],
      ['getConsoleCompletions', 'server', 100],
    ]);
  });

  it('answers a whole batch when JSON cannot hold one of the answers', async () => {
    fs.writeFileSync(path.join(dir, 'doc.json'), '{"name":"batch"}');
    const omegga = Object.assign(fakeOmegga(), {
      execCommand: async (command: string) =>
        command === 'big' ? BigInt(1) : 'ok',
    });
    const plugin = new RpcPlugin(dir, omegga);
    const written: string[] = [];
    vi.spyOn(plugin, 'writeln').mockImplementation(line => {
      written.push(line);
    });
    const ask = (id: number, command: string) =>
      ({
        jsonrpc: '2.0',
        id,
        method: 'execCommand',
        params: { command },
      }) as const;
    await plugin
      .initRPC()
      .receiveAndSend([ask(1, 'small'), ask(2, 'big')])
      .catch(() => {});
    expect(written.map(line => JSON.parse(line))).toEqual([
      [
        { jsonrpc: '2.0', id: 1, result: 'ok' },
        {
          jsonrpc: '2.0',
          id: 2,
          error: { code: -32603, message: expect.stringMatching(/BigInt/) },
        },
      ],
    ]);
  });

  it('has no answer to an event while it is not running', async () => {
    const plugin = new RpcPlugin(dir, fakeOmegga());
    expect(await plugin.emitPlugin('hi', 'other', [])).toBeNull();
  });

  it('loads again after its process exited by itself', async () => {
    writeExitingLauncher();
    const plugin = new RpcPlugin(dir, fakeOmegga());
    plugin.setStorage({ getConfig: async () => ({}) } as PluginStorage);

    expect(await plugin.load()).toBe(false);
    expect(plugin.isLoaded()).toBe(false);
    // the exit cleared the child, so it can be spawned again
    expect(await plugin.load()).toBe(false);
    expect(runs()).toBe(2);
    expect(await plugin.unload()).toBe(true);
  });

  // a plugin that prints `output` when it starts, then answers every request
  const loadScript = async (output: string[]) => {
    fs.writeFileSync(
      path.join(dir, 'main.cjs'),
      `const rl = require('node:readline').createInterface({ input: process.stdin });
      rl.on('line', line => {
        const { id, method } = JSON.parse(line);
        if (id === undefined) return;
        if (method === 'init') for (const l of ${JSON.stringify(output)}) console.log(l);
        console.log(JSON.stringify({ jsonrpc: '2.0', id, result: null }));
      });`,
    );
    if (process.platform === 'win32')
      fs.writeFileSync(
        path.join(dir, 'omegga_plugin.cmd'),
        `@echo off\r\n"${process.execPath}" "%~dp0main.cjs"\r\n`,
      );
    else
      fs.writeFileSync(
        path.join(dir, 'omegga_plugin'),
        `#!/bin/sh\nexec "${process.execPath}" "$(dirname "$0")/main.cjs"\n`,
        { mode: 0o755 },
      );
    fs.writeFileSync(path.join(dir, 'doc.json'), '{"name":"script"}');
    const plugin = new RpcPlugin(dir, fakeOmegga());
    plugin.setStorage({ getConfig: async () => ({}) } as PluginStorage);
    expect(await plugin.load()).toBe(true);
    return plugin;
  };

  it('logs JSON that is not JSON-RPC as plain output', async () => {
    const lines = ['42', 'null', 'true', '{}', '[]', '[null]', '"text"'];
    const log = vi.spyOn(Logger, 'log').mockImplementation(() => {});
    try {
      const plugin = await loadScript(lines);
      expect(log.mock.calls.map(args => args.at(-1))).toEqual(lines);
      expect(plugin.isLoaded()).toBe(true);
      await plugin.unload();
    } finally {
      log.mockRestore();
    }
  });

  it('survives a write to a process that just died', async () => {
    const plugin = await loadScript([]);
    // what node emits for one, before the exit event; it throws when nothing
    // listens
    expect(() =>
      children[0].stdin?.emit('error', new Error('write EPIPE')),
    ).not.toThrow();
    await plugin.unload();
  });
});
