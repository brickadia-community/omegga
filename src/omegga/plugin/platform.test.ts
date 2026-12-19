import { describe, expect, it } from 'vitest';
import { platformName, platformSupport } from './platform';

describe('platformName', () => {
  it('calls win32 windows and keeps the rest', () => {
    expect(platformName('win32')).toBe('windows');
    expect(platformName('linux')).toBe('linux');
    expect(platformName('darwin')).toBe('darwin');
  });
});

describe('platformSupport', () => {
  it.each([
    [['linux', 'windows'], 'linux', 'supported'],
    [['linux', 'windows'], 'windows', 'supported'],
    [['linux'], 'windows', 'unsupported'],
    [['!windows'], 'windows', 'unsupported'],
    [['!windows'], 'linux', 'supported'],
    [['!windows'], 'darwin', 'supported'],
    [['linux', '!windows'], 'darwin', 'unsupported'],
    [['windows', '!windows'], 'windows', 'unsupported'],
    // npm's name for it
    [['linux', 'win32'], 'windows', 'supported'],
    [['!win32'], 'windows', 'unsupported'],
  ])('%j on %s is %s', (os, platform, expected) => {
    expect(platformSupport(os, platform)).toBe(expected);
  });

  it.each([[undefined], [[]], ['linux'], [['linux', 3]], [{ linux: true }]])(
    'is unknown for %j',
    os => {
      expect(platformSupport(os, 'windows')).toBe('unknown');
    },
  );
});
