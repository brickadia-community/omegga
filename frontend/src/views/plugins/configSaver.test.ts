import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createConfigSaver, type ConfigEdit } from './configSaver';

const A = { webhook: 'a', limit: 1, on: false };
const B = { webhook: 'b', limit: 2 };

let sent: ConfigEdit[];
let saver: ReturnType<typeof createConfigSaver>;

beforeEach(() => {
  vi.useFakeTimers();
  sent = [];
  saver = createConfigSaver(async edit => {
    sent.push(edit);
    return true;
  }, 500);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('createConfigSaver', () => {
  it('sends one request for a burst of edits, with all of them', () => {
    saver.edit('plugin-a', A, 'webhook', 'x');
    vi.advanceTimersByTime(400);
    // still handed the config from before the first edit
    saver.edit('plugin-a', A, 'limit', 5);
    vi.advanceTimersByTime(499);
    expect(sent).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(sent).toEqual([
      {
        shortPath: 'plugin-a',
        config: { webhook: 'x', limit: 5, on: false },
        changed: { webhook: true, limit: true },
      },
    ]);
    vi.advanceTimersByTime(5000);
    expect(sent).toHaveLength(1);
  });

  it('sends a pending edit to its own plugin when another one is edited', async () => {
    saver.edit('plugin-a', A, 'webhook', 'x');
    saver.edit('plugin-b', B, 'limit', 9);
    vi.advanceTimersByTime(500);
    await saver.flush();
    expect(sent.map(e => [e.shortPath, e.config])).toEqual([
      ['plugin-a', { ...A, webhook: 'x' }],
      ['plugin-b', { ...B, limit: 9 }],
    ]);
  });

  it('sends a pending edit at once when flushed, and only once', async () => {
    saver.edit('plugin-a', A, 'on', true);
    const saved = saver.flush();
    expect(sent.map(e => e.config)).toEqual([{ ...A, on: true }]);
    expect(await saved).toBe(true);
    expect(await saver.flush()).toBe(true);
    vi.advanceTimersByTime(5000);
    expect(sent).toHaveLength(1);
  });

  it('knows the config that is not saved yet, for its own plugin only', async () => {
    expect(saver.pending('plugin-a')).toBeUndefined();
    const config = saver.edit('plugin-a', A, 'limit', 3);
    expect(config).toEqual({ ...A, limit: 3 });
    expect(saver.pending('plugin-a')).toBe(config);
    expect(saver.pending('plugin-b')).toBeUndefined();
    const saved = saver.flush();
    expect(saver.pending('plugin-a')).toBe(config);
    await saved;
    expect(saver.pending('plugin-a')).toBeUndefined();
  });

  it('saves one edit at a time, and flush waits for all of them', async () => {
    const finish: (() => void)[] = [];
    const slow = createConfigSaver(edit => {
      sent.push(edit);
      return new Promise<boolean>((resolve, reject) =>
        finish.push(
          finish.length ? () => resolve(true) : () => reject(new Error('no')),
        ),
      );
    }, 500);
    slow.edit('plugin-a', A, 'limit', 1);
    vi.advanceTimersByTime(500);
    slow.edit('plugin-a', A, 'limit', 2);
    let done = false;
    const saved = slow.flush().then(() => (done = true));
    expect(sent.map(e => e.config.limit)).toEqual([1]);
    expect(slow.pending('plugin-a')).toMatchObject({ limit: 2 });

    finish[0]();
    await vi.waitFor(() =>
      expect(sent.map(e => e.config.limit)).toEqual([1, 2]),
    );
    expect(done).toBe(false);
    finish[1]();
    await saved;
    expect(slow.pending('plugin-a')).toBeUndefined();
  });

  it('keeps an edit that could not be saved, and sends it again', async () => {
    let works = false;
    const flaky = createConfigSaver(async edit => {
      sent.push(edit);
      return works;
    }, 500);
    const shown = flaky.edit('plugin-a', A, 'limit', 7);
    expect(await flaky.flush()).toBe(false);
    expect(flaky.pending('plugin-a')).toMatchObject({ limit: 7 });
    expect(await flaky.flush()).toBe(false);

    works = true;
    flaky.edit('plugin-a', shown, 'on', true);
    expect(await flaky.flush()).toBe(true);
    expect(sent).toHaveLength(3);
    expect(sent[2]).toEqual({
      shortPath: 'plugin-a',
      config: { ...A, limit: 7, on: true },
      changed: { limit: true, on: true },
    });
    expect(flaky.pending('plugin-a')).toBeUndefined();
  });

  it('keeps an edit that could not be saved apart from other plugins', async () => {
    let works = false;
    const flaky = createConfigSaver(async edit => {
      sent.push(edit);
      return works || edit.shortPath !== 'plugin-a';
    }, 500);
    flaky.edit('plugin-a', A, 'limit', 7);
    expect(await flaky.flush('plugin-a')).toBe(false);
    // the other plugin has nothing to save, so it can load
    expect(await flaky.flush('plugin-b')).toBe(true);

    flaky.edit('plugin-b', B, 'limit', 9);
    expect(await flaky.flush('plugin-b')).toBe(true);
    expect(await flaky.flush()).toBe(false);
    expect(flaky.pending('plugin-a')).toEqual({ ...A, limit: 7 });

    works = true;
    expect(await flaky.flush('plugin-a')).toBe(true);
    expect(flaky.pending('plugin-a')).toBeUndefined();
    expect(sent.at(-1)?.config).toEqual({ ...A, limit: 7 });
  });
});
