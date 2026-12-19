/*
  Tab completion for the omegga terminal
  `/<partial>` completes terminal and plugin commands; `/cmd <partial>` asks
  the game's remote console for console commands and variables
*/

import { type ConsoleCompletions } from '@/plugin';

/** ms a console query may take before Tab gives up on it */
export const QUERY_TIMEOUT = 300;

export interface CompletionSource {
  /** terminal command names without the slash, every alias included */
  commands(): string[];
  /** names of the terminal command that runs a raw console command */
  consoleAliases: string[];
  /** console completions for the text; rejects without a remote console */
  query(text: string): Promise<ConsoleCompletions>;
  /** ms to wait for `query` (default {@link QUERY_TIMEOUT}) */
  timeout?: number;
}

export interface Completion {
  /** the text before the cursor that `replacement` replaces */
  completeOn: string;
  /** what replaces `completeOn`, or null to leave the line as it is */
  replacement: string | null;
  /** matches to show, when there is more than one */
  list: string[];
  /** matches the console had beyond those in `list` */
  more: number;
  /** a console command's help, shown once while its arguments are typed */
  help: { name: string; value: string; text: string } | null;
}

/** The longest prefix the names share ignoring case, cased as the first. */
export function commonPrefix(names: string[]): string {
  if (names.length === 0) return '';
  const lower = names.map(n => n.toLowerCase());
  let end = lower[0].length;
  for (const name of lower.slice(1)) {
    let i = 0;
    while (i < end && i < name.length && name[i] === lower[0][i]) i++;
    end = i;
  }
  return names[0].slice(0, end);
}

/**
 * Replace the typed text with the one match, or with a longer prefix that all
 * matches share, and list the matches when there is more than one. The
 * console matches names that contain every typed word, so a shared prefix
 * replaces the text only when it still contains each of those words.
 */
export function pickCompletion(
  typed: string,
  names: string[],
): Pick<Completion, 'replacement' | 'list'> {
  if (names.length === 0) return { replacement: null, list: [] };
  if (names.length === 1)
    return { replacement: names[0] === typed ? null : names[0], list: [] };

  const prefix = commonPrefix(names);
  const words = typed.toLowerCase().split(/\s+/).filter(Boolean);
  const keepsWords = words.every(w => prefix.toLowerCase().includes(w));
  const replacement = prefix && prefix !== typed && keepsWords ? prefix : null;
  // a prefix that only changes the case still leaves the choice open
  const extended =
    replacement !== null && replacement.length > typed.trimEnd().length;
  return { replacement, list: extended ? [] : names };
}

/** Lay names out in columns down then across, like readline's own list. */
export function formatColumns(names: string[], width: number): string[] {
  if (names.length === 0) return [];
  const colWidth = Math.max(...names.map(n => n.length)) + 2;
  const cols = Math.max(1, Math.floor(width / colWidth));
  const rows = Math.ceil(names.length / cols);
  const lines: string[] = [];
  for (let r = 0; r < rows; r++) {
    let line = '';
    for (let c = 0; c < cols; c++) {
      const name = names[c * rows + r];
      if (name !== undefined) line += name.padEnd(colWidth);
    }
    lines.push(line.trimEnd());
  }
  return lines;
}

/** The promise's value, or null when it rejects or takes longer than `ms`. */
async function settleWithin<T>(
  promise: Promise<T>,
  ms: number,
): Promise<T | null> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<null>(resolve => {
        timer = setTimeout(() => resolve(null), ms);
      }),
    ]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export class TerminalCompleter {
  #source: CompletionSource;
  /** the command whose help was shown last, lowercase */
  #helpShown: string | null = null;

  constructor(source: CompletionSource) {
    this.#source = source;
  }

  /** Forget the help already shown, so a new line can show it again. */
  reset() {
    this.#helpShown = null;
  }

  /** What Tab does with `line`, the text before the cursor. */
  async complete(line: string): Promise<Completion> {
    const none = (completeOn: string): Completion => ({
      completeOn,
      replacement: null,
      list: [],
      more: 0,
      help: null,
    });
    if (!line.startsWith('/')) return none(line);

    const space = line.indexOf(' ');
    if (space === -1) {
      const typed = line.slice(1).toLowerCase();
      const names = [...new Set(this.#source.commands())]
        .filter(n => n.toLowerCase().startsWith(typed))
        .sort()
        .map(n => '/' + n);
      return { ...none(line), ...pickCompletion(line, names) };
    }

    const command = line.slice(1, space).toLowerCase();
    if (!this.#source.consoleAliases.includes(command)) return none(line);
    const text = line.slice(space + 1).trimStart();
    if (!text.trim()) return none(text);

    const completions = await settleWithin(
      this.#source.query(text),
      this.#source.timeout ?? QUERY_TIMEOUT,
    );
    if (!completions) return none(text);

    // a complete command and a space: the console returns it alone, for its
    // help, while the arguments are typed
    const typedCommand = /^(\S+)\s/.exec(text)?.[1].toLowerCase();
    const entry = typedCommand
      ? completions.entries.find(e => e.name.toLowerCase() === typedCommand)
      : undefined;
    if (entry) {
      if (this.#helpShown === typedCommand) return none(text);
      this.#helpShown = typedCommand!;
      return {
        ...none(text),
        help: { name: entry.name, value: entry.value, text: entry.help },
      };
    }

    const pick = pickCompletion(
      text,
      completions.entries.map(e => e.name),
    );
    return {
      ...none(text),
      ...pick,
      more: pick.list.length
        ? Math.max(0, completions.total - completions.entries.length)
        : 0,
    };
  }
}
