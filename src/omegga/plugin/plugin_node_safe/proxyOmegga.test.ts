import { type OmeggaCore } from '@/plugin';
import { EA2_VERSION, PREFAB_VERSION } from '@omegga/commands';
import Omegga from '@omegga/server';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { injectOmeggaPrototypes, ProxyOmegga } from './proxyOmegga';

const ID = '00000000-0000-4000-8000-000000000001';
const REGION = {
  center: [0, 0, 0] as [number, number, number],
  extent: [10, 10, 10] as [number, number, number],
};
const SAVE = { bricks: [{ position: [0, 0, 6], size: [5, 5, 6] }] };

/** the console command a call writes, or null for one that writes none */
type Call = { args: unknown[]; sends: RegExp | null };

// every method a safe plugin borrows from Omegga; the type makes a new one
// without an entry here a type error
const CALLS: Record<keyof Required<OmeggaCore>, Call> = {
  broadcast: { args: ['hi'], sends: /Chat\.Broadcast hi$/ },
  whisper: { args: ['Ann', 'hi'], sends: /Chat\.Whisper "Ann" hi$/ },
  middlePrint: { args: ['Ann', 'hi'], sends: /StatusMessage "Ann" hi$/ },
  getPlayer: { args: ['Ann'], sends: null },
  getPlayers: { args: [], sends: null },
  findPlayerByName: { args: ['ann'], sends: null },
  getHostId: { args: [], sends: null },
  clearBricks: { args: [{ id: ID }], sends: /Bricks\.Clear / },
  clearRegion: { args: [REGION], sends: /ClearRegion / },
  clearAllBricks: { args: [], sends: /ClearAll/ },
  loadBricks: { args: ['save'], sends: /Bricks\.Load "save"/ },
  loadBricksOnPlayer: {
    args: ['save', 'Ann'],
    sends: /LoadTemplate "save" .*"Ann"$/,
  },
  saveBricks: { args: ['save'], sends: /Bricks\.Save "save"$/ },
  saveBricksAsync: { args: ['save'], sends: /Bricks\.Save "save"$/ },
  getSavePath: { args: ['save'], sends: null },
  getSaves: { args: [], sends: null },
  getWorldPath: { args: ['world'], sends: null },
  getWorlds: { args: [], sends: null },
  getPrefabs: { args: [], sends: null },
  getPrefabPath: { args: ['prefab'], sends: null },
  loadPrefab: { args: ['prefab'], sends: /Prefab\.Load "prefab"/ },
  loadPrefabOnPlayer: {
    args: ['prefab', ID],
    sends: /GiveToPlayer "prefab"/,
  },
  savePrefab: { args: ['prefab'], sends: /SaveRegion "prefab"/ },
  savePrefabAsync: { args: ['prefab'], sends: /SaveRegion "prefab"/ },
  givePrefabToPlayer: {
    args: ['prefab', ID],
    sends: /GiveToPlayer "prefab"/,
  },
  getWorldRevisions: { args: ['missing'], sends: null },
  loadWorld: { args: ['world'], sends: /World\.Load "world"$/ },
  loadWorldRevision: {
    args: ['world', 1],
    sends: /World\.LoadRevision "world" 1$/,
  },
  saveWorldAs: { args: ['new'], sends: /World\.SaveAs "new"$/ },
  saveWorld: { args: [], sends: /World\.Save 0$/ },
  createEmptyWorld: { args: ['new'], sends: /CreateEmpty "new" Plate$/ },
  writeSaveData: { args: ['save', SAVE], sends: null },
  readSaveData: { args: ['missing'], sends: null },
  loadSaveData: { args: [SAVE], sends: /(Prefab|Bricks)\.Load "/ },
  loadSaveDataOnPlayer: {
    args: [SAVE, 'Ann'],
    sends: /(GiveToPlayer|LoadTemplate) "/,
  },
  getSaveData: { args: [], sends: /(SaveRegion|Bricks\.Save) "/ },
  getRoleSetup: { args: [], sends: null },
  getRoleAssignments: { args: [], sends: null },
  getBanList: { args: [], sends: null },
  getNameCache: { args: [], sends: null },
  changeMap: { args: ['Plate'], sends: /^ServerTravel / },
  saveMinigame: { args: [0, 'game'], sends: /SavePreset 0 "game"$/ },
  deleteMinigame: { args: [0], sends: /Delete 0$/ },
  resetMinigame: { args: [0], sends: /Reset 0$/ },
  nextRoundMinigame: { args: [0], sends: /NextRound 0$/ },
  loadMinigame: { args: ['game'], sends: /LoadPreset "game"/ },
  getMinigamePresets: { args: [], sends: null },
  resetEnvironment: { args: [], sends: /Environment\.Reset$/ },
  saveEnvironment: { args: ['env'], sends: /SavePreset "env"$/ },
  readEnvironmentData: { args: ['env'], sends: null },
  getEnvironmentData: { args: [], sends: /SavePreset "/ },
  loadEnvironment: { args: ['env'], sends: /LoadPreset env$/ },
  loadEnvironmentData: { args: [{ data: {} }], sends: /LoadPreset / },
  getEnvironmentPresets: { args: [], sends: null },
};

// methods whose console command is gone from the newer game
const LEGACY_ONLY = new Set<string>([
  'loadBricks',
  'loadBricksOnPlayer',
  'saveBricks',
  'saveBricksAsync',
]);

describe('ProxyOmegga', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'omegga-proxy-'));
    for (const sub of ['Builds', 'Worlds', 'Prefabs', 'Server'])
      mkdirSync(path.join(dir, sub));
    mkdirSync(path.join(dir, 'Presets', 'Environment'), { recursive: true });
    writeFileSync(path.join(dir, 'Worlds', 'world.brdb'), '');
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    rmSync(dir, { recursive: true, force: true });
  });

  function makeProxy(version: number) {
    class Proxy extends ProxyOmegga {}
    injectOmeggaPrototypes(Proxy, Omegga);
    const sent: string[] = [];
    const omegga = new Proxy(
      line => sent.push(line),
      async () => {
        throw new Error('no remote console');
      },
    );
    omegga.emit('bootstrap', {
      host: { id: ID, name: 'Ann' },
      version,
      savePath: path.join(dir, 'Builds'),
      worldPath: path.join(dir, 'Worlds'),
      prefabPath: path.join(dir, 'Prefabs'),
      presetPath: path.join(dir, 'Presets'),
      configPath: path.join(dir, 'Server'),
      started: true,
      starting: false,
      stopping: false,
      consoleMode: 'stdio',
    });
    omegga.emit('plugin:players:raw', [['Ann', 'Ann', ID, 'c_1', 's_1']]);
    return { omegga, sent };
  }

  for (const [game, version] of [
    ['newer', PREFAB_VERSION],
    ['older', EA2_VERSION - 1],
  ] as const) {
    it.each(Object.entries(CALLS))(
      `runs the borrowed %s on the ${game} game`,
      async (name, { args, sends }) => {
        const { omegga, sent } = makeProxy(version);
        const method = (
          omegga as unknown as Record<string, (...args: unknown[]) => unknown>
        )[name];

        // the game never answers here, so some calls end in a timeout or a
        // missing file; only code the proxy can't run is a failure
        let error: unknown;
        const call = (async () => method.apply(omegga, args))().catch(e => {
          error = e;
        });
        await vi.advanceTimersByTimeAsync(60_000);
        await call;
        expect(error).not.toBeInstanceOf(TypeError);
        expect(String(error)).not.toMatch(/not properly borrowed/);

        if (!sends || (version >= PREFAB_VERSION && LEGACY_ONLY.has(name)))
          expect(sent).toEqual([]);
        else expect(sent).toEqual([expect.stringMatching(sends)]);
      },
    );
  }
});
