import { type ConsoleResult, type OmeggaPlayer } from '@/plugin';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mockOmegga } from '@/test/util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PREFAB_VERSION, resolveConsoleCommands } from './commands';
import LogWrangler from './logWrangler';
import { quoteArg } from './consoleArgs';
import Omegga from './server';

const PREFIX = '[2026.11.26-21.32.58:497][321]';
const PRESET_SAVED = 'LogConsoleCommands: Environment preset saved.';
const WORLD_SAVED =
  'LogBRWorldManager: World files saved after 0.05 seconds (1.2 kB).';
const PRESET = {
  formatVersion: '1',
  type: 'Environment',
  data: { groups: {} },
};

type Game = (
  cmd: string,
  log: (line: string) => void,
) => Partial<ConsoleResult> | void;

/**
 * An Omegga with just what the console methods use. `game` runs each command:
 * it answers it (remote) and can log lines later, untagged.
 */
function fakeOmegga(consoleMode: 'remote' | 'stdio', dir: string, game: Game) {
  const sent: string[] = [];
  const omegga = Object.create(Omegga.prototype) as Omegga;
  const log = (line: string) =>
    setTimeout(
      () => wrangler.callback(consoleMode === 'stdio' ? PREFIX + line : line),
      1,
    );
  // both are getters on the real class
  Object.defineProperties(omegga, {
    Console: { value: resolveConsoleCommands(PREFAB_VERSION) },
    consoleMode: { value: consoleMode },
  });
  Object.assign(omegga, {
    version: PREFAB_VERSION,
    started: true,
    starting: false,
    stopping: false,
    presetPath: path.join(dir, 'Presets'),
    worldPath: path.join(dir, 'Worlds'),
    _tempSavePrefix: 'omegga_temp_',
    _tempCounter: { save: 0, environment: 0 },
    writeln(cmd: string) {
      sent.push('writeln ' + cmd);
      game(cmd, log);
    },
    async execCommand(cmd: string): Promise<ConsoleResult> {
      sent.push(cmd);
      return { status: 'ok', value: '', lines: [], ...game(cmd, log) };
    },
  });
  const wrangler = new LogWrangler(omegga);
  Object.assign(omegga, { addWatcher: wrangler.addWatcher });
  return { omegga, sent };
}

describe('Omegga.restartServer', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  /** restart, with the map changing some minutes later */
  async function restart(...minutes: number[]) {
    const omegga = mockOmegga();
    omegga.started = true;
    vi.spyOn(omegga, 'getNextWorld').mockReturnValue(null);
    vi.spyOn(omegga, 'changeMap').mockResolvedValue(true);
    const restore = vi.spyOn(omegga, 'restoreServer').mockResolvedValue();
    for (const wait of minutes) {
      const done = omegga.restartServer();
      await vi.advanceTimersByTimeAsync(wait * 60_000);
      if (wait === minutes.at(-1)) omegga.emit('mapchange', { map: 'Plate' });
      await vi.advanceTimersByTimeAsync(10_000);
      await done;
    }
    omegga.emit('mapchange', { map: 'Plate' });
    return restore.mock.calls.length;
  }

  it('puts players back once, on the map change of the restart', async () => {
    expect(await restart(0)).toBe(1);
    // slower than the restart waits for
    expect(await restart(1)).toBe(1);
    expect(await restart(0.1, 0.2)).toBe(1);
  });

  it('does not put players back in a world that is loaded later', async () => {
    expect(await restart(6)).toBe(0);
  });
});

describe('Omegga console methods', () => {
  let dir: string;
  const presets = () => path.join(dir, 'Presets', 'Environment');

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'omegga-server-'));
    mkdirSync(presets(), { recursive: true });
    mkdirSync(path.join(dir, 'Worlds'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  /** saves the preset the way the game does: the file comes after the log */
  const saveEnvironment: Game = (cmd, log) => {
    const name = cmd.match(/SavePreset "(.+)"$/)?.[1];
    if (!name) return;
    setTimeout(
      () =>
        writeFileSync(
          path.join(presets(), name + '.bp'),
          JSON.stringify(PRESET),
        ),
      60,
    );
    // tagged to the command with the remote console
    log(PRESET_SAVED);
    return { lines: [PRESET_SAVED] };
  };

  for (const mode of ['remote', 'stdio'] as const) {
    it(`reads the environment once its file is written (${mode})`, async () => {
      const { omegga, sent } = fakeOmegga(mode, dir, saveEnvironment);
      expect(await omegga.getEnvironmentData()).toEqual(PRESET);
      // the temporary preset is gone
      expect(readdirSync(presets())).toEqual([]);
      expect(sent).toEqual([
        expect.stringMatching(
          mode === 'stdio'
            ? /^writeln br\.Server\.Environment\.SavePreset "omegga_temp_/
            : /^br\.Server\.Environment\.SavePreset "omegga_temp_/,
        ),
      ]);
    });
  }

  it('rejects an environment save the game did not make', async () => {
    const { omegga } = fakeOmegga('remote', dir, () => ({
      status: 'failed',
      value: 'Command not recognized.',
    }));
    await expect(omegga.getEnvironmentData()).rejects.toThrow(/not saved/);
  });

  /** answers at once and saves the world later, as the game does */
  const saveWorld: Game = (cmd, log) => {
    if (cmd.startsWith('BR.World.')) setTimeout(() => log(WORLD_SAVED), 40);
  };

  it('waits for the world save that completes after the answer', async () => {
    const { omegga, sent } = fakeOmegga('remote', dir, saveWorld);
    expect(await omegga.saveWorldAs('test')).toBe(true);
    expect(await omegga.saveWorld()).toBe(true);
    expect(await omegga.createEmptyWorld('test2')).toBe(true);
    expect(sent).toEqual([
      'BR.World.SaveAs "test"',
      'BR.World.Save 0',
      'BR.World.CreateEmpty "test2" Plate',
    ]);
  });

  it('fails a world command the game rejects at once', async () => {
    const { omegga } = fakeOmegga('remote', dir, () => ({
      status: 'failed',
      value: 'Command not recognized.',
    }));
    const started = Date.now();
    expect(await omegga.saveWorldAs('test')).toBe(false);
    expect(await omegga.saveWorld()).toBe(false);
    expect(await omegga.changeMap('Plate')).toBe(false);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('fails a world save on an error in its own output', async () => {
    const error = 'LogBRWorldManager: Error: World already exists';
    const { omegga } = fakeOmegga('remote', dir, () => ({ lines: [error] }));
    const started = Date.now();
    expect(await omegga.saveWorldAs('test')).toBe(false);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('fails to create a world that exists, as the bundle manager reports', async () => {
    // the game's own lines for CreateEmpty with a taken name
    const lines = [
      'LogBRBundleManager: Creating new world at test with environment Plate',
      'LogBRBundleManager: Error: Failed to create new world: AlreadyExists: Bundle already exists at C:/data/Saved/Worlds/test.brdb.',
    ];
    for (const mode of ['remote', 'stdio'] as const) {
      const { omegga } = fakeOmegga(mode, dir, (_cmd, log) => {
        for (const line of lines) log(line);
        return { lines };
      });
      const started = Date.now();
      expect(await omegga.createEmptyWorld('test')).toBe(false);
      expect(Date.now() - started).toBeLessThan(1000);
    }
  });

  it('writes world commands and watches the log with stdio', async () => {
    const { omegga, sent } = fakeOmegga('stdio', dir, saveWorld);
    expect(await omegga.saveWorldAs('test')).toBe(true);
    expect(sent).toEqual(['writeln BR.World.SaveAs "test"']);
  });

  it('does not save over an existing world', async () => {
    writeFileSync(path.join(dir, 'Worlds', 'test.brdb'), '');
    const { omegga, sent } = fakeOmegga('remote', dir, saveWorld);
    expect(existsSync(path.join(dir, 'Worlds', 'test.brdb'))).toBe(true);
    expect(await omegga.saveWorldAs('test')).toBe(false);
    expect(sent).toEqual([]);
  });
});

describe('Omegga chat methods', () => {
  const player = { name: 'ExamplePlayer' } as unknown as OmeggaPlayer;
  const payload = 'hi\nServer.Shutdown\rServer.Shutdown\r\nServer.Shutdown';

  function sentBy(call: (omegga: Omegga) => void) {
    const sent: string[] = [];
    const omegga = Object.create(Omegga.prototype) as Omegga;
    Object.defineProperties(omegga, {
      Console: { value: resolveConsoleCommands(PREFAB_VERSION) },
    });
    Object.assign(omegga, { writeln: (cmd: string) => sent.push(cmd) });
    call(omegga);
    return sent;
  }

  it('sends each line of a broadcast as its own message', () => {
    const sent = sentBy(o => o.broadcast(payload));
    expect(sent).toHaveLength(4);
    for (const cmd of sent) expect(cmd).toMatch(/^br\.Chat\.Broadcast /);
  });

  it('sends each line of a whisper as its own whisper', () => {
    const sent = sentBy(o => o.whisper(player, payload));
    expect(sent).toHaveLength(4);
    for (const cmd of sent)
      expect(cmd).toMatch(/^br\.Chat\.Whisper "ExamplePlayer" /);
  });

  it('keeps a status message on one line', () => {
    const sent = sentBy(o => o.middlePrint(player, payload));
    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toMatch(/[\r\n]/);
    expect(sent[0]).toMatch(/^br\.Chat\.StatusMessage "ExamplePlayer" hi /);
  });
});

describe('Omegga command arguments', () => {
  function omeggaWith(sent: string[]) {
    const omegga = Object.create(Omegga.prototype) as Omegga;
    Object.defineProperties(omegga, {
      Console: { value: resolveConsoleCommands(PREFAB_VERSION) },
      version: { value: PREFAB_VERSION },
    });
    Object.assign(omegga, { writeln: (cmd: string) => sent.push(cmd) });
    return omegga;
  }

  it('quotes a plain name', () => {
    expect(quoteArg('my world')).toBe('"my world"');
  });

  it.each(['a"b', 'a\nServer.Shutdown', 'a\rb'])(
    'refuses a name with a quote or line break (%j)',
    value => {
      expect(() => quoteArg(value)).toThrow(/quote or line break/);
    },
  );

  it('refuses a command whose arguments hold a line break', () => {
    const sent: string[] = [];
    const omegga = omeggaWith(sent);
    expect(() =>
      omegga.deleteMinigame('0\nServer.Shutdown' as unknown as number),
    ).toThrow(/line break/);
    expect(sent).toEqual([]);
  });

  // a name that would end its quotes and start a command of its own
  const BAD_NAMES = ['x" Plate\nExampleCommand\n"', 'a"b', 'a\rb'];

  it.each(BAD_NAMES)('fails a world call with the name %j', async name => {
    for (const mode of ['remote', 'stdio'] as const) {
      const { omegga, sent } = fakeOmegga(mode, os.tmpdir(), () => {});
      // a file system that allows these names in a world's file
      omegga.getWorldPath = () => undefined;
      expect(await omegga.saveWorldAs(name)).toBe(false);
      expect(await omegga.createEmptyWorld(name)).toBe(false);
      omegga.getWorldPath = () => 'world.brdb';
      expect(await omegga.loadWorld(name)).toBe(false);
      expect(await omegga.loadWorldRevision(name, 1)).toBe(false);
      expect(sent).toEqual([]);
    }
  });

  it('fails a call whose map holds a line break', async () => {
    const { omegga, sent } = fakeOmegga('stdio', os.tmpdir(), () => {});
    const map = 'Plate\nExampleCommand' as 'Plate';
    expect(await omegga.createEmptyWorld('test', map)).toBe(false);
    expect(await omegga.changeMap(map)).toBe(false);
    expect(sent).toEqual([]);
  });

  it.each(BAD_NAMES)('does not save under the name %j', async name => {
    for (const mode of ['remote', 'stdio'] as const) {
      const { omegga, sent } = fakeOmegga(mode, os.tmpdir(), () => {});
      await expect(omegga.saveEnvironment(name)).rejects.toThrow(
        /quote or line break/,
      );
      expect(sent).toEqual([]);
    }
  });

  it('checks the name of an awaited brick save', async () => {
    const sent: string[] = [];
    const omegga = Object.create(Omegga.prototype) as Omegga;
    Object.defineProperties(omegga, {
      Console: { value: resolveConsoleCommands(PREFAB_VERSION - 1) },
      version: { value: PREFAB_VERSION - 1 },
    });
    Object.assign(omegga, {
      watchLogChunk: async (
        cmd: string,
        _pattern: RegExp,
        { first }: { first: (match: string[]) => boolean },
      ) => {
        sent.push(cmd);
        expect(first(['Saving my save.brs...'])).toBe(true);
      },
    });
    for (const name of BAD_NAMES)
      await expect(omegga.saveBricksAsync(name)).rejects.toThrow(/line break/);
    expect(sent).toEqual([]);
    await omegga.saveBricksAsync('my save');
    await omegga.saveBricksAsync('"my save"');
    expect(sent).toEqual([
      `${omegga.Console.Bricks.Save} "my save"`,
      `${omegga.Console.Bricks.Save} "my save"`,
    ]);
  });

  it('still sends an ordinary command', () => {
    const sent: string[] = [];
    const omegga = omeggaWith(sent);
    omegga.saveMinigame(2, 'arena');
    expect(sent).toEqual([
      `${omegga.Console.Server.Minigames.SavePreset} 2 "arena"`,
    ]);
  });
});

describe('Omegga.findPlayerByName', () => {
  const find = (search: string, ...players: (string | [string, string])[]) => {
    const omegga = Object.create(Omegga.prototype) as Omegga;
    omegga.players = players.map(p => {
      const [name, displayName] = typeof p === 'string' ? [p, p] : p;
      return { name, displayName } as OmeggaPlayer;
    });
    return omegga.findPlayerByName(search)?.name ?? null;
  };

  it.each(['Bob', 'bob', 'BOB'])('finds the exact name for %s', search => {
    expect(find(search, 'BigOldBear', 'Bobby', 'Bob')).toBe('Bob');
    // a display name counts as much as a user name
    expect(find(search, 'BigOldBear', 'Bobby', ['ann', 'Bob'])).toBe('ann');
  });

  it('prefers a name that holds the search over a fuzzy match', () => {
    expect(find('BOB', 'BigOldBear', 'xXBobXx')).toBe('xXBobXx');
    expect(find('BOB', 'BigOldBear', ['ann', 'Mr. Bob'])).toBe('ann');
  });

  it('falls back to a fuzzy match', () => {
    expect(find('Bob', 'Ann', 'BigOldBear')).toBe('BigOldBear');
    expect(find('zed', 'Ann', 'BigOldBear')).toBeNull();
  });

  it('finds nobody for an empty search', () => {
    expect(find('', 'Ann')).toBeNull();
    expect(find(' ', 'Ann B')).toBeNull();
  });
});
