import { type LogFrame } from './types';

const VERBOSITY_NAMES: Record<number, string> = {
  1: 'Fatal',
  2: 'Error',
  3: 'Warning',
  4: 'Display',
  6: 'Verbose',
  7: 'VeryVerbose',
};

/**
 * The lines stdout would show for a Log frame, without the `[date][frame]`
 * prefix: `Category: Verbosity: message`. The verbosity is left out for
 * `Log` (5), and the category for `None`. A multi-line message gives one line
 * per line, and only the first one is prefixed.
 */
export function formatLogFrame(
  frame: Pick<LogFrame, 'verbosity' | 'category' | 'message'>,
): string[] {
  const verbosity = VERBOSITY_NAMES[frame.verbosity];
  const prefix =
    (frame.category && frame.category !== 'None' ? `${frame.category}: ` : '') +
    (verbosity ? `${verbosity}: ` : '');
  const lines = (frame.message ?? '').split(/\r?\n/);
  lines[0] = prefix + lines[0];
  return lines;
}
