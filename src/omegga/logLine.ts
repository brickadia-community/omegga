import type { LogLineInfo } from '@/plugin';

/**
 * A generic console log line: `Category: data`, with the `[date][frame]`
 * prefix stdout puts in front of it. The remote console's lines have no
 * prefix, so it is optional.
 *
 * Matched on its own, text inside a log message (chat, a name) passes for a
 * line of another category. {@link parseLogLine} checks where the line came
 * from first.
 */
export const GENERIC_LINE_REGEX =
  /^(\[(?<date>\d{4}\.\d\d.\d\d-\d\d.\d\d.\d\d:\d{3})\]\[\s*(?<counter>\d+)\])?(?<generator>\w+): (?<data>.+)$/;

/** the `[date][frame]` prefix stdout puts in front of every log line */
export const LOG_PREFIX_REGEX =
  /^\[\d{4}\.\d\d.\d\d-\d\d.\d\d.\d\d:\d{3}\]\[\s*\d+\]/;

/**
 * The `Category: data` match of a log line, or null when the line is not a
 * log line of its own: a later line of a message with line breaks, or a
 * remote console line whose text names a category other than its message's.
 * Without `info`, only the text is read.
 */
export function parseLogLine(
  line: string,
  info?: LogLineInfo,
): RegExpMatchArray | null {
  if (info?.continuation) return null;
  const match = line.match(GENERIC_LINE_REGEX);
  if (!match?.groups) return null;
  if (info?.category !== undefined && match.groups.generator !== info.category)
    return null;
  return match;
}

/**
 * The text of a line logged with no category, like GetAll's output, without
 * the stdout prefix. Null for a later line of a message, and for a remote
 * console line that has a category. A stdout line's category can't be told
 * from its text, so match the result from its start.
 */
export function uncategorizedText(
  line: string,
  info?: LogLineInfo,
): string | null {
  if (info?.continuation) return null;
  if (info?.category !== undefined)
    return info.category === 'None' ? line : null;
  return line.replace(LOG_PREFIX_REGEX, '');
}

/**
 * Tells the later lines of a message on stdout from lines of their own. A
 * message with line breaks is printed as one prefixed line and then bare
 * lines; before the game starts prefixing (and in launcher output) bare
 * lines are lines of their own.
 */
export class StdoutLineTracker {
  #prefixed = false;

  /** what is known about the next stdout line */
  info(line: string): LogLineInfo {
    if (LOG_PREFIX_REGEX.test(line)) {
      this.#prefixed = true;
      return { continuation: false };
    }
    return { continuation: this.#prefixed };
  }
}
