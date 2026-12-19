import Logger from '@/logger';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UnknownCommandWarnings } from './server';

const NOT_RECOGNIZED = { status: 1, value: 'Command not recognized.' };

describe('UnknownCommandWarnings', () => {
  afterEach(() => vi.restoreAllMocks());

  it('warns once per command word the game does not recognize', () => {
    const warn = vi.spyOn(Logger, 'warn').mockImplementation(() => undefined);
    const warnings = new UnknownCommandWarnings();
    for (let i = 0; i < 3; i++)
      warnings.check(`Server.Old.Thing ${i} "x"`, NOT_RECOGNIZED);
    // console commands are case-insensitive
    warnings.check('server.old.thing', NOT_RECOGNIZED);
    warnings.check('Other.Thing', NOT_RECOGNIZED);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls[0].join(' ')).toMatch(
      /"Server\.Old\.Thing" is not recognized by the running Brickadia build.+renamed or removed/,
    );
    expect(warn.mock.calls[1][0]).toMatch(/"Other\.Thing"/);
  });

  it('ignores answers that are ok or fail for another reason', () => {
    const warn = vi.spyOn(Logger, 'warn').mockImplementation(() => undefined);
    const warnings = new UnknownCommandWarnings();
    expect(warnings.check('GetAll X Y', { status: 0, value: '' })).toBe(false);
    expect(
      warnings.check('Chat.Broadcast hi', { status: 1, value: 'busy' }),
    ).toBe(false);
    expect(
      warnings.check('Chat.Broadcast hi', {
        status: 3,
        value: 'Command not recognized.',
      }),
    ).toBe(false);
    expect(warn).not.toHaveBeenCalled();
  });

  it('warns again for a new game process', () => {
    const warn = vi.spyOn(Logger, 'warn').mockImplementation(() => undefined);
    const warnings = new UnknownCommandWarnings();
    warnings.check('Old.Thing', NOT_RECOGNIZED);
    warnings.clear();
    warnings.check('Old.Thing', NOT_RECOGNIZED);
    expect(warn).toHaveBeenCalledTimes(2);
  });
});
