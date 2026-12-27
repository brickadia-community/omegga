import { describe, expect, it } from 'vitest';
import { explode } from './pattern';

/** the in-order match written as a plain walk, to compare against */
const inOrder = (name: string, search: string) => {
  let i = 0;
  for (const c of name.toLowerCase()) if (c === search[i]) i++;
  return i >= search.length;
};

describe('explode', () => {
  it('finds letters in order, whatever their case', () => {
    expect('TheBlackParrot').toMatch(explode('tbp'));
    expect('cake').toMatch(explode('CK'));
    expect('cake').not.toMatch(explode('kc'));
    expect('anything').toMatch(explode(''));
  });

  it('matches names that are not Latin', () => {
    expect('Жук Ёжик').toMatch(explode('ж'));
    expect('Жук Ёжик').toMatch(explode('жёк'));
    expect('ブリック太郎').toMatch(explode('ブ太'));
    expect('벽돌왕').toMatch(explode('벽왕'));
    expect('ブリック太郎').not.toMatch(explode('太ブ'));
    expect('C6').not.toMatch(explode('ж'));
    expect('a😀b').toMatch(explode('😀b'));
  });

  it('takes regex syntax literally', () => {
    expect('a]b^c-d\\e').toMatch(explode(']^-\\'));
    expect('abc').not.toMatch(explode('.'));
    expect('[A] $x').toMatch(explode('[]$'));
  });

  it('works from its source, which is how SQLite gets it', () => {
    const { source } = explode('жк');
    expect(new RegExp(source, 'i').test('Жук')).toBe(true);
    expect(new RegExp(source, 'i').test('Кж')).toBe(false);
  });

  it('agrees with a plain walk, and spans what the old pattern did', () => {
    let seed = 1;
    const rand = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const word = (max: number) =>
      Array.from({ length: rand(max) }, () => 'abcD1'[rand(5)]).join('');
    for (let i = 0; i < 20_000; i++) {
      const name = word(12);
      const search = word(5).toLowerCase();
      const match = name.match(explode(search));
      expect(!!match, `${search} in ${name}`).toBe(inOrder(name, search));
      const old = name.match(new RegExp(search.split('').join('.*'), 'i'));
      expect([match?.[0], match?.index]).toEqual([old?.[0], old?.index]);
    }
  });

  it('answers at once for a long run of one letter', () => {
    const start = performance.now();
    expect('a'.repeat(32)).not.toMatch(explode('a'.repeat(10) + 'b'));
    expect(performance.now() - start).toBeLessThan(250);
  });

  it('stays linear for long text', () => {
    const start = performance.now();
    expect('a'.repeat(20_000)).not.toMatch(explode('a'.repeat(200) + 'b'));
    expect('xa'.repeat(20_000)).not.toMatch(explode('ab'));
    expect('x'.repeat(40_000)).not.toMatch(explode('ab'));
    expect(performance.now() - start).toBeLessThan(250);
  });
});
