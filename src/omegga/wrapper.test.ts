import { type IConfig } from '@config/types';
// loaded first, as omegga loads it: the wrapper's own imports lead back to
// the Omegga class, which extends the wrapper
import '@omegga/server';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import BrickadiaServer from '@brickadia/server';
import OmeggaWrapper from './wrapper';

// the stdio console only exists off Windows
vi.mock('@/softconfig', async original => ({
  ...(await original<typeof import('@/softconfig')>()),
  IS_WINDOWS: false,
}));

describe('OmeggaWrapper remote console requests', () => {
  let dir: string;
  let wrapper: OmeggaWrapper;

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'omegga-wrapper-'));
    wrapper = new OmeggaWrapper(dir, {
      server: { port: 7777, console: 'stdio' },
    } as IConfig);
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('says which system omegga runs on', () => {
    expect(wrapper.platform).toBe(
      process.platform === 'win32' ? 'windows' : process.platform,
    );
  });

  it('rejects at once while the server is not running', async () => {
    await expect(wrapper.execCommand('br.Server.Status')).rejects.toThrow(
      /not running/,
    );
    await expect(wrapper.getInstanceInfo()).rejects.toThrow(/not running/);
  });

  it('rejects every request with the stdio console', async () => {
    expect(wrapper.resolveConsoleMode()).toBe('stdio');
    for (const request of [
      wrapper.execCommand('br.Server.Status'),
      wrapper.evalLuau('return 1 + 1'),
      wrapper.getInstanceInfo(),
      wrapper.getConsoleCompletions('server stat'),
    ])
      await expect(request).rejects.toThrow(/stdio console/);
  });

  it('checks arguments from plugins in other processes', async () => {
    await expect(wrapper.execCommand(42 as unknown as string)).rejects.toThrow(
      /command must be a string/,
    );
    await expect(wrapper.evalLuau(7 as unknown as string)).rejects.toThrow(
      /script must be a string/,
    );
    await expect(wrapper.getConsoleCompletions('x', 1.5)).rejects.toThrow(
      /offset must be an integer/,
    );
  });
});

describe('OmeggaWrapper log lines', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'omegga-wrapper-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it('gives plugins the text, and patterns where it came from', () => {
    const on = vi.spyOn(BrickadiaServer.prototype, 'on');
    const wrapper = new OmeggaWrapper(dir, {
      server: { port: 7777, console: 'stdio' },
    } as IConfig);
    const server = on.mock.contexts.find(
      (ctx, i) => on.mock.calls[i][0] === 'line',
    ) as BrickadiaServer;

    const seen: unknown[][] = [];
    const passedOn: unknown[][] = [];
    wrapper.on('line', (...args: unknown[]) => seen.push(args));
    wrapper.on('*', (...args: unknown[]) => passedOn.push(args));
    const matched: unknown[][] = [];
    wrapper.addMatcher(
      (line, match, info) => (matched.push([line, !!match, info]), null),
      () => null,
    );

    server.stdioListener('[2026.01.02-03.04.05:678][ 42]LogChat: hi');
    server.stdioListener('LogChat: a second line');

    expect(seen).toEqual([
      ['[2026.01.02-03.04.05:678][ 42]LogChat: hi'],
      ['LogChat: a second line'],
    ]);
    expect(passedOn).toEqual([
      [
        'line',
        '[2026.01.02-03.04.05:678][ 42]LogChat: hi',
        { continuation: false },
      ],
      ['line', 'LogChat: a second line', { continuation: true }],
    ]);
    // the bare line after a prefixed one is text of that message
    expect(matched).toEqual([
      [
        '[2026.01.02-03.04.05:678][ 42]LogChat: hi',
        true,
        { continuation: false },
      ],
      ['LogChat: a second line', false, { continuation: true }],
    ]);
  });
});

describe('OmeggaWrapper closed event', () => {
  it('says how the game ended', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'omegga-wrapper-'));
    const on = vi.spyOn(BrickadiaServer.prototype, 'on');
    const wrapper = new OmeggaWrapper(dir, {
      server: { port: 7777, console: 'stdio' },
    } as IConfig);
    const closed = on.mock.calls.find(([event]) => event === 'closed')![1];
    const ended = vi.fn();
    wrapper.on('closed', ended);
    closed(3, null);
    closed(null, 'SIGKILL');
    expect(ended.mock.calls).toEqual([
      [3, null],
      [null, 'SIGKILL'],
    ]);
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });
});
