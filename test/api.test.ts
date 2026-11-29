import { describe, expect, it } from 'vitest';
import {
  diff,
  flatten,
  format,
  fromCsv,
  fromJsonc,
  fromYaml,
  isValid,
  JsonPilotError,
  lineColumn,
  merge,
  minify,
  repair,
  sortKeys,
  toCsv,
  toMarkdown,
  toSchema,
  toSql,
  toTypes,
  toXml,
  toYaml,
  unflatten,
  validate,
} from '../src/index';

const users = '[{"id":1,"user":{"name":"Ada","admin":true}},{"id":2,"user":{"name":"Linus","admin":false}}]';

describe('validate', () => {
  it('accepts valid JSON', () => {
    expect(validate('{"a":1}')).toEqual({ valid: true, duplicateKeys: [] });
    expect(isValid('[1,2]')).toBe(true);
  });

  it('points to the line and column of an error', () => {
    const r = validate('{"a":1,\n "b": [1,2,}');
    expect(r.valid).toBe(false);
    expect(r.error).toMatchObject({ line: 2, column: 12 });
    expect(isValid('{a:1}')).toBe(false);
  });

  it('reports duplicate keys with their position', () => {
    expect(validate('{"a":1,\n"a":2}').duplicateKeys).toEqual([{ key: 'a', line: 2, column: 1 }]);
  });

  it('never throws', () => {
    expect(validate('').valid).toBe(false);
  });
});

describe('format, minify and sortKeys', () => {
  it('pretty-prints with 2 spaces by default, or tabs', () => {
    expect(format('{"a":[1,2]}')).toBe('{\n  "a": [\n    1,\n    2\n  ]\n}');
    expect(format('{"a":1}', { indent: '\t' })).toBe('{\n\t"a": 1\n}');
  });

  it('keeps numbers exactly as written', () => {
    expect(minify('{ "big": 12345678901234567890, "x": 1.10, "e": 1e400 }')).toBe('{"big":12345678901234567890,"x":1.10,"e":1e400}');
  });

  it('sorts keys at every level', () => {
    expect(sortKeys('{"b":1,"a":{"d":1,"c":2}}', { indent: 0 })).toBe('{"a":{"c":2,"d":1},"b":1}');
  });

  it('throws JsonPilotError with line and column for invalid input', () => {
    try {
      format('{\n  "a": }');
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(JsonPilotError);
      expect(e).toMatchObject({ line: 2, column: 8 });
      expect((e as Error).message).toMatch(/line 2, column 8/);
    }
  });
});

describe('repair', () => {
  it('fixes quotes, trailing commas, comments and Python literals', () => {
    const r = repair("{name: 'Ada', tags: ['a',], // note\n ok: True, n: None}");
    expect(JSON.parse(r.output)).toEqual({ name: 'Ada', tags: ['a'], ok: true, n: null });
    expect(r.changed).toBe(true);
    expect(r.fixes.length).toBeGreaterThan(3);
    expect(r.fixes[0]).toMatchObject({ line: 1 });
  });

  it('completes cut-off JSON and unwraps AI chat output', () => {
    expect(JSON.parse(repair('Sure! Here it is:\n```json\n{"items": [1, 2').output)).toEqual({ items: [1, 2] });
  });

  it('leaves valid JSON alone', () => {
    expect(repair('{"a":1}')).toEqual({ output: '{"a":1}', fixes: [], changed: false });
  });

  it('can format the result', () => {
    expect(repair('{a:1}', { indent: 2 }).output).toBe('{\n  "a": 1\n}');
  });

  it('converts JSONC and JSON5', () => {
    expect(JSON.parse(fromJsonc('{ // c\n "a": 1, }'))).toEqual({ a: 1 });
    expect(JSON.parse(fromJsonc("{a: 'x', b: 0x10,}"))).toEqual({ a: 'x', b: 16 });
  });
});

describe('convert', () => {
  it('JSON ⇄ CSV, flattening nested objects', () => {
    const csv = toCsv(users);
    expect(csv).toBe('id,user.name,user.admin\n1,Ada,true\n2,Linus,false');
    expect(JSON.parse(fromCsv('id;name\n1;Ada\n2;Linus'))).toEqual([{ id: 1, name: 'Ada' }, { id: 2, name: 'Linus' }]);
  });

  it('JSON ⇄ YAML, keeping big integers exact', () => {
    expect(toYaml('{"a":[1,2],"big":12345678901234567890}')).toBe('a:\n  - 1\n  - 2\nbig: 12345678901234567890\n');
    expect(fromYaml('a: 1\nb: [x, y]', { indent: 0 })).toBe('{"a":1,"b":["x","y"]}');
    expect(() => fromYaml('a: [1, 2')).toThrow(JsonPilotError);
  });

  it('JSON → XML', () => {
    expect(toXml('{"book":{"@id":"1","title":"Dune"}}', { declaration: false })).toBe(
      '<root>\n  <book id="1">\n    <title>Dune</title>\n  </book>\n</root>',
    );
  });

  it('JSON → SQL', () => {
    const sql = toSql('[{"id":1,"name":"Ada"}]', { table: 'people', dialect: 'sqlite' });
    expect(sql).toMatch(/CREATE TABLE/);
    expect(sql).toMatch(/INSERT INTO "people"/);
    expect(sql).toMatch(/'Ada'/);
  });

  it('JSON → Markdown table', () => {
    expect(toMarkdown('[{"a":1,"b":"x"}]')).toBe('| a | b |\n| --- | --- |\n| 1 | x |');
    expect(toMarkdown('[{"a":1}]', { align: 'right' })).toBe('| a |\n| ---: |\n| 1 |');
  });

  it('explains what shape it needs', () => {
    expect(() => toCsv('42')).toThrow(/array of objects/);
  });
});

describe('generate', () => {
  it('TypeScript types by default, other languages on request', () => {
    const ts = toTypes(users, 'typescript', { rootName: 'User' });
    expect(ts).toMatch(/export interface User \{/);
    expect(ts).toMatch(/admin: boolean;/);
    expect(toTypes('{"name":"Ada"}', 'python', { variant: 'pydantic' })).toMatch(/class Root\(BaseModel\)/);
    expect(toTypes('{"name":"Ada"}', 'go')).toMatch(/type Root struct/);
  });

  it('rejects an unknown language', () => {
    expect(() => toTypes('{}', 'cobol' as never)).toThrow(/Unknown language/);
  });

  it('JSON Schema', () => {
    const schema = JSON.parse(toSchema('{"email":"ada@example.com","age":36}'));
    expect(schema.$schema).toMatch(/2020-12/);
    expect(schema.properties.email).toMatchObject({ type: 'string', format: 'email' });
    expect(schema.properties.age.type).toBe('integer');
  });
});

describe('reshape and compare', () => {
  it('flatten and unflatten round-trip', () => {
    const flat = flatten('{"a":{"b":[1,2]}}', { indent: 0 });
    expect(flat).toBe('{"a.b.0":1,"a.b.1":2}');
    expect(unflatten(flat, { indent: 0 })).toBe('{"a":{"b":[1,2]}}');
  });

  it('diff lists changes with paths and JSON values', () => {
    expect(diff('{"a":1,"b":2}', '{"a":1,"b":3,"c":{"x":true}}')).toEqual([
      { kind: 'changed', path: '$.b', left: '2', right: '3' },
      { kind: 'added', path: '$.c', right: '{"x":true}' },
    ]);
    expect(diff('[1,2]', '[1,2]')).toEqual([]);
  });

  it('merge: right wins, arrays can be concatenated', () => {
    expect(merge('{"a":1,"n":{"x":1}}', '{"a":2,"n":{"y":2}}', { indent: 0 })).toBe('{"a":2,"n":{"x":1,"y":2}}');
    expect(merge('{"t":[1]}', '{"t":[2]}', { arrays: 'concat', indent: 0 })).toBe('{"t":[1,2]}');
  });
});

describe('lineColumn', () => {
  it('is 1-based', () => {
    expect(lineColumn('ab\ncd', 4)).toEqual({ line: 2, column: 2, position: 4 });
  });
});
