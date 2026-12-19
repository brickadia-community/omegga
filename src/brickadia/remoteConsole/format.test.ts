import { describe, expect, it } from 'vitest';
import { formatLogFrame } from './format';

const frame = (category: string, verbosity: number, message: string) => ({
  category,
  verbosity,
  message,
});

describe('formatLogFrame', () => {
  it('leaves out the verbosity for Log', () => {
    expect(formatLogFrame(frame('LogNet', 5, 'Join succeeded: x'))).toEqual([
      'LogNet: Join succeeded: x',
    ]);
  });

  it('names every other verbosity', () => {
    const names = ['Fatal', 'Error', 'Warning', 'Display'];
    names.forEach((name, i) =>
      expect(formatLogFrame(frame('LogTemp', i + 1, 'm'))).toEqual([
        `LogTemp: ${name}: m`,
      ]),
    );
    expect(formatLogFrame(frame('LogTemp', 6, 'm'))).toEqual([
      'LogTemp: Verbose: m',
    ]);
    expect(formatLogFrame(frame('LogTemp', 7, 'm'))).toEqual([
      'LogTemp: VeryVerbose: m',
    ]);
  });

  it('has no category prefix for None or an empty category', () => {
    expect(
      formatLogFrame(frame('None', 5, 'Command not recognized: x')),
    ).toEqual(['Command not recognized: x']);
    expect(formatLogFrame(frame('', 3, 'careful'))).toEqual([
      'Warning: careful',
    ]);
  });

  it('prefixes only the first line of a multi-line message', () => {
    expect(
      formatLogFrame(frame('LogBRRemoteConsole', 4, 'one\r\ntwo\nthree')),
    ).toEqual(['LogBRRemoteConsole: Display: one', 'two', 'three']);
  });

  it('keeps empty messages and trailing line breaks', () => {
    expect(formatLogFrame(frame('LogInit', 5, ''))).toEqual(['LogInit: ']);
    expect(formatLogFrame(frame('LogInit', 5, 'a\n'))).toEqual([
      'LogInit: a',
      '',
    ]);
  });
});
