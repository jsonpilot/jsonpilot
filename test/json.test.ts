import { describe, expect, it } from 'vitest';
import { canonical, JsonSyntaxError, LosslessNumber, numbersEqual, parse, stringify, toPlain } from '../src/json';

const roundTrip = (s: string, indent: number | string = 0) => stringify(parse(s).value, indent);

describe('lossless numbers', () => {
  it('keeps big integers exact', () => expect(roundTrip('{"id":12345678901234567890}')).toBe('{"id":12345678901234567890}'));
  it('keeps number formatting', () => expect(roundTrip('[1.10,1.0,1e2,1E+5,-0,0.5,-12]')).toBe('[1.10,1.0,1e2,1E+5,-0,0.5,-12]'));
  it('keeps overflowing numbers', () => expect(roundTrip('[1e400]')).toBe('[1e400]'));
  it('uses plain numbers when lossless', () => {
    const v = parse('[42, 0.25, -3]').value as unknown[];
    expect(v.every((x) => typeof x === 'number')).toBe(true);
  });
  it('wraps lossy numbers', () => expect(parse('[9007199254740993]').value).toEqual([new LosslessNumber('9007199254740993')]));
  it('compares numbers exactly', () => {
    expect(numbersEqual(new LosslessNumber('1.0'), 1)).toBe(true);
    expect(numbersEqual(new LosslessNumber('12345678901234567890'), new LosslessNumber('12345678901234567891'))).toBe(false);
  });
  it('toPlain converts to numbers', () => expect(toPlain(parse('{"a":1.0}').value)).toEqual({ a: 1 }));
});

describe('formatting', () => {
  it('matches JSON.stringify for ordinary data', () => {
    const src = '{"a":[1,{"b":"x\\ny","c":null}],"d":{},"e":[],"f":true,"g":"é\\u00e9"}';
    for (const ind of [0, 2, 4, '\t']) expect(roundTrip(src, ind)).toBe(JSON.stringify(JSON.parse(src), null, ind));
  });
  it('decodes escapes', () => expect(parse('"\\u0041\\t\\"\\\\\\/"').value).toBe('A\t"\\/'));
});

describe('duplicates and safety', () => {
  it('reports duplicate keys and keeps the last value', () => {
    const r = parse('{"user":"ann",\n "user":"bob"}');
    expect(r.value).toEqual({ user: 'bob' });
    expect(r.duplicates).toEqual([{ key: 'user', pos: 16 }]);
  });
  it('treats __proto__ as a normal key', () => {
    const r = parse('{"__proto__":{"polluted":true}}');
    expect(Object.keys(r.value as object)).toEqual(['__proto__']);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(stringify(r.value)).toBe('{"__proto__":{"polluted":true}}');
  });
});

describe('errors', () => {
  const err = (s: string) => { try { parse(s); } catch (e) { return [(e as JsonSyntaxError).message, (e as JsonSyntaxError).pos] as const; } return null; };
  it.each([
    ['{"a": 1,}', 'Trailing comma before “}” is not allowed', 8],
    ['[1, 2', "Unexpected end of input: missing ']'", 5],
    ["{'a': 1}", 'Property names must use double quotes, not single quotes', 1],
    ['{"a": True}', '“True” is Python. JSON uses true, false and null', 6],
    ['{"a": 01}', 'Invalid number (leading zeros are not allowed)', 6],
    ['{"a": "x', 'Unterminated string', 6],
    ['[1] 2', 'Unexpected content after the end of the JSON value', 4],
    ['{"a": “b”}', 'Curly “smart” quotes aren’t valid. Use straight double quotes (")', 6],
  ])('%s', (src, msg, pos) => expect(err(src)).toEqual([msg, pos]));
  it('agrees with JSON.parse on validity for random-ish inputs', () => {
    for (const s of ['{}', '[]', '""', '0', '-1.5e-3', '{"a":[{}]}', '[,]', '{"a"}', '1.', '.5', '-', '"\\x"', 'nul', '[1,]']) {
      let native = true; try { JSON.parse(s); } catch { native = false; }
      let ours = true; try { parse(s); } catch { ours = false; }
      expect(ours, s).toBe(native);
    }
  });
});

describe('canonical', () => {
  it('ignores key order and number formatting', () => expect(canonical(parse('{"b":1.0,"a":[2]}').value)).toBe(canonical(parse('{"a":[2],"b":1}').value)));
});
