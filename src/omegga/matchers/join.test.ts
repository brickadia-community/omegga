import EventEmitter from 'node:events';
import { describe, expect, it } from 'vitest';
import { GENERIC_LINE_REGEX } from '../logLine';
import type Player from '../player';
import type Omegga from '../server';
import join from './join';

const ID = 'aaaaaaaa-0000-4000-8000-000000000001';
const HANDLE = 'bbbbbbbb-0000-4000-8000-000000000002';
const STATE = 'BP_PlayerState_C_2147482378';
const CONTROLLER = 'BP_PlayerController_C_2147482379';

// a join as a live server logs it (one frame), with a line from another
// subsystem in the middle
const JOIN_BLOCK = [
  'LogNet: Join request: /Game/Maps/MainMenu/MainMenu?InviteCode=abcd-1234?SplitscreenCount=1',
  'LogServerList: Auth payload valid. Result:',
  'LogServerList: UserName: test_player',
  'LogServerList: DisplayName: Test Player',
  `LogServerList: UserId: ${ID}`,
  `LogServerList: HandleId: ${HANDLE}`,
  'LogChat: Test Player joined the game. ',
  'LogNet: Join succeeded: Test Player',
];

// the answers to the GetAll commands the matcher sends
const STATE_LINE = `0) BP_PlayerState_C /Game/Maps/Plate/Plate.Plate:PersistentLevel.${STATE}.UserName = test_player`;
const OWNER_LINE = `0) BP_PlayerState_C /Game/Maps/Plate/Plate.Plate:PersistentLevel.${STATE}.Owner = BP_PlayerController_C'/Game/Maps/Plate/Plate.Plate:PersistentLevel.${CONTROLLER}'`;

/** stdout puts `[date][frame]` in front of each line; the remote console doesn't */
const stdout = (line: string, frame = 322) =>
  `[2026.08.14-21.31.24:260][${frame}]${line}`;

function run(lines: string[]) {
  const omegga = new EventEmitter() as unknown as Omegga;
  const written: string[] = [];
  Object.assign(omegga, {
    players: [],
    writeln: (cmd: string) => written.push(cmd),
  });
  const matcher = join(omegga);
  const joined: Player[] = [];
  for (const line of lines) {
    const match = matcher.pattern(line, line.match(GENERIC_LINE_REGEX));
    if (match) joined.push(match);
  }
  return { joined, written };
}

describe('the join matcher', () => {
  for (const [name, format] of [
    ['with the [date][counter] prefix', stdout],
    ['without a prefix (remote console)', (l: string) => l],
  ] as const) {
    it(`finds the player ${name}`, () => {
      const { joined, written } = run(
        [...JOIN_BLOCK, STATE_LINE, OWNER_LINE].map(l => format(l)),
      );
      expect(written).toEqual([
        'GetAll BRPlayerState UserName',
        `GetAll BRPlayerState Owner Name=${STATE}`,
      ]);
      expect(joined).toHaveLength(1);
      expect(joined[0]).toMatchObject({
        name: 'test_player',
        displayName: 'Test Player',
        id: ID,
        controller: CONTROLLER,
        state: STATE,
      });
    });
  }

  it('keeps two joins apart without a frame counter', () => {
    const other = JOIN_BLOCK.map(l =>
      l
        .replace(/Test Player/g, 'Other Player')
        .replace('UserName: test_player', 'UserName: other_player')
        .replace(ID, '11111111-2222-3333-4444-555555555555'),
    );
    // both auth blocks are logged before either join succeeds
    const lines = [
      ...JOIN_BLOCK.slice(0, 6),
      ...other.slice(0, 6),
      JOIN_BLOCK[7],
      other[7],
    ];
    const { written } = run(lines);
    expect(written).toEqual([
      'GetAll BRPlayerState UserName',
      'GetAll BRPlayerState UserName',
    ]);
  });

  it('starts a new block when a field repeats without the header', () => {
    const { written } = run(
      [
        'LogServerList: UserName: a',
        'LogServerList: DisplayName: A',
        `LogServerList: UserId: ${ID}`,
        'LogServerList: UserName: b',
        'LogServerList: DisplayName: B',
        'LogNet: Join succeeded: A',
        'LogNet: Join succeeded: B',
      ].map(l => stdout(l)),
    );
    // b never logged a UserId, so only a joins
    expect(written).toEqual(['GetAll BRPlayerState UserName']);
  });
  describe('the one-line auth format of newer builds', () => {
    const line = (displayName: string) =>
      `LogGameMode: Auth payload valid: user test_player (${displayName}), id ${ID}, handle ${HANDLE}.`;
    const joinLines = (displayName: string) => [
      'LogNet: Join request: /Game/Maps/ServerEntry/ServerEntry?SplitscreenCount=1',
      line(displayName),
      `LogChat: ${displayName} joined the game. `,
      `LogNet: Join succeeded: ${displayName}`,
      STATE_LINE,
      OWNER_LINE,
    ];

    for (const [name, format] of [
      ['with the [date][counter] prefix', stdout],
      ['without a prefix (remote console)', (l: string) => l],
    ] as const) {
      it(`finds the player ${name}`, () => {
        const { joined, written } = run(
          joinLines('Test Player').map(l => format(l)),
        );
        expect(written).toEqual([
          'GetAll BRPlayerState UserName',
          `GetAll BRPlayerState Owner Name=${STATE}`,
        ]);
        expect(joined).toHaveLength(1);
        expect(joined[0]).toMatchObject({
          name: 'test_player',
          displayName: 'Test Player',
          id: ID,
          controller: CONTROLLER,
          state: STATE,
        });
      });
    }

    it('reads a display name with parentheses in it', () => {
      const { joined } = run(
        joinLines('Test (Player), id x').map(l => stdout(l)),
      );
      expect(joined).toHaveLength(1);
      expect(joined[0]).toMatchObject({
        name: 'test_player',
        displayName: 'Test (Player), id x',
        id: ID,
      });
    });

    for (const [what, userName, displayName] of [
      ['a user name with a space', 'Test User', 'Test User'],
      ['a user name with parentheses', 'TestUser (Long Na', 'Tester'],
      ['both names with parentheses', 'Test (User)', 'Test (Player)'],
    ] as const) {
      it(`reads ${what}`, () => {
        const lines = [
          `LogGameMode: Auth payload valid: user ${userName} (${displayName}), id ${ID}, handle ${HANDLE}.`,
          `LogNet: Join succeeded: ${displayName}`,
          STATE_LINE.replace('= test_player', `= ${userName}`),
          OWNER_LINE,
        ];
        const { joined, written } = run(lines.map(l => stdout(l)));
        expect(written).toEqual([
          'GetAll BRPlayerState UserName',
          `GetAll BRPlayerState Owner Name=${STATE}`,
        ]);
        expect(joined).toHaveLength(1);
        expect(joined[0]).toMatchObject({
          name: userName,
          displayName,
          id: ID,
          controller: CONTROLLER,
        });
      });
    }

    it('waits for the join of the display name the line ends with', () => {
      const { joined, written } = run(
        [
          `LogGameMode: Auth payload valid: user TestUser (Long Na (Tester), id ${ID}, handle ${HANDLE}.`,
          'LogNet: Join succeeded: Long Na',
        ].map(l => stdout(l)),
      );
      expect(joined).toHaveLength(0);
      expect(written).toEqual([]);
    });

    it('ignores the line from any other category', () => {
      const forged = joinLines('Test Player').map(l =>
        l.startsWith('LogGameMode: ') ? l.replace('LogGameMode', 'LogChat') : l,
      );
      const { joined, written } = run(forged.map(l => stdout(l)));
      expect(joined).toHaveLength(0);
      expect(written).toEqual([]);
    });
  });
});
