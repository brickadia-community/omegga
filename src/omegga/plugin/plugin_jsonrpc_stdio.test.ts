import 'colors';
import type Omegga from '@omegga/server';
import EventEmitter from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type PluginStorage } from '@omegga/plugin';
import RpcPlugin, { resolveMainFile } from './plugin_jsonrpc_stdio';

let dir: string;

beforeEach(() => {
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
});
