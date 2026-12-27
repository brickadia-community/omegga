import { MockPlugin } from '@/test/mockPlugin';
import { mockOmegga } from '@/test/util';
import { runPluginMigrations } from '@/db/migrate';
import BetterSqlite3 from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Logger from '@/logger';
import MetricsServer from '@/metrics';
import { type IPluginJSON, PluginLoader, PluginStorage } from './plugin';

describe('PluginStorage', () => {
  const omegga = mockOmegga();

  function makeStorage() {
    const sqlite = new BetterSqlite3(':memory:');
    const db = drizzle(sqlite);
    runPluginMigrations(db);
    const storage = new PluginStorage(db, new MockPlugin('p', omegga));
    return { sqlite, db, storage };
  }

  it('round-trips falsy JSON values', async () => {
    const { storage, sqlite } = makeStorage();
    await storage.set('zero', 0);
    await storage.set('false', false);
    await storage.set('empty', '');
    expect(await storage.get('zero')).toBe(0);
    expect(await storage.get('false')).toBe(false);
    expect(await storage.get('empty')).toBe('');
    sqlite.close();
  });

  it('treats set(key, null|undefined) as a delete (NOT NULL column)', async () => {
    const { storage, sqlite } = makeStorage();
    await storage.set('a', 1);
    await storage.set('b', 2);
    await storage.set('a', null);
    await storage.set('b', undefined);
    expect(await storage.get('a')).toBe(null);
    expect(await storage.get('b')).toBe(null);
    expect(await storage.count()).toBe(0);
    sqlite.close();
  });

  it('does not throw on values that serialize to undefined', async () => {
    const { storage, sqlite } = makeStorage();
    await storage.set('fn', () => {});
    expect(await storage.get('fn')).toBe(null);
    expect(
      sqlite.prepare('SELECT COUNT(*) c FROM plugin_store').get() as {
        c: number;
      },
    ).toEqual({ c: 0 });
    sqlite.close();
  });
});

describe('PluginLoader.reload', () => {
  it('goes on after a plugin that fails, and says that one did', async () => {
    vi.spyOn(Logger, 'errorp').mockImplementation(() => {});
    const omegga = mockOmegga();
    const loader = new PluginLoader(process.cwd(), omegga);
    const names = ['stuck', 'refuses', 'throws', 'fine'];
    const [stuck, refuses, throws, fine] = (loader.plugins = names.map(
      name => new MockPlugin(name, omegga),
    )) as MockPlugin[];
    for (const plugin of loader.plugins)
      vi.spyOn(plugin, 'isEnabled').mockReturnValue(true);
    stuck.loaded = fine.loaded = true;
    vi.spyOn(stuck, 'unload').mockResolvedValue(false);
    vi.spyOn(refuses, 'load').mockResolvedValue(false);
    vi.spyOn(throws, 'load').mockRejectedValue(new Error('no'));
    expect(await loader.reload()).toBe(false);
    expect(fine.isLoaded()).toBe(true);

    loader.plugins = [fine];
    expect(await loader.reload()).toBe(true);
    vi.restoreAllMocks();
  });
});

describe('PluginLoader.calculateLoadOrder', () => {
  const omegga = mockOmegga();

  it('sorts unconfigured plugins by name', () => {
    const plugins = [
      new MockPlugin('h', omegga),
      new MockPlugin('g', omegga),
      new MockPlugin('d', omegga),
      new MockPlugin('f', omegga),
      new MockPlugin('e', omegga),
      new MockPlugin('c', omegga),
      new MockPlugin('b', omegga),
      new MockPlugin('a', omegga),
    ];
    const sorted = PluginLoader.calculateLoadOrder(plugins);

    // expect sorted to be ordered by name
    expect(sorted.map(p => p.getName())).toEqual(
      plugins.map(p => p.getName()).sort(),
    );
  });

  it('sorts unconfigured plugins by load priority', () => {
    const plugins = [
      new MockPlugin('a', omegga, { config: { loadPriority: 4 } }),
      new MockPlugin('b', omegga, { config: { loadPriority: 3 } }),
      new MockPlugin('c', omegga, { config: { loadPriority: 2 } }),
      new MockPlugin('d', omegga, { config: { loadPriority: 1 } }),
      new MockPlugin('e', omegga, { config: { loadPriority: 0 } }),
      new MockPlugin('f', omegga, { config: { loadPriority: -1 } }),
      new MockPlugin('g', omegga, { config: { loadPriority: -2 } }),
      new MockPlugin('h', omegga, { config: { loadPriority: -3 } }),
      new MockPlugin('i', omegga, { config: { loadPriority: -4 } }),
    ];
    const sorted = PluginLoader.calculateLoadOrder(plugins);

    expect(sorted.map(p => p.getName())).toEqual(
      plugins
        .slice()
        .sort(
          // ascending sort (lower loadPriority loads first)
          (a, b) =>
            (a.pluginConfig?.loadPriority ?? 0) -
            (b.pluginConfig?.loadPriority ?? 0),
        )
        .map(p => p.getName()),
    );
  });

  it('orders with loadBefore', () => {
    const plugins = [
      new MockPlugin('a', omegga, {}),
      new MockPlugin('b', omegga, { config: { loadBefore: ['a'] } }),
      new MockPlugin('c', omegga, { config: { loadBefore: ['b'] } }),
      new MockPlugin('d', omegga, { config: { loadBefore: ['c'] } }),
      new MockPlugin('e', omegga, { config: { loadBefore: ['d'] } }),
      new MockPlugin('f', omegga, { config: { loadBefore: ['e'] } }),
      new MockPlugin('g', omegga, { config: { loadBefore: ['f'] } }),
      new MockPlugin('h', omegga, { config: { loadBefore: ['g'] } }),
    ];
    const sorted = PluginLoader.calculateLoadOrder(plugins);

    expect(sorted.map(p => p.getName())).toEqual([
      'h',
      'g',
      'f',
      'e',
      'd',
      'c',
      'b',
      'a',
    ]);
  });

  it('orders with loadAfter', () => {
    // reverse alphabetical order
    const plugins = [
      new MockPlugin('a', omegga, { config: { loadAfter: ['b'] } }),
      new MockPlugin('b', omegga, { config: { loadAfter: ['c'] } }),
      new MockPlugin('c', omegga, { config: { loadAfter: ['d'] } }),
      new MockPlugin('d', omegga, { config: { loadAfter: ['e'] } }),
      new MockPlugin('e', omegga, { config: { loadAfter: ['f'] } }),
      new MockPlugin('f', omegga, { config: { loadAfter: ['g'] } }),
      new MockPlugin('g', omegga, { config: { loadAfter: ['h'] } }),
      new MockPlugin('h', omegga, { config: { loadAfter: ['i'] } }),
      new MockPlugin('i', omegga, {}),
    ];
    const sorted = PluginLoader.calculateLoadOrder(plugins);

    expect(sorted.map(p => p.getName())).toEqual([
      'i',
      'h',
      'g',
      'f',
      'e',
      'd',
      'c',
      'b',
      'a',
    ]);
  });
});

describe('plugins that depend on missing plugins or each other', () => {
  const omegga = mockOmegga();
  afterEach(() => void vi.restoreAllMocks());

  it('orders nothing for a skipped plugin with a name already used', () => {
    const warn = vi.spyOn(Logger, 'warnp').mockImplementation(() => {});
    const names = PluginLoader.calculateLoadOrder([
      new MockPlugin('a', omegga, { config: { loadAfter: ['b'] } }),
      new MockPlugin('b', omegga),
      new MockPlugin('a', omegga, {
        config: { loadBefore: ['b'], dependencies: { gone: '' } },
      }),
    ]).map(p => p.getName());
    expect(names).toEqual(['b', 'a']);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  /** the load order by name, and the warnings without their colors */
  function order(configs: Record<string, Partial<IPluginJSON>>) {
    const warn = vi.spyOn(Logger, 'warnp').mockImplementation(() => {});
    const names = PluginLoader.calculateLoadOrder(
      Object.entries(configs).map(
        ([name, config]) => new MockPlugin(name, omegga, { config }),
      ),
    ).map(p => p.getName());
    const warnings = warn.mock.calls.map(args =>
      // eslint-disable-next-line no-control-regex -- color codes
      args.join(' ').replace(/\x1b\[\d+m/g, ''),
    );
    return { names, warnings };
  }

  it('is quiet about an optional dependency that is not installed', () => {
    const { names, warnings } = order({
      a: { dependencies: { missing: { optional: true } } },
      b: { loadAfter: ['missing'] },
      c: { loadBefore: ['missing', 'b'] },
    });
    expect([...names].sort()).toEqual(['a', 'b', 'c']);
    expect(names.indexOf('c')).toBeLessThan(names.indexOf('b'));
    expect(warnings).toEqual([]);
  });

  it('warns about a required dependency that is not installed', () => {
    const { names, warnings } = order({
      a: {
        dependencies: {
          lib1: 'https://example.com/owner/lib1',
          lib2: { optional: false, repo: 'https://example.com/owner/lib2' },
          lib3: {},
          b: {},
        },
      },
      b: {},
    });
    expect(names).toEqual(['b', 'a']);
    expect(warnings).toEqual([
      'Plugin a needs lib1, which is not installed (https://example.com/owner/lib1)',
      'Plugin a needs lib2, which is not installed (https://example.com/owner/lib2)',
      'Plugin a needs lib3, which is not installed',
    ]);
  });

  it('warns about a cycle and still loads every plugin', () => {
    const { names, warnings } = order({
      // needed by the cycle, but not part of it
      base: {},
      a: { dependencies: { b: {}, base: {} } },
      b: { loadAfter: ['c'] },
      c: { dependencies: { a: {} } },
      // needs the cycle, but isn't part of it either
      user: { dependencies: { a: {} } },
      z: {},
    });
    expect([...names].sort()).toEqual(['a', 'b', 'base', 'c', 'user', 'z']);
    expect(names.indexOf('base')).toBeLessThan(names.indexOf('a'));
    expect(names.indexOf('a')).toBeLessThan(names.indexOf('user'));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/a, b, c/);
    expect(warnings[0]).not.toMatch(/base|user|z/);
  });

  it('keeps an order between two cycles', () => {
    // a and c wait for each other, so do b and d, and b also needs c
    const { names, warnings } = order({
      a: { loadAfter: ['c'] },
      b: { loadAfter: ['d'], dependencies: { c: {} } },
      c: { loadAfter: ['a'] },
      d: { loadAfter: ['b'] },
    });
    expect(names).toHaveLength(4);
    expect(names.indexOf('c')).toBeLessThan(names.indexOf('b'));
    expect(warnings).toHaveLength(2);
  });

  it('ignores dependencies that are not an object', () => {
    const { warnings } = order({
      a: { dependencies: ['b'] as unknown as IPluginJSON['dependencies'] },
      b: {},
    });
    expect(warnings).toEqual([]);
  });

  it('warns about each cycle', () => {
    const { names, warnings } = order({
      a: { loadAfter: ['b'] },
      b: { loadAfter: ['a'] },
      c: { loadBefore: ['d'], loadAfter: ['d'] },
      d: {},
      e: { dependencies: { e: {} } },
    });
    expect([...names].sort()).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(warnings.map(w => w.match(/a, b|c, d|\be\b/)?.[0]).sort()).toEqual([
      'a, b',
      'c, d',
      'e',
    ]);
  });

  it('ignores load order fields that are not lists', () => {
    const { names } = order({
      a: { dependencies: null, loadAfter: null, loadBefore: 5 } as object,
      b: { loadAfter: ['a'] },
    });
    expect(names).toEqual(['a', 'b']);
  });

  it('scans a folder that has both', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'omegga-scan-'));
    vi.spyOn(Logger, 'warnp').mockImplementation(() => {});
    fs.mkdirSync(path.join(dir, 'data'));
    const loader = new PluginLoader(dir);
    try {
      const configs: Record<string, Partial<IPluginJSON>> = {
        a: { dependencies: { missing: { optional: true } } },
        b: { loadBefore: ['missing'], loadAfter: ['c'] },
        c: { loadAfter: ['b'] },
      };
      for (const [name, config] of Object.entries(configs)) {
        const plugin = path.join(dir, 'plugins', name);
        fs.mkdirSync(plugin, { recursive: true });
        fs.writeFileSync(path.join(plugin, 'omegga.main.js'), '');
        fs.writeFileSync(
          path.join(plugin, 'doc.json'),
          JSON.stringify({ name, commands: [] }),
        );
        fs.writeFileSync(
          path.join(plugin, 'plugin.json'),
          JSON.stringify({ ...config, os: ['linux', 'windows'] }),
        );
      }
      expect(await loader.scan()).toBe(true);
      expect(loader.plugins.map(p => p.getName()).sort()).toEqual([
        'a',
        'b',
        'c',
      ]);
    } finally {
      (
        loader.pluginDb as unknown as { $client: { close(): void } }
      ).$client.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Plugin metrics', () => {
  it('hands out a no-op facade when the metrics endpoint is off', () => {
    // mockOmegga has no metrics server, matching a default config
    const plugin = new MockPlugin('p', mockOmegga());
    expect(plugin.metrics.enabled).toBe(false);
    // handles must still work, so plugins never need to guard their calls
    expect(() =>
      plugin.metrics.counter({ name: 'a_total' }).inc(),
    ).not.toThrow();
  });

  it('exports through the metrics server when one is present', async () => {
    const omegga = mockOmegga();
    omegga.metrics = new MetricsServer(omegga, { enabled: true, port: 0 });
    const plugin = new MockPlugin('Cool Plugin', omegga);

    expect(plugin.metrics.enabled).toBe(true);
    plugin.metrics.counter({ name: 'kills_total', help: 'k' }).inc(2);

    omegga.metrics.setup();
    expect(await omegga.metrics.collect()).toContain(
      'omegga_plugin_cool_plugin_kills_total{plugin="Cool Plugin"} 2',
    );
  });

  it('stops exporting a plugin metrics once it is dropped', async () => {
    const omegga = mockOmegga();
    omegga.metrics = new MetricsServer(omegga, { enabled: true, port: 0 });
    const plugin = new MockPlugin('p', omegga);
    plugin.metrics.counter({ name: 'a_total' }).inc();

    omegga.metrics.setup();
    expect(await omegga.metrics.collect()).toContain('omegga_plugin_p_a_total');

    plugin.dropMetrics();
    expect(await omegga.metrics.collect()).not.toContain(
      'omegga_plugin_p_a_total',
    );
  });

  it('honours metrics.plugins: false', () => {
    const omegga = mockOmegga();
    omegga.metrics = new MetricsServer(omegga, {
      enabled: true,
      port: 0,
      plugins: false,
    });
    expect(new MockPlugin('p', omegga).metrics.enabled).toBe(false);
  });
});
