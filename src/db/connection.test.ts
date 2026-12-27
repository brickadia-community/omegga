import { afterEach, describe, expect, it, vi } from 'vitest';
import { openDb } from './connection';

describe('regexp in a query', () => {
  afterEach(() => void vi.restoreAllMocks());

  const matches = (pattern: string) => {
    const db = openDb(':memory:');
    const { n } = db
      .prepare<[string], { n: number }>(
        `WITH RECURSIVE names(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM names WHERE i < 200)
        SELECT count(*) AS n FROM names WHERE 'Player' || i REGEXP ?`,
      )
      .get(pattern)!;
    db.close();
    return n;
  };

  it('matches without regard to capitals', () => {
    expect(matches('^PLAYER1')).toBe(111);
  });

  it('tries a pattern that cannot be used only once', () => {
    const test = vi.spyOn(RegExp.prototype, 'test');
    // compiles, then fails when it is used
    expect(matches('\\u0071[^\\u0071]*'.repeat(20_000))).toBe(0);
    expect(test).toHaveBeenCalledTimes(1);
    expect(matches('(')).toBe(0);
  });
});
