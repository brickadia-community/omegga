import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { collectLaunchOptions, type LaunchSource } from './launch';

// a shell script is not runnable on Windows; an .exe is, by its extension
const RUNNABLE = process.platform === 'win32' ? 'run.exe' : 'run.sh';

describe('collectLaunchOptions', () => {
  let root: string;
  let pluginA: string;
  let pluginB: string;

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'omegga-launch-'));
    pluginA = join(root, 'a');
    pluginB = join(root, 'b');
    mkdirSync(pluginA);
    mkdirSync(pluginB);
    writeFileSync(join(pluginA, RUNNABLE), '#!/bin/sh\nexec "$@"\n');
    chmodSync(join(pluginA, RUNNABLE), 0o755);
    writeFileSync(join(pluginB, 'run.sh'), '#!/bin/sh\nexec "$@"\n');
    writeFileSync(join(pluginB, 'noexec.sh'), '');
    for (const file of ['run.exe', 'run.cmd', 'run.bat']) {
      writeFileSync(join(pluginB, file), '');
      chmodSync(join(pluginB, file), 0o755);
    }
  });

  afterAll(() => rmSync(root, { recursive: true, force: true }));

  const source = (
    dir: string,
    launch: unknown,
    format = 'node_unsafe',
  ): LaunchSource => ({ name: dir, dir, format, launch });

  it('is empty without launch blocks', () => {
    expect(collectLaunchOptions([source(pluginA, undefined)], '/d')).toEqual({
      wrappers: [],
      args: [],
      env: {},
      crashReportsOffBy: [],
    });
  });

  it('resolves wrappers and expands placeholders', () => {
    const opts = collectLaunchOptions(
      [
        source(pluginA, {
          wrapper: RUNNABLE,
          args: ['-nocrashreports'],
          env: { MODS: '${dataDir}/Mods', LIB: '${pluginDir}/lib.so' },
        }),
      ],
      '/data',
    );
    expect(opts.wrappers).toEqual([join(pluginA, RUNNABLE)]);
    expect(opts.args).toEqual(['-nocrashreports']);
    expect(opts.env).toEqual({
      MODS: '/data/Mods',
      // placeholders expand verbatim, so the separator stays a forward slash
      LIB: `${pluginA}/lib.so`,
    });
  });

  it('keeps load order and lets later plugins win on env', () => {
    const opts = collectLaunchOptions(
      [
        source(pluginA, { args: ['-a'], env: { K: 'a' } }),
        source(pluginB, { args: ['-b'], env: { K: 'b' } }),
      ],
      '/d',
    );
    expect(opts.args).toEqual(['-a', '-b']);
    expect(opts.env.K).toBe('b');
  });

  it('ignores sandboxed plugins', () => {
    const opts = collectLaunchOptions(
      [source(pluginA, { wrapper: 'run.sh', args: ['-x'] }, 'node_safe')],
      '/d',
    );
    expect(opts).toEqual({
      wrappers: [],
      args: [],
      env: {},
      crashReportsOffBy: [],
    });
  });

  it('ignores wrappers outside the plugin or not executable', () => {
    const opts = collectLaunchOptions(
      [
        source(pluginB, { wrapper: '../a/run.sh', args: ['-escape'] }),
        source(pluginB, { wrapper: 'noexec.sh', args: ['-noexec'] }),
      ],
      '/d',
    );
    expect(opts).toEqual({
      wrappers: [],
      args: [],
      env: {},
      crashReportsOffBy: [],
    });
  });

  it('picks the wrapper for this platform from a map', () => {
    const launch = { wrapper: { [process.platform]: RUNNABLE }, args: ['-a'] };
    expect(
      collectLaunchOptions([source(pluginA, launch)], '/d').wrappers,
    ).toEqual([join(pluginA, RUNNABLE)]);
  });

  it('runs no wrapper, but keeps the rest, on a platform the map skips', () => {
    const opts = collectLaunchOptions(
      [source(pluginA, { wrapper: { aix: RUNNABLE }, args: ['-a'] })],
      '/d',
    );
    expect(opts).toEqual({
      wrappers: [],
      args: ['-a'],
      env: {},
      crashReportsOffBy: [],
    });
  });

  it('only runs executables by extension on Windows', () => {
    const opts = collectLaunchOptions(
      [source(pluginB, { wrapper: 'run.sh' })],
      '/d',
      'windows',
    );
    expect(opts.wrappers).toEqual([]);
  });

  it('names Windows windows in a wrapper map, and takes win32 too', () => {
    const pick = (wrapper: Record<string, string>) =>
      collectLaunchOptions([source(pluginB, { wrapper })], '/d', 'windows')
        .wrappers;
    expect(pick({ windows: 'run.exe' })).toEqual([join(pluginB, 'run.exe')]);
    expect(pick({ win32: 'run.exe' })).toEqual([join(pluginB, 'run.exe')]);
    expect(pick({ linux: 'run.sh' })).toEqual([]);
  });

  it('runs an .exe but no batch file on Windows', () => {
    const wrappers = (wrapper: string) =>
      collectLaunchOptions([source(pluginB, { wrapper })], '/d', 'windows')
        .wrappers;
    expect(wrappers('run.exe')).toEqual([join(pluginB, 'run.exe')]);
    expect(wrappers('run.cmd')).toEqual([]);
    expect(wrappers('run.bat')).toEqual([]);
  });

  it('names the plugins that turn crash reporting off', () => {
    const opts = collectLaunchOptions(
      [
        source(pluginA, { crashReports: false }),
        source(pluginB, { crashReports: true, args: ['-b'] }),
      ],
      '/d',
    );
    expect(opts.crashReportsOffBy).toEqual([pluginA]);
    expect(opts.args).toEqual(['-b']);
  });

  it('ignores malformed blocks', () => {
    const opts = collectLaunchOptions(
      [
        source(pluginA, { args: 'not-an-array' }),
        source(pluginA, { unknownKey: true }),
      ],
      '/d',
    );
    expect(opts).toEqual({
      wrappers: [],
      args: [],
      env: {},
      crashReportsOffBy: [],
    });
  });
});
