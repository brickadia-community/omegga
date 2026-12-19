/*
The wrapper combines the things looking at or waiting for logs with the actual server logs
*/

import Omegga from './server';

import {
  type IMatcher,
  type IWatcher,
  type LogLineInfo,
  type LogWrangling,
  type OmeggaLike,
} from '@/plugin';
import Logger from '@/logger';
import { AnswerStatus } from '@brickadia/remoteConsole';
import { type CapturedOutput } from '@brickadia/remoteTransport';
import { parseLogLine } from './logLine';

// the most a remote watchLogChunk waits for its command's answer. The answer
// is exact, so this only matters when the game thread is busy or hung
const MIN_CAPTURE_TIMEOUT = 10_000;

/** run a watcher pattern on one line, as handleLog does */
function matchLine<T>(
  pattern: IWatcher<T>['pattern'],
  line: string,
  info?: LogLineInfo,
) {
  return (
    pattern instanceof RegExp
      ? line.match(pattern)
      : pattern(line, parseLogLine(line, info), info)
  ) as T | null | undefined;
}

/** a command's lines, each with where it came from */
const outputLines = ({
  lines,
  lineInfo,
}: {
  lines: string[];
  lineInfo?: LogLineInfo[];
}) => lines.map((line, i) => ({ line, info: lineInfo?.[i] }));

/** a command's answer, or null when it takes longer than `ms` */
async function answerWithin<T>(
  answer: Promise<T>,
  ms: number,
): Promise<T | null> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      answer,
      new Promise<null>(resolve => {
        timer = setTimeout(() => resolve(null), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Run a command and resolve the first line `pattern` matches, like
 * `addWatcher` with an `exec` that writes the command. Rejects when nothing
 * matches within `timeoutDelay`.
 *
 * With the remote console only the lines the command logged are matched, so
 * it rejects as soon as the command answers without a match. Use it for
 * commands that log their output before they answer, like `GetAll`.
 */
export async function watchCommand<T = RegExpMatchArray>(
  omegga: Pick<
    OmeggaLike,
    'consoleMode' | 'execCommand' | 'addWatcher' | 'writeln'
  >,
  cmd: string,
  pattern: IWatcher<T>['pattern'],
  { timeoutDelay = 50 }: { timeoutDelay?: number } = {},
): Promise<T[]> {
  if (omegga.consoleMode !== 'remote')
    return omegga.addWatcher<T>(pattern, {
      exec: () => omegga.writeln(cmd),
      timeoutDelay,
    });

  const output = await answerWithin(
    omegga.execCommand(cmd),
    Math.max(timeoutDelay, MIN_CAPTURE_TIMEOUT),
  );
  if (!output) throw new Error(`no answer to ${cmd}`);
  for (const { line, info } of outputLines(output)) {
    const match = matchLine(pattern, line, info);
    if (match) return [match];
  }
  throw new Error(`no output of ${cmd} matched`);
}

/**
 * Run a command whose result is logged after it answers, like a world save,
 * and resolve the first line `pattern` matches. Rejects when nothing matches
 * within `timeoutDelay`.
 *
 * With the remote console the answer can settle it sooner: a failed answer
 * resolves with no match, and a match among the lines the command logged
 * (an error it reported right away) resolves at once.
 */
export async function watchCommandResult<T = RegExpMatchArray>(
  omegga: Pick<
    OmeggaLike,
    'consoleMode' | 'execCommand' | 'addWatcher' | 'writeln'
  >,
  cmd: string,
  pattern: IWatcher<T>['pattern'],
  { timeoutDelay = 50 }: { timeoutDelay?: number } = {},
): Promise<T[]> {
  if (omegga.consoleMode !== 'remote')
    return omegga.addWatcher<T>(pattern, {
      exec: () => omegga.writeln(cmd),
      timeoutDelay,
    });

  // the result is not tagged with the command, so the log is watched too
  let settled = false;
  const watched = omegga.addWatcher<T>(
    (line, _match, info) =>
      settled ? undefined : matchLine(pattern, line, info),
    { timeoutDelay },
  );
  // a watcher settled by the answer still times out later
  watched.catch(() => {});

  const answered = omegga.execCommand(cmd).then(
    (output): T[] | null => {
      if (output.status !== 'ok') {
        Logger.verbose('Command', cmd, 'failed:', output.status, output.value);
        return [];
      }
      for (const { line, info } of outputLines(output)) {
        const match = matchLine(pattern, line, info);
        if (match) return [match];
      }
      return null;
    },
    (err: Error): T[] => {
      Logger.verbose('Command', cmd, 'failed:', err.message);
      return [];
    },
  );

  const result = await Promise.race([watched, answered]);
  if (result) {
    settled = true;
    return result;
  }
  return watched;
}

/** whether a match starts a log chunk, for watchLogChunk's `first` option */
function isFirstMatch<T>(
  first: 'index' | ((match: T) => boolean) | undefined,
  match: T,
) {
  // without a first parameter, it doesn't matter
  if (!first) return true;
  // if it's a function, use that function to match
  if (typeof first === 'function') return first(match);
  // if it's 'index', use the index capture group
  return (
    first === 'index' &&
    typeof match === 'object' &&
    match !== null &&
    'groups' in match &&
    (match as unknown as RegExpMatchArray).groups?.index === '0'
  );
}

class LogWrangler implements LogWrangling {
  // list of patterns and callbacks watching the brickadia logs in general
  #matchers: IMatcher<unknown>[] = [];

  // list of patterns and promises waiting for specific console logs
  #watchers: IWatcher<unknown>[] = [];

  exec: (cmd: string) => void;
  /** run a command and collect its output, with the remote console */
  execCapture: (cmd: string) => Promise<CapturedOutput>;
  getPlayer: Omegga['getPlayer'];
  getVersion: () => number;
  omegga: Omegga;
  callback: LogWrangler['handleLog'];

  constructor(omegga: Omegga) {
    // passthru functions
    this.exec = cmd => omegga.writeln(cmd);
    this.execCapture = cmd => omegga.execCapture(cmd);
    this.getPlayer = (arg: string) => omegga.getPlayer(arg);
    this.getVersion = () => omegga.version;

    // callback reads in new lines
    this.callback = this.handleLog.bind(this);

    this.addMatcher = this.addMatcher.bind(this);
    this.addWatcher = this.addWatcher.bind(this);
    this.watchLogArray = this.watchLogArray.bind(this);
    this.watchLogChunk = this.watchLogChunk.bind(this);
    this.omegga = omegga;
  }

  // add a new matcher to listen in on the logs
  // pattern is regex or a function that returns a match
  // callback is a function that receives the result of the pattern
  // returns a deregister function
  addMatcher<T>(
    pattern: IMatcher<T>['pattern'],
    callback: IMatcher<T>['callback'],
  ) {
    if (
      (typeof pattern !== 'function' && !(pattern instanceof RegExp)) ||
      typeof callback !== 'function'
    )
      return undefined;

    // create the matcher from the callback and pattern, add it to the matchers
    const matcher = { pattern, callback } as IMatcher<T>;
    this.#matchers.push(matcher);

    // return a function to remove this matcher from the list of matchers
    return () => {
      const index = this.#matchers.indexOf(matcher);
      if (index > -1) this.#matchers.splice(index, 1);
    };
  }

  // wait for stdout to match this regex or matcher fn, returns the match or times out
  // pattern is regex or a function that returns a match
  // if bundle is set to true, it returns all matches after the timeout ends rather than resolving (can't be used with delay 0)
  // exec is a function run after adding the watcher
  // debounce (used with bundle) waits extra time after each match before timing out
  // afterMatchDelay (used with debounce) indicates to run a new timeout after the first match
  // last (used with bundle) is a function run on the match. when it returns true, the watcher resolves early
  // returns a promise, rejects after timeout ends
  addWatcher<T = RegExpMatchArray>(
    pattern: IWatcher<T>['pattern'],
    {
      timeoutDelay = 50,
      bundle = false,
      debounce = false,
      afterMatchDelay = 0,
      last,
      exec,
    }: {
      timeoutDelay?: number;
      bundle?: boolean;
      debounce?: boolean;
      afterMatchDelay?: number;
      last?: IWatcher<T>['last'];
      exec?: () => void;
    } = {},
  ): Promise<T[]> {
    if (typeof pattern !== 'function' && !(pattern instanceof RegExp))
      throw new Error('addWatcher pattern must be a function or RegExp');

    return new Promise((resolve, reject) => {
      // create the watcher
      const watcher = {
        pattern,
        bundle,
        debounce,
        timeoutDelay,
        afterMatchDelay,
        last,
        matches: [],
      } as Partial<IWatcher<T>>;

      watcher.resolve = (...args) => {
        clearTimeout(watcher.timeout);
        resolve(args);
      };

      // remove helper
      watcher.remove = () => {
        // watchers of different generic types share one heterogeneous list
        const index = this.#watchers.indexOf(watcher as IWatcher<unknown>);
        if (index > -1) {
          this.#watchers.splice(index, 1);
        }
      };

      // what the watcher dones when it completes
      watcher.done = () => {
        // remove the watcher if it exists
        watcher.remove?.();

        // if the bundle option is set to true, resolve on timeout end
        if (bundle) {
          // matches contains T[] when the pattern is a function, and
          // RegExpMatchArray[] (the default T) when it is a RegExp
          resolve((watcher.matches ?? []) as T[]);
        } else {
          Logger.verbose('Watcher', pattern.toString(), 'timed out');
          // reject the promise
          reject('timed out');
        }
      };

      // if the delay is non 0, kill the promise after some time
      if (timeoutDelay !== 0) {
        watcher.timeout = setTimeout(watcher.done, timeoutDelay);
      }

      this.#watchers.push(watcher as IWatcher<unknown>);
      exec?.();
    });
  }

  // match a group of console logs that have the same counter (ran on the same thread)
  // first is a function or 'index' for the index capture group that determines if this is match is the first log
  // last is a function that determines if this match is the last log (and can terminate early)
  // aftermatch delay is borrowed from addWatcher
  // with the remote console, the chunk comes from the lines the command logged instead
  watchLogChunk<T = RegExpMatchArray>(
    cmd: string,
    pattern: IWatcher<T>['pattern'],
    {
      first,
      last,
      afterMatchDelay = 10,
      timeoutDelay = 100,
    }: {
      first?: 'index' | ((match: T) => boolean);
      last?: IWatcher<T>['last'];
      afterMatchDelay?: number;
      timeoutDelay?: number;
    } = {},
  ): Promise<T[]> {
    if (this.omegga.consoleMode === 'remote')
      return this.#captureLogChunk(cmd, pattern, {
        first,
        last,
        timeoutDelay,
      });

    // we're focused on the counter part of this, the rest will be passed to the pattern matcher
    const logLineRegExp =
      /^\[(?<date>\d{4}\.\d\d.\d\d-\d\d.\d\d.\d\d:\d{3})\]\[\s*(?<counter>\d+)\](?<rest>.*)$/;

    // keep track of the current log line
    let currentCounter: number | string = -1;

    // create the
    return this.addWatcher<T>(
      (line: string, _match: RegExpMatchArray | null, info?: LogLineInfo) => {
        // a later line of a message is part of it, never a chunk line
        if (info?.continuation) return;
        const logLineMatch = line.match(logLineRegExp);
        if (!logLineMatch?.groups) return;

        // get the counter and rest of line from the log line match
        const { counter, rest } = logLineMatch.groups;

        // run the regular pattern matcher
        const match = matchLine(pattern, rest, info);

        // end the watcher early if there is no match and the match has started (log chunks are uninterrupted)
        // this usually means that two commands were run so quickly that the output occured on the same counter
        if (!match && currentCounter !== -1) {
          return '[OMEGGA_WATCHER_DONE]';
        }

        // ignore things that don't match
        if (!match) return;

        // determine if this is the first log in the chunk
        const isFirst = isFirstMatch(first, match as T);

        // assign counter if it's not set and it's the first, or no first function is set
        if (currentCounter === -1 && isFirst) {
          currentCounter = counter;
        }
        if (currentCounter === -1 && !isFirst) {
          return;
        }

        // prematurely terminate the match if another log is found
        if (counter !== currentCounter) {
          // long running commands
          if (Number(counter) - 1 + '' === currentCounter) {
            currentCounter = counter;
          } else {
            return '[OMEGGA_WATCHER_DONE]';
          }
        }

        // add the match to the bundle
        return match;
      },
      {
        last,
        exec: () => this.exec(cmd),
        bundle: true,
        debounce: true,
        timeoutDelay,
        afterMatchDelay,
      },
    );
  }

  /**
   * watchLogChunk over the lines a command logged, by its execution number.
   * The chunk is the same: from the first match, every match up to the first
   * line that doesn't match, or up to `last`.
   */
  async #captureLogChunk<T>(
    cmd: string,
    pattern: IWatcher<T>['pattern'],
    {
      first,
      last,
      timeoutDelay,
    }: {
      first?: 'index' | ((match: T) => boolean);
      last?: IWatcher<T>['last'];
      timeoutDelay: number;
    },
  ): Promise<T[]> {
    // with `last`, lines logged outside any request are kept from when the
    // command is sent: a chunk's closing line can come from another thread
    // (a save finishing), after the answer or in the same read as it
    const live: T[] = [];
    let onLive: (() => void) | null = null;
    const stopLive = last
      ? this.addMatcher<undefined>(
          (line, _match, info) => {
            if (info?.execution !== 0 || info.continuation) return undefined;
            const match = matchLine(pattern, line, info);
            if (match) {
              live.push(match);
              onLive?.();
            }
            return undefined;
          },
          () => undefined,
        )
      : undefined;

    try {
      let output: CapturedOutput | null;
      try {
        output = await answerWithin(
          this.execCapture(cmd),
          Math.max(timeoutDelay, MIN_CAPTURE_TIMEOUT),
        );
      } catch (err) {
        Logger.verbose('Command', cmd, 'failed:', (err as Error).message);
        output = null;
      }
      if (!output) {
        Logger.verbose('Watcher for', cmd, 'got no answer');
        return [];
      }

      const matches: T[] = [];
      let ended = false;
      for (const { line, info } of outputLines(output)) {
        // a later line of a message is part of it, as on stdout, where a
        // chunk only ever has prefixed lines
        if (info?.continuation) continue;
        const match = matchLine(pattern, line, info);

        // log chunks are uninterrupted
        if (!match) {
          if (matches.length) {
            ended = true;
            break;
          }
          continue;
        }
        if (!matches.length && !isFirstMatch(first, match)) continue;

        matches.push(match);
        if (last?.(match)) {
          ended = true;
          break;
        }
      }
      if (!last || ended || output.status !== AnswerStatus.Ok) return matches;

      // the chunk is still open: take the rest from the live log, as on
      // stdout, up to `last` or timeoutDelay
      const rest: T[] = [];
      let started = matches.length > 0;
      let next = 0;
      await new Promise<void>(resolve => {
        const done = () => {
          clearTimeout(timer);
          onLive = null;
          resolve();
        };
        const timer = setTimeout(done, timeoutDelay);
        onLive = () => {
          while (next < live.length) {
            const match = live[next++];
            if (!started && !isFirstMatch(first, match)) continue;
            started = true;
            rest.push(match);
            if (last(match)) return done();
          }
        };
        onLive();
      });
      return [...matches, ...rest];
    } finally {
      stopLive?.();
    }
  }

  // get a chunked array from the log
  // patterns are actually regex and must have capture groups
  // the itemPattern must have an (?<index>) capture group
  // the return is in the format of:
  /*
    [{
      item: (itemPattern group),
      members: [
        ...memberPattern groups,
      ],
    }, ...]
  */
  async watchLogArray<
    Item extends Record<string, string> = Record<string, string>,
    Member extends Record<string, string> = Record<string, string>,
  >(cmd: string, itemPattern: RegExp, memberPattern: RegExp) {
    const results = (await this.watchLogChunk<[string, RegExpMatchArray]>(
      cmd,
      (line: string) => {
        // match on items
        const itemMatch = line.match(itemPattern);
        if (itemMatch) return ['item', itemMatch];

        // match on members
        const memberMatch = line.match(memberPattern);
        if (memberMatch) return ['member', memberMatch];
      },
      { first: arr => arr[0] === 'item' && arr[1].groups?.index === '0' },
    )) as [string, RegExpMatchArray][];

    const array: { item: Item; members: Member[] }[] = [];

    // insert the results into the array
    for (const [type, { groups }] of results) {
      // both patterns are documented to require capture groups
      if (!groups) continue;

      // insert an item into the array
      if (type === 'item') {
        array.push({ item: groups as Item, members: [] });

        // insert a member into an item
      } else if (type === 'member' && array.length > 0) {
        array[array.length - 1].members.push(groups as Member);
      }
    }

    return array;
  }

  /**
   * Check all the matchers against this line. Function patterns get its
   * `Category: data` match, which `info` makes sure the line really is: a
   * later line of a message, or a remote console line whose text names
   * another category, gets none. Without `info`, the text alone decides.
   */
  handleLog(line: string, info?: LogLineInfo) {
    const logMatch = parseLogLine(line, info);

    // pattern matcher handlers
    const patternMatchers = [
      {
        array: this.#matchers,
        onMatch<T>(match: RegExpMatchArray, matcher: IMatcher<T>) {
          matcher.callback?.(match);
        },
      },
      {
        array: this.#watchers,
        onMatch<T>(match: T, watcher: IWatcher<T>) {
          // if the watcher is in bundle mode, add the match to its matches
          if (watcher.bundle) {
            // allow the watcher to terminate early - a pattern signals this by
            // returning the sentinel in place of its usual payload, so the
            // comparison has to widen past T
            if ((match as unknown) === '[OMEGGA_WATCHER_DONE]') {
              clearTimeout(watcher.timeout);
              watcher.done();
              return;
            }

            watcher.matches = [...watcher.matches, match] as
              | RegExpMatchArray[]
              | T[];

            // check if this is the last line and terminate early
            if (watcher?.last?.(match)) {
              clearTimeout(watcher.timeout);
              watcher.done();
              return;
            }

            // if the watcher is debounced, reset the timer
            if (watcher.debounce) {
              clearTimeout(watcher.timeout);
              watcher.timeout = setTimeout(
                watcher.done,
                watcher.afterMatchDelay || watcher.timeoutDelay,
              );
            }

            // otherwise resolve with the result and remove the watcher from the list
          } else {
            watcher.resolve(match);
            watcher.remove();
          }
        },
      },
    ];

    // loop through matchers and run callbacks if they match
    for (const { array, onMatch } of patternMatchers) {
      // iterate in reverse because removing indices will not skip over any elements
      for (let i = array.length - 1; i >= 0; i--) {
        const matcher = array[i] as IWatcher<unknown> | IMatcher<unknown>;
        try {
          // run the match on a pattern or test with a function
          const match =
            matcher.pattern instanceof RegExp
              ? line.match(matcher.pattern)
              : matcher.pattern(line, logMatch, info);

          // if there's  match, handle it for this type of matcher
          if (match)
            onMatch(
              match as RegExpMatchArray,
              matcher as IWatcher<unknown> & IMatcher<unknown>,
            );
        } catch (e) {
          Logger.error('error in matcher', matcher.pattern, e);
        }
      }
    }
  }
}

export default LogWrangler;
