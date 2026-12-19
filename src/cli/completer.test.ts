import { type ConsoleCompletions } from '@/plugin';
import { describe, expect, it } from 'vitest';
import {
  commonPrefix,
  type CompletionSource,
  formatColumns,
  pickCompletion,
  TerminalCompleter,
} from './completer';

const STATUS_HELP = 'Prints the server status';

/** a console that knows a few commands, matched by words like the game */
const CONSOLE = [
  { name: 'br.Server.Status', value: '', help: STATUS_HELP },
  { name: 'br.Server.Stats', value: '', help: 'Prints stats' },
  { name: 'br.Chat.Broadcast', value: '', help: 'Sends a message' },
  { name: 'br.Server.MaxPlayers', value: '12', help: 'Player limit' },
];

function fakeQuery(text: string): ConsoleCompletions {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  const entries = CONSOLE.filter(e =>
    words.every(w => e.name.toLowerCase().includes(w)),
  );
  if (entries.length === 0) {
    // a command followed by arguments comes back alone
    const command = CONSOLE.find(
      e => e.name.toLowerCase() === words[0] && words.length > 1,
    );
    return {
      offset: 0,
      total: command ? 1 : 0,
      entries: command ? [command] : [],
    };
  }
  return { offset: 0, total: entries.length, entries };
}

const source = (
  overrides: Partial<CompletionSource> = {},
): CompletionSource => ({
  commands: () => ['help', 'cmds', 'stop', 'status', 'cmd', 'myplugin'],
  consoleAliases: ['cmd'],
  query: async text => fakeQuery(text),
  ...overrides,
});

describe('commonPrefix', () => {
  it('ignores case and keeps the first name casing', () => {
    expect(commonPrefix(['br.Server.Status', 'BR.server.stats'])).toBe(
      'br.Server.Stat',
    );
    expect(commonPrefix(['abc'])).toBe('abc');
    expect(commonPrefix(['abc', 'xyz'])).toBe('');
    expect(commonPrefix([])).toBe('');
  });
});

describe('pickCompletion', () => {
  it('replaces the text with the one match', () => {
    expect(pickCompletion('server status', ['br.Server.Status'])).toEqual({
      replacement: 'br.Server.Status',
      list: [],
    });
  });

  it('extends to a shared prefix that keeps every typed word', () => {
    expect(
      pickCompletion('server stat', ['br.Server.Status', 'br.Server.Stats']),
    ).toEqual({ replacement: 'br.Server.Stat', list: [] });
  });

  it('lists the matches when a shared prefix would drop a typed word', () => {
    const names = ['br.Server.Status', 'br.ServerStatus'];
    expect(pickCompletion('server stat', names)).toEqual({
      replacement: null,
      list: names,
    });
  });

  it('lists the matches once the prefix is typed', () => {
    const names = ['br.Server.Status', 'br.Server.Stats'];
    expect(pickCompletion('br.Server.Stat', names)).toEqual({
      replacement: null,
      list: names,
    });
  });

  it('fixes the case and still lists when nothing is added', () => {
    const names = ['br.Server.Status', 'br.Server.Stats'];
    expect(pickCompletion('br.server.stat', names)).toEqual({
      replacement: 'br.Server.Stat',
      list: names,
    });
  });
});

describe('formatColumns', () => {
  it('fills columns down then across within the width', () => {
    expect(formatColumns(['a', 'bb', 'c', 'd', 'e'], 8)).toEqual([
      'a   d',
      'bb  e',
      'c',
    ]);
  });

  it('keeps one column on a narrow terminal', () => {
    expect(formatColumns(['long-name', 'x'], 4)).toEqual(['long-name', 'x']);
  });
});

describe('TerminalCompleter', () => {
  it('completes terminal and plugin commands after a slash', async () => {
    const completer = new TerminalCompleter(source());
    expect(await completer.complete('/myp')).toMatchObject({
      completeOn: '/myp',
      replacement: '/myplugin',
    });
    expect(await completer.complete('/STO')).toMatchObject({
      replacement: '/stop',
      list: [],
    });
    // every alias is offered: the shared prefix first, then the list
    expect(await completer.complete('/cm')).toMatchObject({
      replacement: '/cmd',
      list: [],
    });
    expect(await completer.complete('/cmd')).toMatchObject({
      replacement: null,
      list: ['/cmd', '/cmds'],
    });
  });

  it('lists commands that share no longer prefix', async () => {
    const completer = new TerminalCompleter(
      source({ commands: () => ['stop', 'status', 'stop'] }),
    );
    expect(await completer.complete('/st')).toEqual({
      completeOn: '/st',
      replacement: null,
      list: ['/status', '/stop'],
      more: 0,
      help: null,
    });
  });

  it('completes nothing for chat or other commands with arguments', async () => {
    const completer = new TerminalCompleter(source());
    expect(await completer.complete('hello')).toMatchObject({
      replacement: null,
      list: [],
    });
    expect(await completer.complete('/kick some')).toMatchObject({
      replacement: null,
      list: [],
    });
  });

  it('asks the console for /cmd and completes the text after it', async () => {
    const queries: string[] = [];
    const completer = new TerminalCompleter(
      source({
        query: async text => {
          queries.push(text);
          return fakeQuery(text);
        },
      }),
    );
    expect(await completer.complete('/cmd chat broad')).toMatchObject({
      completeOn: 'chat broad',
      replacement: 'br.Chat.Broadcast',
    });
    expect(await completer.complete('/cmd server stat')).toMatchObject({
      completeOn: 'server stat',
      replacement: 'br.Server.Stat',
    });
    expect(queries).toEqual(['chat broad', 'server stat']);
  });

  it('counts the matches the console left out', async () => {
    const completer = new TerminalCompleter(
      source({
        query: async () => ({
          offset: 0,
          total: 250,
          entries: [
            { name: 'a.One', value: '', help: '' },
            { name: 'b.Two', value: '', help: '' },
          ],
        }),
      }),
    );
    expect(await completer.complete('/cmd o')).toMatchObject({
      list: ['a.One', 'b.Two'],
      more: 248,
    });
  });

  it('shows a typed command its help once', async () => {
    const completer = new TerminalCompleter(source());
    expect(await completer.complete('/cmd br.Server.Status ')).toMatchObject({
      replacement: null,
      list: [],
      help: { name: 'br.Server.Status', value: '', text: STATUS_HELP },
    });
    // the console returns the command alone once arguments follow
    expect(await completer.complete('/cmd br.Server.Status 1')).toMatchObject({
      help: null,
      list: [],
    });

    expect(
      await completer.complete('/cmd br.Server.MaxPlayers '),
    ).toMatchObject({
      help: { name: 'br.Server.MaxPlayers', value: '12' },
    });

    // a new line shows it again
    completer.reset();
    expect(
      await completer.complete('/cmd br.Server.MaxPlayers 4'),
    ).toMatchObject({ help: { name: 'br.Server.MaxPlayers' } });
  });

  it('gives up on a slow or failed query', async () => {
    const slow = new TerminalCompleter(
      source({
        query: () => new Promise(() => undefined),
        timeout: 10,
      }),
    );
    const started = Date.now();
    expect(await slow.complete('/cmd server stat')).toMatchObject({
      replacement: null,
      list: [],
    });
    expect(Date.now() - started).toBeLessThan(1000);

    const failed = new TerminalCompleter(
      source({
        query: () => Promise.reject(new Error('no remote console')),
      }),
    );
    expect(await failed.complete('/cmd server stat')).toMatchObject({
      replacement: null,
    });
    // the slash commands do not need the console
    expect(await failed.complete('/myp')).toMatchObject({
      replacement: '/myplugin',
    });
  });

  it('does not query for an empty console command', async () => {
    let queried = false;
    const completer = new TerminalCompleter(
      source({
        query: async text => {
          queried = true;
          return fakeQuery(text);
        },
      }),
    );
    expect(await completer.complete('/cmd ')).toMatchObject({
      completeOn: '',
      replacement: null,
    });
    expect(queried).toBe(false);
  });
});
