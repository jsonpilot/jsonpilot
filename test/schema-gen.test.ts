import { describe, expect, it } from 'vitest';
import { validateSchema } from './helpers/schema';
import { generateSchema, type SchemaGenOptions } from '../src/convert/schema-gen';
import { parse, toPlain, type JsonObject, type JsonValue } from '../src/json';

const json = (s: string): JsonValue => parse(s).value;
const DEFAULTS: SchemaGenOptions = { draft: '2020-12', requireAll: false, additionalProperties: false, detectFormats: true };
const schemaOf = (v: JsonValue, o: Partial<SchemaGenOptions> = {}) => generateSchema(v, { ...DEFAULTS, ...o }) as JsonObject;
/** Ajv works on plain values, so LosslessNumbers are converted first. */
const validates = (data: JsonValue, schema: JsonValue) => validateSchema(toPlain(data) as JsonValue, schema);
const prop = (schema: JsonObject, ...path: string[]) =>
  path.reduce<JsonObject>((s, key) => (key === '[]' ? (s.items as JsonObject) : ((s.properties as JsonObject)[key] as JsonObject)), schema);

const SAMPLE = json(`{
  "id": 12345678901234567890,
  "ratio": 1.0,
  "count": 3,
  "name": "Ann",
  "email": "ann@example.com",
  "site": "https://example.com/a?b=c#d",
  "born": "1990-02-28",
  "seen": "2024-05-01T10:20:30.5Z",
  "uuid": "123e4567-e89b-12d3-a456-426614174000",
  "ip": "192.168.0.1",
  "tags": ["a", "b"],
  "empty": [],
  "mixed": [1, "x", null, {"a": 1}, [1]],
  "address": {"zip": "02134", "geo": {"lat": 1.5, "lng": -2}},
  "items": [
    {"sku": "x", "price": 9.5, "added": "2024-01-01"},
    {"sku": "y", "price": 3, "note": null, "added": "yesterday"},
    {"sku": "z", "price": 1, "note": "hi", "added": "2024-01-02"}
  ],
  "nothing": null,
  "__proto__": {"x": 1}
}`);

describe('$schema and basics', () => {
  it('uses the right $schema URI per draft', () => {
    expect(schemaOf(SAMPLE).$schema).toBe('https://json-schema.org/draft/2020-12/schema');
    expect(schemaOf(SAMPLE, { draft: 'draft-07' }).$schema).toBe('http://json-schema.org/draft-07/schema#');
  });
  it('handles top-level primitives and arrays', () => {
    expect(schemaOf(json('"x"'), { detectFormats: false })).toEqual({ $schema: 'https://json-schema.org/draft/2020-12/schema', type: 'string' });
    expect(schemaOf(json('null'))).toMatchObject({ type: 'null' });
    expect(schemaOf(json('[]'))).toMatchObject({ type: 'array', items: {} });
    expect(schemaOf(json('[1, 2]'))).toMatchObject({ type: 'array', items: { type: 'integer' } });
  });
  it('keeps "__proto__" as a real property', () => {
    const props = schemaOf(SAMPLE).properties as JsonObject;
    expect(Object.keys(props)).toContain('__proto__');
    expect(Object.getPrototypeOf(props)).toBe(Object.prototype);
  });
});

describe('the generated schema validates its own sample', () => {
  const cases: [string, JsonValue][] = [
    ['rich sample', SAMPLE],
    ['top-level array of objects', json('[{"a": 1}, {"a": 2.5, "b": null}, {"b": "x"}]')],
    ['nested arrays', json('{"m": [[1, 2], [], [3.5]], "o": [[{"a": 1}], [{"b": 2}]]}')],
    ['primitive', json('"2024-01-01"')],
    ['null', json('null')],
    ['empty object', json('{}')],
  ];
  for (const draft of ['2020-12', 'draft-07'] as const) {
    for (const additionalProperties of [false, true]) {
      it.each(cases)(`${draft}, additionalProperties=${additionalProperties}: %s`, (_, sample) => {
        const schema = generateSchema(sample, { draft, requireAll: false, additionalProperties, detectFormats: true });
        const result = validates(sample, schema);
        expect(result).toEqual({ ok: true, draft, warnings: [] });
      });
    }
  }
  it('requireAll still validates a sample whose objects all have the same keys', () => {
    const sample = json('{"a": {"x": 1}, "b": [{"y": 1}, {"y": null}]}');
    expect(validates(sample, generateSchema(sample, { ...DEFAULTS, requireAll: true })).ok).toBe(true);
  });
});

describe('types', () => {
  it('integer vs number uses the written form', () => {
    const s = schemaOf(json('{"i": 3, "big": 12345678901234567890, "f": 1.0, "e": 1e2, "m": [1, 2.5], "n": [1, 2]}'));
    expect(prop(s, 'i').type).toBe('integer');
    expect(prop(s, 'big').type).toBe('integer');
    expect(prop(s, 'f').type).toBe('number');
    expect(prop(s, 'e').type).toBe('number');
    expect(prop(s, 'm', '[]').type).toBe('number');
    expect(prop(s, 'n', '[]').type).toBe('integer');
  });
  it('nullable values add "null" to the type', () => {
    const s = schemaOf(json('[{"a": "x", "o": {"k": 1}}, {"a": null, "o": null}]'), { detectFormats: false });
    expect(prop(s, '[]', 'a').type).toEqual(['string', 'null']);
    expect(prop(s, '[]', 'o')).toMatchObject({ type: ['object', 'null'], properties: { k: { type: 'integer' } } });
  });
  it('null-only and mixed scalar types', () => {
    const s = schemaOf(SAMPLE);
    expect(prop(s, 'nothing').type).toBe('null');
    expect(prop(s, 'tags')).toEqual({ type: 'array', items: { type: 'string' } });
    expect(prop(s, 'empty')).toEqual({ type: 'array', items: {} });
  });
  it('objects and arrays mixed at one position use anyOf', () => {
    const items = prop(schemaOf(SAMPLE), 'mixed', '[]');
    expect(items.anyOf).toEqual([
      { type: 'object', properties: { a: { type: 'integer' } }, required: ['a'], additionalProperties: false },
      { type: 'array', items: { type: 'integer' } },
      { type: ['string', 'integer', 'null'] },
    ]);
  });
});

describe('required and additionalProperties', () => {
  const sample = json('{"rows": [{"a": 1, "b": 2}, {"a": 3}, {"a": 4, "c": null}]}');
  it('keys missing from some items are optional', () => {
    const row = prop(schemaOf(sample), 'rows', '[]');
    expect(row.required).toEqual(['a']);
    expect(Object.keys(row.properties as JsonObject)).toEqual(['a', 'b', 'c']);
    expect(schemaOf(sample).required).toEqual(['rows']);
  });
  it('requireAll marks every seen key required', () => {
    expect(prop(schemaOf(sample, { requireAll: true }), 'rows', '[]').required).toEqual(['a', 'b', 'c']);
  });
  it('additionalProperties: false is set only when disallowed', () => {
    expect(schemaOf(sample).additionalProperties).toBe(false);
    expect(prop(schemaOf(sample), 'rows', '[]').additionalProperties).toBe(false);
    expect('additionalProperties' in schemaOf(sample, { additionalProperties: true })).toBe(false);
  });
  it('the schema rejects unexpected and missing properties', () => {
    const schema = generateSchema(sample, DEFAULTS);
    const extra = validates(json('{"rows": [{"a": 1, "zzz": 1}]}'), schema);
    expect(extra.ok).toBe(false);
    const missing = validates(json('{"rows": [{"b": 1}]}'), schema);
    expect(missing.ok).toBe(false);
    expect(validates(json('{"rows": [{"a": 1, "zzz": 1}]}'), generateSchema(sample, { ...DEFAULTS, additionalProperties: true })).ok).toBe(true);
  });
});

describe('formats', () => {
  it('detects each supported format', () => {
    const s = schemaOf(SAMPLE);
    expect(prop(s, 'email').format).toBe('email');
    expect(prop(s, 'site').format).toBe('uri');
    expect(prop(s, 'born').format).toBe('date');
    expect(prop(s, 'seen').format).toBe('date-time');
    expect(prop(s, 'uuid').format).toBe('uuid');
    expect(prop(s, 'ip').format).toBe('ipv4');
    expect(prop(s, 'name').format).toBeUndefined();
    expect(prop(s, 'address', 'zip').format).toBeUndefined();
  });
  it('only adds a format when every observed value matches', () => {
    const s = schemaOf(SAMPLE);
    expect(prop(s, 'items', '[]', 'added').format).toBeUndefined(); // "yesterday" is not a date
    const ok = schemaOf(json('[{"d": "2024-01-01"}, {"d": "2024-02-29"}]'));
    expect(prop(ok, '[]', 'd').format).toBe('date');
    const mixed = schemaOf(json('["2024-01-01", "2024-01-01T00:00:00Z"]'));
    expect(prop(mixed, '[]').format).toBeUndefined();
  });
  it('rejects look-alikes', () => {
    const s = schemaOf(json('{"d": ["2023-02-29"], "t": ["2024-01-01T25:00:00Z"], "tz": ["2024-01-01T10:00:00"], "ip": ["256.1.1.1"], "u": ["ftp://x.org"], "sp": ["https://a.com/a b"], "e": ["a@b"], "br": ["https://a.com/?r[]=1"], "hh": ["https://a.com/#a#b"], "pc": ["https://a.com/%zz"], "port": ["http://a:b:c"]}'));
    for (const key of ['d', 't', 'tz', 'ip', 'u', 'sp', 'e', 'br', 'hh', 'pc', 'port']) expect(prop(s, key, '[]').format, key).toBeUndefined();
  });
  it('keeps the format on nullable strings and skips it when detection is off', () => {
    expect(prop(schemaOf(json('["a@b.co", null]')), '[]')).toEqual({ type: ['string', 'null'], format: 'email' });
    expect(prop(schemaOf(SAMPLE, { detectFormats: false }), 'email')).toEqual({ type: 'string' });
  });
  it('detected formats pass Ajv format validation', () => {
    const sample = json('{"a": ["x.y+z@sub.example.co.uk"], "b": ["http://user:pw@localhost:8080/p/a%20t;x?q=1&r=/2?#frag/x"], "c": ["2020-02-29T23:59:59+05:30"], "d": ["0.0.0.0"]}');
    const schema = schemaOf(sample);
    expect(prop(schema, 'a', '[]').format).toBe('email');
    expect(prop(schema, 'b', '[]').format).toBe('uri');
    expect(prop(schema, 'c', '[]').format).toBe('date-time');
    expect(prop(schema, 'd', '[]').format).toBe('ipv4');
    expect(validates(sample, schema).ok).toBe(true);
  });
});
