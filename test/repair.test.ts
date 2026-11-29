import { describe, expect, it } from 'vitest';
import { jsoncToJson, repairJson, type RepairResult } from '../src/convert/repair';
import { LosslessNumber, parse, type JsonValue } from '../src/json';

/** Repair, and assert the output is strict JSON according to lib/json.ts. */
function fixJson(input: string): RepairResult & { value: JsonValue } {
  const r = repairJson(input);
  let value: JsonValue = null;
  expect(() => { value = parse(r.output).value; }, `output should parse: ${r.output}`).not.toThrow();
  for (const f of r.fixes) {
    expect(f.pos).toBeGreaterThanOrEqual(0);
    expect(f.pos).toBeLessThanOrEqual(input.length);
  }
  for (let k = 1; k < r.fixes.length; k++) expect(r.fixes[k].pos).toBeGreaterThanOrEqual(r.fixes[k - 1].pos);
  return { ...r, value };
}
const messages = (r: RepairResult) => r.fixes.map((f) => f.message);
const value = (input: string) => fixJson(input).value;
/** The fix whose message matches, so its position can be checked against the input. */
function fixAt(r: RepairResult, re: RegExp) {
  const f = r.fixes.find((x) => re.test(x.message));
  expect(f, `no fix matching ${re}: ${messages(r).join(' | ')}`).toBeDefined();
  return f!.pos;
}

describe('already-valid JSON is returned untouched', () => {
  const samples = [
    '{"a":1}',
    '{\n  "name": "Zoë 😀 日本語",\n  "esc": "line\\nbreak \\"q\\" \\u00e9 \\/ \\\\",\n  "list": [ 1, 2 ,3 ]\n}\n',
    '[12345678901234567890, 1.10, 1e400, -0, 0.000001, 1E+5]',
    '"just a string"',
    '  {"a": [ ], "b": { } }  \n',
    'null',
    '{"url": "http://example.com/#x", "c": "/* not a comment */ // nor this"}',
    '{"a":1,"a":2}',
  ];
  for (const s of samples) {
    it(JSON.stringify(s.slice(0, 40)), () => {
      expect(repairJson(s)).toEqual({ output: s, fixes: [], changed: false });
      expect(jsoncToJson(s, { json5: false })).toEqual({ output: s, fixes: [], changed: false });
      expect(jsoncToJson(s, { json5: true })).toEqual({ output: s, fixes: [], changed: false });
    });
  }
});

describe('repairJson', () => {
  it('reports changed + fixes when something was fixed', () => {
    const r = fixJson('[1,]');
    expect(r.changed).toBe(true);
    expect(r.output).toBe('[1]');
    expect(messages(r)).toEqual(['Removed trailing comma']);
  });

  describe('trailing commas', () => {
    it('in objects and arrays, keeping layout', () => {
      const r = fixJson('{\n  "a": 1,\n  "b": [1, 2,],\n}');
      expect(r.output).toBe('{\n  "a": 1,\n  "b": [1, 2]\n}');
      expect(messages(r)).toEqual(['Removed trailing comma', 'Removed trailing comma']);
      expect(r.fixes.map((f) => '{\n  "a": 1,\n  "b": [1, 2,],\n}'[f.pos])).toEqual([',', ',']);
    });
    it('extra and leading commas', () => {
      expect(fixJson('[,1,,2]').output).toBe('[1,2]');
      expect(messages(fixJson('{"a":1,,"b":2}'))).toEqual(['Removed extra comma']);
    });
  });

  describe('missing commas', () => {
    it('between members across a newline', () => {
      const input = '{"a":1\n"b":2}';
      const r = fixJson(input);
      expect(r.output).toBe('{"a":1,\n"b":2}');
      expect(messages(r)).toEqual(['Added missing comma']);
      expect(r.fixes[0].pos).toBe(6); // right after the 1
    });
    it('between array items', () => {
      expect(fixJson('[1 2]').output).toBe('[1, 2]');
      expect(fixJson('["a" "b"]').output).toBe('["a", "b"]');
      expect(fixJson('[{"a":1}{"b":2}]').output).toBe('[{"a":1},{"b":2}]');
      expect(fixJson('[[1]\n[2]]').output).toBe('[[1],\n[2]]');
    });
  });

  describe('quotes', () => {
    it('single-quoted strings and keys', () => {
      const r = fixJson("{'a': 'b', \"c\": ['d']}");
      expect(r.output).toBe('{"a": "b", "c": ["d"]}');
      expect(messages(r).every((m) => m === 'Replaced single quotes with double quotes')).toBe(true);
    });
    it('escapes double quotes inside single-quoted strings, keeps apostrophes', () => {
      expect(value("{'q': 'say \"hi\"', 'it': 'it's fine'}")).toEqual({ q: 'say "hi"', it: "it's fine" });
    });
    it('backtick strings (multi-line)', () => {
      const r = fixJson('{"a": `multi\nline`}');
      expect(r.output).toBe('{"a": "multi\\nline"}');
      expect(messages(r)).toContain('Replaced backticks with double quotes');
    });
    it('curly / smart quotes as delimiters', () => {
      expect(fixJson('{“name”: “Ada”}').output).toBe('{"name": "Ada"}');
      expect(value('[‘x’, ‘it’s’]')).toEqual(['x', 'it’s']);
      expect(messages(fixJson('{“a”: 1}'))).toEqual(['Replaced curly quotes with double quotes']);
    });
    it('leaves curly quotes inside normal strings alone', () => {
      expect(repairJson('{"a": "“quoted”", }').output).toBe('{"a": "“quoted”" }');
    });
  });

  describe('unquoted keys', () => {
    it('quotes identifiers including $, _, digits and unicode', () => {
      const r = fixJson('{name: "x", $ref: 1, _id: 2, a1: 3, café: 4}');
      expect(r.output).toBe('{"name": "x", "$ref": 1, "_id": 2, "a1": 3, "café": 4}');
      expect(messages(r)[0]).toBe('Quoted property name `name`');
    });
    it('keys with spaces or dashes', () => {
      expect(value('{first name: 1, content-type: "x"}')).toEqual({ 'first name': 1, 'content-type': 'x' });
    });
  });

  describe('comments', () => {
    it('removes //, /* */ and # comments, dropping comment-only lines', () => {
      const input = '{\n  // header\n  "a": 1, // trailing\n  /* block */\n  "b": 2, # hash\n  "c": /* inline */ 3\n}';
      const r = fixJson(input);
      expect(r.output).toBe('{\n  "a": 1,\n  "b": 2,\n  "c": 3\n}');
      expect(messages(r)).toEqual(Array(5).fill('Removed comment'));
      expect(r.fixes.map((f) => input.slice(f.pos, f.pos + 2))).toEqual(['//', '//', '/*', '# ', '/*']);
    });
    it('ignores comment markers inside strings', () => {
      expect(value('{"u": "http://x.io/#a", "c": "/* no */", // yes\n}')).toEqual({ u: 'http://x.io/#a', c: '/* no */' });
    });
    it('unterminated block comment', () => {
      expect(messages(fixJson('[1] /* never closed'))).toContain('Removed unterminated comment');
    });
  });

  describe('Python / JavaScript literals', () => {
    it('True/False/None', () => {
      const r = fixJson('[True, False, None]');
      expect(r.output).toBe('[true, false, null]');
      expect(messages(r)).toEqual(['Converted Python `True` to `true`', 'Converted Python `False` to `false`', 'Converted Python `None` to `null`']);
    });
    it('undefined, NaN, Infinity, -Infinity → null, and says so', () => {
      const r = fixJson('{"a": undefined, "b": NaN, "c": Infinity, "d": -Infinity, "e": +Infinity}');
      expect(r.output).toBe('{"a": null, "b": null, "c": null, "d": null, "e": null}');
      expect(messages(r)).toEqual([
        'Replaced `undefined` with `null` (JSON has no undefined)',
        'Replaced `NaN` with `null` (JSON has no NaN)',
        'Replaced `Infinity` with `null` (JSON has no Infinity)',
        'Replaced `-Infinity` with `null` (JSON has no Infinity)',
        'Replaced `+Infinity` with `null` (JSON has no Infinity)',
      ]);
    });
    it('wrong-case literals', () => expect(fixJson('[TRUE, Null]').output).toBe('[true, null]'));
  });

  describe('LLM output wrappers', () => {
    it('markdown code fence', () => {
      const input = '```json\n{"a": 1}\n```';
      const r = fixJson(input);
      expect(r.output).toBe('{"a": 1}');
      expect(messages(r)).toEqual(['Removed markdown code fence', 'Removed markdown code fence']);
      expect(r.fixes.map((f) => input.slice(f.pos, f.pos + 3))).toEqual(['```', '```']);
    });
    it('prose before and after a fence', () => {
      const r = fixJson('Here is the JSON:\n\n```json\n[1, 2]\n```\n\nLet me know if you need more!');
      expect(r.output).toBe('[1, 2]');
      expect(messages(r)).toEqual(['Removed text before the JSON', 'Removed markdown code fence', 'Removed markdown code fence', 'Removed text after the JSON']);
    });
    it('prose without a fence', () => {
      const r = fixJson('Sure, here you go: {"a": 1}. Hope this helps!');
      expect(r.output).toBe('{"a": 1}');
      expect(messages(r)).toEqual(['Removed text before the JSON', 'Removed text after the JSON']);
    });
    it('prefers a bracket at the start of a line over one inside the prose', () => {
      expect(fixJson('Results [v2] below:\n{"ok": true}').output).toBe('{"ok": true}');
    });
    it('single-line fence', () => expect(fixJson('```json {"a":1} ```').output).toBe('{"a":1}'));
    it('a stray closing fence after valid JSON', () => expect(fixJson('{"a":1}\n```').output).toBe('{"a":1}'));
    it('JavaScript assignment', () => expect(fixJson('const data = {a: 1};').output).toBe('{"a": 1}'));
  });

  describe('truncated input', () => {
    it('closes an unterminated string and all open brackets in order', () => {
      const input = '{"a": [1, {"b": "x';
      const r = fixJson(input);
      expect(r.output).toBe('{"a": [1, {"b": "x"}]}');
      expect(messages(r)).toEqual(['Closed unterminated string', 'Added missing `}`', 'Added missing `]`', 'Added missing `}`']);
      expect(r.fixes.slice(1).every((f) => f.pos === input.length)).toBe(true);
    });
    it('drops a dangling comma', () => {
      expect(fixJson('[1, 2,').output).toBe('[1, 2]');
      expect(fixJson('{"a": 1,\n').output).toBe('{"a": 1}\n');
    });
    it('gives a complete key with no value `null`', () => {
      const r = fixJson('{"a": 1, "b":');
      expect(r.output).toBe('{"a": 1, "b":null}');
      expect(messages(r)).toContain('Added `null` for `b`, whose value was cut off');
      expect(fixJson('{"a": 1, "b"').output).toBe('{"a": 1, "b": null}');
    });
    it('drops a property whose name was cut off', () => {
      const r = fixJson('{"name": "Ada", "ag');
      expect(r.output).toBe('{"name": "Ada"}');
      expect(messages(r)).toContain('Removed incomplete property `ag` at the end of the input');
      expect(fixJson('{"ag').output).toBe('{}');
    });
    it('completes cut-off literals and numbers', () => {
      expect(fixJson('[tr').output).toBe('[true]');
      expect(fixJson('{"a": nu').output).toBe('{"a": null}');
      expect(fixJson('[1.').output).toBe('[1]');
      expect(fixJson('[1e').output).toBe('[1]');
      expect(fixJson('[-').output).toBe('[null]');
    });
    it('empty open containers', () => expect(fixJson('{"a": [').output).toBe('{"a": []}'));
    it('mismatched closers', () => {
      expect(fixJson('{"a": [1, 2}').output).toBe('{"a": [1, 2]}');
      expect(fixJson('[1, 2}').output).toBe('[1, 2]');
      expect(fixJson('[1, 2]]').output).toBe('[1, 2]');
    });
    it('a string followed only by whitespace is closed before it', () => {
      expect(fixJson('{"a": "hello\n\n').output).toBe('{"a": "hello"}\n\n');
    });
  });

  describe('control characters in strings', () => {
    it('escapes raw newlines and tabs', () => {
      const r = fixJson('{"a": "line1\nline2\tend"}');
      expect(r.output).toBe('{"a": "line1\\nline2\\tend"}');
      expect(messages(r)).toEqual(['Escaped line break inside string', 'Escaped control character inside string']);
    });
    it('other control characters become \\u escapes', () => expect(fixJson('["a\u0001b"]').output).toBe('["a\\u0001b"]'));
    it('closes a string at a line break when the next line is clearly a new member', () => {
      expect(value('{"a": "hello\n "b": 2}')).toEqual({ a: 'hello', b: 2 });
    });
  });

  describe('invalid escapes', () => {
    it('\\x, \\\', \\v, \\0 and stray backslashes', () => {
      const r = fixJson('["\\x41", "it\\\'s", "\\v", "\\0", "C:\\Data", "\\u12"]');
      expect(r.output).toBe('["\\u0041", "it\'s", "\\u000b", "\\u0000", "C:\\\\Data", "\\\\u12"]');
      expect(value(r.output)).toEqual(['A', "it's", '\u000b', '\u0000', 'C:\\Data', '\\u12']);
      expect(messages(r)).toContain('Converted `\\x41` to `\\u0041`');
      expect(messages(r)).toContain("Replaced `\\'` with `'`");
      expect(messages(r)).toContain('Escaped stray backslash before `D`');
    });
  });

  describe('numbers', () => {
    it('fixes non-JSON number syntax', () => {
      const r = fixJson('[+1, 007, -007.50, .5, -.5, 5., 5.e3, 0x1F, -0xff, 0XFFFFFFFFFFFFFFFFFFFF]');
      expect(r.output).toBe('[1, 7, -7.50, 0.5, -0.5, 5, 5e3, 31, -255, 1208925819614629174706175]');
      expect(messages(r)).toContain('Removed leading `+` from `+1`');
      expect(messages(r)).toContain('Removed leading zeros from `007`');
      expect(messages(r)).toContain('Added leading zero to `.5`');
      expect(messages(r)).toContain('Removed trailing decimal point from `5.`');
      expect(messages(r)).toContain('Converted hex number `0x1F` to `31`');
    });
    it('preserves number text exactly otherwise', () => {
      const r = fixJson("{'big': 12345678901234567890, 'x': 1.10, 'e': 1E+5, 'z': -0, 'h': 1e400,}");
      expect(r.output).toBe('{"big": 12345678901234567890, "x": 1.10, "e": 1E+5, "z": -0, "h": 1e400}');
      expect((r.value as Record<string, JsonValue>).big).toEqual(new LosslessNumber('12345678901234567890'));
    });
    it('number-like bare values become strings', () => {
      expect(value('{"d": 2024-01-01, "v": 1.2.3, "s": 12px}')).toEqual({ d: '2024-01-01', v: '1.2.3', s: '12px' });
    });
  });

  describe('concatenated values / NDJSON', () => {
    it('wraps in an array', () => {
      const r = fixJson('{"a":1}\n{"a":2}\n{"a":3}');
      expect(r.output).toBe('[{"a":1},\n{"a":2},\n{"a":3}]');
      expect(messages(r)).toEqual(['Wrapped 3 top-level values in an array (concatenated JSON / NDJSON)']);
      expect(r.fixes[0].pos).toBe(8);
    });
    it('handles commas between them and a trailing comma', () => {
      expect(fixJson('[1],[2],').output).toBe('[[1],[2]]');
    });
  });

  describe('quotes inside strings (heuristic)', () => {
    it('quote followed by text is content', () => {
      const r = fixJson('{"msg": "he said "hi""}');
      expect(r.output).toBe('{"msg": "he said \\"hi\\""}');
      expect(messages(r)).toEqual(['Escaped quote inside string']);
      expect(value('{"msg": "say "hi" to me", "n": 1}')).toEqual({ msg: 'say "hi" to me', n: 1 });
      expect(value('["a "quoted" word", "b"]')).toEqual(['a "quoted" word', 'b']);
    });
    it('quote followed by a comma + next member ends the string', () => {
      expect(value('{"a": "x", "b": "y"}')).toEqual({ a: 'x', b: 'y' });
      expect(value('{"a": "x" b: 2}')).toEqual({ a: 'x', b: 2 });
    });
    it('a comma not followed by a member is content', () => {
      expect(value('{"msg": "he said "hi, there" ok"}')).toEqual({ msg: 'he said "hi, there" ok' });
    });
    it('missing colon after a quoted key', () => expect(value('{"a" 1}')).toEqual({ a: 1 }));
  });

  describe('bare words and odd characters', () => {
    it('quotes unquoted string values', () => {
      const r = fixJson('{"status": active, "tags": [red, green blue]}');
      expect(r.output).toBe('{"status": "active", "tags": ["red", "green blue"]}');
      expect(messages(r)[0]).toBe('Quoted bare value `active`');
    });
    it('missing values and colons', () => {
      expect(fixJson('{"a": }').output).toBe('{"a": null}');
      expect(fixJson('{"a" "b"}').output).toBe('{"a": "b"}');
    });
    it('byte-order mark and non-breaking spaces', () => {
      expect(fixJson('\uFEFF{"a":\u00a01}').output).toBe('{"a":1}');
    });
  });

  it('keeps fix positions pointing at the original text', () => {
    const input = "{name: 'Ada', \"x\": True, \"n\": 007,}";
    const r = fixJson(input);
    expect(input.slice(fixAt(r, /Quoted property name/))).toMatch(/^name/);
    expect(input[fixAt(r, /single quotes/)]).toBe("'");
    expect(input.slice(fixAt(r, /Python/))).toMatch(/^True/);
    expect(input.slice(fixAt(r, /leading zeros/))).toMatch(/^007/);
    expect(input[fixAt(r, /trailing comma/)]).toBe(',');
  });

  it('repairs a messy LLM answer (fence + prose + quotes + trailing comma + Python + truncation)', () => {
    const input = "Sure! Here's the data:\n```json\n{name: 'Ada', \"age\": 36, \"active\": True, 'tags': ['math', 'poetry',], // note\n \"bio\": \"first programmer\n";
    const r = fixJson(input);
    expect(r.output).toBe('{"name": "Ada", "age": 36, "active": true, "tags": ["math", "poetry"],\n "bio": "first programmer"}');
    expect(messages(r)).toEqual([
      'Removed text before the JSON',
      'Removed markdown code fence',
      'Quoted property name `name`',
      'Replaced single quotes with double quotes',
      'Converted Python `True` to `true`',
      'Replaced single quotes with double quotes',
      'Replaced single quotes with double quotes',
      'Replaced single quotes with double quotes',
      'Removed trailing comma',
      'Removed comment',
      'Closed unterminated string',
      'Added missing `}`',
    ]);
    expect(r.value).toEqual({ name: 'Ada', age: 36, active: true, tags: ['math', 'poetry'], bio: 'first programmer' });
  });

  it('top-level scalars', () => {
    expect(fixJson("'hello'").output).toBe('"hello"');
    expect(fixJson('True').output).toBe('true');
    expect(fixJson('"abc').output).toBe('"abc"');
  });

  describe('garbage in', () => {
    it('empty input', () => {
      expect(() => repairJson('')).toThrow(/empty/);
      expect(() => repairJson('  \n\t ')).toThrow(/empty/);
    });
    it('plain prose', () => {
      expect(() => repairJson('hello there, how are you?')).toThrow(/No JSON found/);
      expect(() => repairJson('The quick brown fox. Nothing to see here!')).toThrow(/No JSON found/);
    });
    it('only comments', () => expect(() => repairJson('// just a comment')).toThrow(/only comments/));
    it('extremely deep nesting fails with a clear message', () => {
      expect(() => repairJson('['.repeat(100000))).toThrow(/nested too deeply/);
    });
  });

  it('repairs ~5 MB of broken input quickly', () => {
    const parts: string[] = ['Here is your data:\n```json\n['];
    let k = 0;
    let size = 0;
    while (size < 5_000_000) {
      const rec = k % 2
        ? `{id: ${k}, 'name': 'item ${k}', "ok": True, "v": None, "n": 12345678901234567890, tags: ['a', 'b',], // c${k}\n "s": "say "hi" now"},\n`
        : `  {\n    "id": ${k},\n    "price": ${k}.10,\n    "tags": ["alpha", "beta", "gamma"],\n    "meta": {"created": "2024-01-01T00:00:00Z", "active": true}\n  },\n`;
      parts.push(rec);
      size += rec.length;
      k++;
    }
    const input = parts.join('') + '{"last": "cut off her';
    const t = performance.now();
    const r = repairJson(input);
    const ms = performance.now() - t;
    // Takes about 1 s alone. The limit is generous so parallel test files and slow CI machines
    // don't make it flaky, while still catching an accidental quadratic slowdown.
    expect(ms).toBeLessThan(5000);
    const v = parse(r.output).value as JsonValue[];
    expect(v.length).toBe(k + 1);
    expect(v[k]).toEqual({ last: 'cut off her' });
    expect(v[1]).toEqual({ id: 1, name: 'item 1', ok: true, v: null, n: new LosslessNumber('12345678901234567890'), tags: ['a', 'b'], s: 'say "hi" now' });
  });
});

describe('jsoncToJson', () => {
  describe('JSONC', () => {
    const jsonc = (s: string) => jsoncToJson(s, { json5: false });
    it('removes comments and trailing commas, keeping layout', () => {
      const input = '{\n  // comment line\n  "a": 1, // trailing\n  /* block */\n  "b": [1, 2,],\n  "c": "// not a comment",\n}\n';
      const r = jsonc(input);
      expect(r.output).toBe('{\n  "a": 1,\n  "b": [1, 2],\n  "c": "// not a comment"\n}\n');
      expect(r.changed).toBe(true);
      expect(r.fixes.map((f) => f.message)).toEqual(['Removed comment', 'Removed comment', 'Removed comment', 'Removed trailing comma', 'Removed trailing comma']);
      expect(() => parse(r.output)).not.toThrow();
    });
    it('keeps numbers exact', () => {
      expect(jsonc('[12345678901234567890, 1.10, /* x */]').output).toBe('[12345678901234567890, 1.10 ]');
    });
    it('rejects anything else with a helpful error', () => {
      expect(() => jsonc("{'a': 1}")).toThrow(/single quotes.*line 1, column 2/);
      expect(() => jsonc('{a: 1}')).toThrow(/double quotes/);
      expect(() => jsonc('{"a": 1\n "b": 2}')).toThrow(/Missing comma.*line 1/);
      expect(() => jsonc('{"a": True}')).toThrow(/Python/);
      expect(() => jsonc('{"a": 1} # c')).toThrow(/not valid JSONC/);
      expect(() => jsonc('{"a": 0x10}')).toThrow(/Invalid number/);
      expect(() => jsonc('{"a": "x')).toThrow(/Unterminated string/);
      expect(() => jsonc('{"a": [1, 2}')).toThrow(/bracket|end of input/i);
      expect(() => jsonc('')).toThrow(/empty/);
    });
  });

  describe('JSON5', () => {
    const json5 = (s: string) => jsoncToJson(s, { json5: true });
    it('converts JSON5 syntax', () => {
      const input = "// config\n{\n  name: 'app', // trailing\n  hex: 0xFF,\n  half: .5,\n  five: 5.,\n  plus: +1,\n  inf: Infinity,\n  nan: NaN,\n  quote: 'say \"hi\" it\\'s',\n  long: 'line one \\\nline two',\n  list: [1, 2,],\n}";
      const r = json5(input);
      expect(r.output).toBe('{\n  "name": "app",\n  "hex": 255,\n  "half": 0.5,\n  "five": 5,\n  "plus": 1,\n  "inf": null,\n  "nan": null,\n  "quote": "say \\"hi\\" it\'s",\n  "long": "line one line two",\n  "list": [1, 2]\n}');
      expect(parse(r.output).value).toEqual({ name: 'app', hex: 255, half: 0.5, five: 5, plus: 1, inf: null, nan: null, quote: 'say "hi" it\'s', long: 'line one line two', list: [1, 2] });
      const m = r.fixes.map((f) => f.message);
      expect(m).toContain('Replaced `Infinity` with `null` (JSON has no Infinity)');
      expect(m).toContain('Replaced `NaN` with `null` (JSON has no NaN)');
      expect(m).toContain('Removed line continuation (backslash + line break) inside string');
      expect(m).toContain('Converted hex number `0xFF` to `255`');
    });
    it('JSON5 escapes', () => {
      expect(parse(json5("['\\a\\x41\\0']").output).value).toEqual(['aA\u0000']);
    });
    it('still rejects what JSON5 does not allow', () => {
      expect(() => json5('{a: True}')).toThrow(/Python.*not valid JSON5/);
      expect(() => json5('{a: 01}')).toThrow(/leading zeros/);
      expect(() => json5('{a: "x\ny"}')).toThrow(/Line breaks/);
      expect(() => json5('{a: 1 b: 2}')).toThrow(/Missing comma/);
      expect(() => json5('{a: `x`}')).toThrow(/backticks/);
      expect(() => json5('{a: 1} {b: 2}')).toThrow(/after the end/);
    });
  });
});
