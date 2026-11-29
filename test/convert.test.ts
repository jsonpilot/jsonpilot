import { describe, expect, it } from 'vitest';
import { csvToJson, detectDelimiter, jsonToCsv, parseCSV } from '../src/convert/csv';
import { diffJson } from '../src/convert/diff';
import { mergeJson } from '../src/convert/merge';
import { validateSchema } from './helpers/schema';
import { jsonToXml, toTagName } from '../src/convert/xml';
import { LosslessNumber, parse, stringify, type JsonValue } from '../src/json';

const j = (s: string): JsonValue => parse(s).value;

describe('csv', () => {
  it('parses quotes, newlines and CRLF', () =>
    expect(parseCSV('a,b\r\n"x, y","he said ""hi""\nok"\r\n', ',')).toEqual([['a', 'b'], ['x, y', 'he said "hi"\nok']]));
  it('rejects an unclosed quote', () => expect(() => parseCSV('a,"b', ',')).toThrow(/Unclosed/));
  it('detects delimiters', () => {
    expect(detectDelimiter('a;b;c\n1;2;3')).toBe(';');
    expect(detectDelimiter('a\tb\n1\t2')).toBe('\t');
  });
  it('infers types, keeps zip codes as text, de-duplicates headers', () =>
    expect(csvToJson('id,name,name,zip,ok\n1,Ann,A,02134,true\n', { delimiter: 'auto', header: true, inferTypes: true }).value)
      .toEqual([{ id: 1, name: 'Ann', name_2: 'A', zip: '02134', ok: true }]));
  it('keeps long numeric IDs exact', () => {
    const r = csvToJson('id\n12345678901234567890', { delimiter: ',', header: true, inferTypes: true });
    expect(stringify(r.value)).toBe('[{"id":12345678901234567890}]');
  });
  it('flattens, unions columns and escapes', () =>
    expect(jsonToCsv(j('[{"a":1,"b":{"c":"x,y"}},{"a":2,"d":[1,2]}]'), { delimiter: ',', header: true, flatten: true }).output)
      .toBe('a,b.c,d.0,d.1\n1,"x,y",,\n2,,1,2'));
  it('writes exact numbers', () =>
    expect(jsonToCsv(j('[{"id":12345678901234567890,"p":1.10}]'), { delimiter: ',', header: true, flatten: true }).output)
      .toBe('id,p\n12345678901234567890,1.10'));
  it('empty arrays add no column', () =>
    expect(jsonToCsv(j('[{"a":1,"t":[]},{"a":2,"t":["x"],"o":{}}]'), { delimiter: ',', header: true, flatten: true }).output)
      .toBe('a,t.0\n1,\n2,x'));
  it('round-trips', () => {
    const data = j('[{"name":"A \\"q\\"","note":"line1\\nline2","n":3}]');
    const csv = jsonToCsv(data, { delimiter: ',', header: true, flatten: true }).output;
    expect(csvToJson(csv, { delimiter: ',', header: true, inferTypes: true }).value).toEqual(data);
  });
  it('rejects scalars', () => expect(() => jsonToCsv(5, { delimiter: ',', header: true, flatten: true })).toThrow(/Expected an array/));
});

describe('diff', () => {
  it('reports added/removed/changed by path', () =>
    expect(diffJson(j('{"a":1,"b":[1,2],"x y":true,"o":{"k":"A"}}'), j('{"a":2,"b":[1],"c":null,"o":{"k":"a"}}'), { ignoreCase: true })).toEqual([
      { kind: 'changed', path: '$.a', left: 1, right: 2 },
      { kind: 'removed', path: '$.b[1]', left: 2 },
      { kind: 'removed', path: '$["x y"]', left: true },
      { kind: 'added', path: '$.c', right: null },
    ]));
  it('compares numbers exactly', () => {
    expect(diffJson(j('{"n":1.0}'), j('{"n":1}'))).toEqual([]);
    expect(diffJson(j('{"id":12345678901234567890}'), j('{"id":12345678901234567891}'))).toHaveLength(1);
  });
  it('ignores array order when asked', () => {
    expect(diffJson(j('[1,2,{"a":1}]'), j('[{"a":1},2,1]'), { ignoreArrayOrder: true })).toEqual([]);
    expect(diffJson(j('[1,2,3]'), j('[3,1,4]'), { ignoreArrayOrder: true })).toEqual([{ kind: 'changed', path: '$[1]', left: 2, right: 4 }]);
    expect(diffJson(j('[1,2]'), j('[2,1]'))).toHaveLength(2);
  });
  it('reports type changes once', () =>
    expect(diffJson(j('{"a":[1]}'), j('{"a":{"0":1}}'))).toEqual([{ kind: 'changed', path: '$.a', left: [1], right: { 0: 1 } }]));
});

describe('merge', () => {
  it('deep merges with the right side winning', () =>
    expect(mergeJson(j('{"a":1,"o":{"x":1,"y":1},"t":[1,2]}'), j('{"a":2,"o":{"y":2,"z":3},"t":[2,3]}'), { arrays: 'replace', winner: 'right' }))
      .toEqual({ value: { a: 2, o: { x: 1, y: 2, z: 3 }, t: [2, 3] }, conflicts: 3 }));
  it('supports every array strategy', () => {
    expect(mergeJson(j('{"t":[1,2]}'), j('{"t":[2,3]}'), { arrays: 'union', winner: 'right' }).value).toEqual({ t: [1, 2, 3] });
    expect(mergeJson(j('{"t":[1]}'), j('{"t":[1]}'), { arrays: 'concat', winner: 'right' }).value).toEqual({ t: [1, 1] });
    expect(mergeJson(j('{"t":[{"a":1},5]}'), j('{"t":[{"b":2}]}'), { arrays: 'index', winner: 'right' }).value).toEqual({ t: [{ a: 1, b: 2 }, 5] });
    expect(mergeJson(j('{"a":1}'), j('{"a":2}'), { arrays: 'replace', winner: 'left' })).toEqual({ value: { a: 1 }, conflicts: 1 });
  });
  it('keeps exact numbers and treats 1.0 == 1 as no conflict', () => {
    const r = mergeJson(j('{"id":12345678901234567890,"v":1.0}'), j('{"v":1}'), { arrays: 'replace', winner: 'left' });
    expect(stringify(r.value)).toBe('{"id":12345678901234567890,"v":1.0}');
    expect(r.conflicts).toBe(0);
  });
});

describe('xml (writer)', () => {
  it('sanitizes tag names', () => {
    expect(toTagName('1abc')).toBe('_1abc');
    expect(toTagName('first name')).toBe('first_name');
    expect(toTagName('xmlThing')).toBe('_xmlThing');
  });
  it('writes attributes, text, arrays and nulls', () =>
    expect(jsonToXml(j('{"book":[{"@id":1,"title":"A & B","tags":["x","y"]},{"@id":2,"#text":"hi"}],"none":null}'), { root: 'library', indent: 2, declaration: false }).output)
      .toBe('<library>\n  <book id="1">\n    <title>A &amp; B</title>\n    <tags>x</tags>\n    <tags>y</tags>\n  </book>\n  <book id="2">hi</book>\n  <none/>\n</library>'));
  it('writes exact numbers', () =>
    expect(jsonToXml(j('{"id":12345678901234567890}'), { root: 'r', indent: 0, declaration: false }).output).toBe('<r><id>12345678901234567890</id></r>'));
});

describe('schema', () => {
  const schema = j(JSON.stringify({
    type: 'object', required: ['name', 'age'],
    properties: { name: { type: 'string' }, age: { type: 'integer', minimum: 0 }, email: { type: 'string', format: 'email' }, role: { enum: ['admin', 'user'] } },
    additionalProperties: false,
  }));
  it('accepts valid data', () => expect(validateSchema(j('{"name":"A","age":3}'), schema)).toEqual({ ok: true, draft: 'draft-07', warnings: [] }));
  it('lists errors with paths', () => {
    const r = validateSchema(j('{"age":-1,"email":"nope","role":"x","extra":1}'), schema);
    expect(r.ok).toBe(false);
    const msgs = r.ok ? [] : r.issues.map((i) => `${i.path} ${i.message}`);
    expect(msgs).toContain('$ Missing required property “name”');
    expect(msgs).toContain('$.age Must be >= 0');
    expect(msgs).toContain('$.email Must be a valid email');
  });
  it('detects 2020-12 and builds nested paths', () => {
    const r = validateSchema(j('{"items":[{"id":"x"}]}'), j('{"$schema":"https://json-schema.org/draft/2020-12/schema","properties":{"items":{"type":"array","items":{"properties":{"id":{"type":"number"}}}}}}'));
    expect(r.draft).toBe('2020-12');
    expect(r.ok ? null : r.issues[0]).toMatchObject({ path: '$.items[0].id', message: 'Must be number, got string' });
  });
  it('supports draft-04 (boolean exclusiveMinimum) and draft-06', () => {
    const d4 = j('{"$schema":"http://json-schema.org/draft-04/schema#","type":"number","minimum":5,"exclusiveMinimum":true}');
    expect(validateSchema(5, d4)).toMatchObject({ ok: false, draft: 'draft-04' });
    expect(validateSchema(6, d4)).toMatchObject({ ok: true });
    expect(validateSchema(3, j('{"$schema":"http://json-schema.org/draft-06/schema#","const":3}'))).toMatchObject({ ok: true, draft: 'draft-06' });
  });
  it('warns about unknown keywords (typos)', () => {
    const r = validateSchema(j('{}'), j('{"type":"object","requred":["name"]}'));
    expect(r.ok).toBe(true);
    expect(r.warnings).toEqual(['Unknown keyword “requred” is ignored. Is it a typo?']);
  });
  it('validates big integers as integers', () =>
    expect(validateSchema(j('{"id":12345678901234567890}'), j('{"properties":{"id":{"type":"integer"}}}'))).toMatchObject({ ok: true }));
  it('reuses $id schemas without throwing', () => {
    const s = j('{"$id":"https://x/s","type":"number"}');
    validateSchema(1, s);
    expect(() => validateSchema(1, s)).not.toThrow();
  });
  it('throws for an invalid schema', () => expect(() => validateSchema(1, j('{"type":"nonsense"}'))).toThrow());
});

it('LosslessNumber is exported for consumers', () => expect(new LosslessNumber('1.0').raw).toBe('1.0'));
