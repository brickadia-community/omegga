import { describe, expect, it } from 'vitest';
import { type ConsoleResult } from '@/plugin';
import { type CapturedOutput } from '@brickadia/remoteTransport';
import { PREFAB_VERSION, resolveConsoleCommands } from './commands';
import LogWrangler from './logWrangler';
import Player from './player';
import type Omegga from './server';

const ID = '00000000-0000-4000-8000-000000000001';
const LEVEL = '/Game/Maps/Plate/Plate.Plate:PersistentLevel';
const CONTROLLER = 'BP_PlayerController_C_2147482431';
const STATE = 'BP_PlayerState_C_2147482378';
const PAWN = 'BP_FigureV2_C_2147482212';
const PREFIX = '[2026.11.26-21.32.58:497][321]';

// what the game logs for each command, as the remote console gives it
const OUTPUT: Record<string, string[]> = {
  [`br.Server.Players.PrintLeaderboardValue "test_player" 0`]: [
    `LogConsoleCommands: ${ID} leaderboard value 0 = 42`,
  ],
  [`br.Server.Players.PrintLeaderboardValue "test_player" "Kills"`]: [
    `LogConsoleCommands: ${ID} leaderboard value Kills = -3`,
  ],
  [`GetAll BP_PlayerController_C Pawn Name=${CONTROLLER}`]: [
    `0) BP_PlayerController_C ${LEVEL}.${CONTROLLER}.Pawn = BP_FigureV2_C'${LEVEL}.${PAWN}'`,
  ],
  [`GetAll SceneComponent RelativeLocation Name=CollisionCylinder Outer=${PAWN}`]:
    [
      `0) CapsuleComponent ${LEVEL}.${PAWN}.CollisionCylinder.RelativeLocation = (X=1.5,Y=-20,Z=25.15)`,
    ],
  'GetAll BRPlayerState ColorSelectionState': [
    `0) BP_PlayerState_C ${LEVEL}.BP_PlayerState_C_1.ColorSelectionState = (SelectedColor=(B=1,G=2,R=3,A=255),MaterialIndex=0,MaterialAlpha=5)`,
    `1) BP_PlayerState_C ${LEVEL}.${STATE}.ColorSelectionState = (SelectedColor=(B=6,G=73,R=246,A=255),MaterialIndex=3,MaterialAlpha=5)`,
  ],
};

/**
 * An omegga whose game logs OUTPUT for each command: tagged to the command
 * with the remote console, or on stdout after a writeln with stdio.
 */
function fakeOmegga(consoleMode: 'remote' | 'stdio') {
  const sent: string[] = [];
  const answer = (cmd: string) => ({
    status: 0 as const,
    value: '',
    lines: OUTPUT[cmd] ?? [],
  });
  const omegga = {
    consoleMode,
    version: PREFAB_VERSION,
    Console: resolveConsoleCommands(PREFAB_VERSION),
    writeln(cmd: string) {
      sent.push('writeln ' + cmd);
      for (const line of OUTPUT[cmd] ?? [])
        setTimeout(() => wrangler.callback(PREFIX + line), 1);
    },
    async execCapture(cmd: string): Promise<CapturedOutput> {
      sent.push(cmd);
      return answer(cmd);
    },
    async execCommand(cmd: string): Promise<ConsoleResult> {
      sent.push(cmd);
      return { ...answer(cmd), status: 'ok' };
    },
    getPlayer: (name: string) => (name === 'test_player' ? player : null),
  };
  const wrangler = new LogWrangler(omegga as unknown as Omegga);
  Object.assign(omegga, {
    addWatcher: wrangler.addWatcher,
    watchLogChunk: wrangler.watchLogChunk,
  });
  const player = new Player(
    omegga as unknown as Omegga,
    'test_player',
    'test_player',
    ID,
    CONTROLLER,
    STATE,
  );
  return { omegga: omegga as unknown as Omegga, player, sent };
}

describe('Player getters with the remote console', () => {
  it('read the output of their own command', async () => {
    const { omegga, player, sent } = fakeOmegga('remote');
    expect(await Player.getScore(omegga, 'test_player', 0)).toBe(42);
    expect(await Player.getLeaderboard(omegga, 'test_player', 'Kills')).toBe(
      -3,
    );
    expect(await player.getPosition()).toEqual([1.5, -20, 25.15]);
    expect(await player.getPaint()).toEqual({
      materialIndex: '3',
      materialAlpha: '5',
      material: expect.any(String),
      color: [246, 73, 6],
    });
    // nothing went through the plain console
    expect(sent.filter(s => s.startsWith('writeln'))).toEqual([]);
  });

  it('answer at once when the output has no match', async () => {
    const { omegga } = fakeOmegga('remote');
    const started = Date.now();
    expect(
      await Player.getLeaderboard(omegga, 'test_player', 'Deaths'),
    ).toBeNull();
    await expect(Player.getScore(omegga, 'test_player', 1)).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(500);
  });
});

describe('Player getters with the stdio console', () => {
  it('write the command and watch the log', async () => {
    const { omegga, player, sent } = fakeOmegga('stdio');
    expect(await Player.getScore(omegga, 'test_player', 0)).toBe(42);
    expect(await player.getPosition()).toEqual([1.5, -20, 25.15]);
    expect(sent).toEqual([
      `writeln br.Server.Players.PrintLeaderboardValue "test_player" 0`,
      `writeln GetAll BP_PlayerController_C Pawn Name=${CONTROLLER}`,
      `writeln GetAll SceneComponent RelativeLocation Name=CollisionCylinder Outer=${PAWN}`,
    ]);
  });
});

describe('Player console arguments', () => {
  it.each(['a"b', 'Kills\nExampleCommand', 'a\rb'])(
    'refuses the leaderboard key %j',
    async key => {
      for (const mode of ['remote', 'stdio'] as const) {
        const { player, sent } = fakeOmegga(mode);
        expect(() => player.setLeaderboard(key, 1)).toThrow(/line break/);
        expect(await player.getLeaderboard(key)).toBeNull();
        expect(sent).toEqual([]);
      }
    },
  );

  it('refuses a value that holds a line break', () => {
    const { player, sent } = fakeOmegga('stdio');
    const value = '1\nExampleCommand';
    expect(() => player.giveItem(value as 'Weapon_Bow')).toThrow(/line break/);
    expect(() => player.setTeam(value as unknown as number)).toThrow(
      /line break/,
    );
    expect(sent).toEqual([]);
  });
});
