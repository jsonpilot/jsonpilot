/* JSON sample → JSON Schema ("generate a schema from this JSON").
 *
 * All samples at a position are merged first (array items become one schema: union of keys,
 * a key missing from some items is optional), then the merged shape is printed as a schema.
 */
import { isObject, LosslessNumber, typeOf, type JsonObject, type JsonValue } from '../json';

export type SchemaGenOptions = { draft: '2020-12' | 'draft-07'; requireAll: boolean; additionalProperties: boolean; detectFormats: boolean };

const SCHEMA_URI: Record<SchemaGenOptions['draft'], string> = {
  '2020-12': 'https://json-schema.org/draft/2020-12/schema',
  'draft-07': 'http://json-schema.org/draft-07/schema#',
};

type Shape = {
  nul: boolean;
  bool: boolean;
  int: boolean;
  float: boolean;
  str: boolean;
  /** undefined = no string seen yet; null = strings seen that don't share one format. */
  format?: string | null;
  arr?: Shape;
  obj?: { count: number; fields: Map<string, { seen: number; shape: Shape }> };
};

const newShape = (): Shape => ({ nul: false, bool: false, int: false, float: false, str: false });

/** Integer only if written as one: `1.0` and `1e2` are numbers, big integers stay integers. */
const isIntegerText = (v: number | LosslessNumber) => /^-?\d+$/.test(v instanceof LosslessNumber ? v.raw : String(v));

/* Formats. Patterns follow ajv-formats ("full" mode) so a detected format always validates. */

const DAYS = [0, 31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
function validDate(y: number, m: number, d: number): boolean {
  if (m < 1 || m > 12 || d < 1) return false;
  const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
  return d <= (m === 2 && !leap ? 28 : DAYS[m]);
}
function isDate(s: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  return !!m && validDate(+m[1], +m[2], +m[3]);
}
function isDateTime(s: string): boolean {
  const m = /^(\d{4}-\d{2}-\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(\.\d+)?([Zz]|[+-](\d{2}):(\d{2}))$/.exec(s);
  if (!m || !isDate(m[1])) return false;
  if (+m[2] > 23 || +m[3] > 59 || +m[4] > 59) return false;
  return m[7] === undefined || (+m[7] <= 23 && +m[8] <= 59);
}
const EMAIL = /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;
/** http(s) URLs shaped like ajv-formats' "uri" pattern: [userinfo@]host[:port], then path, ?query, #fragment. */
const PCHAR = "(?:[A-Za-z0-9\\-._~!$&'()*+,;=:@]|%[0-9A-Fa-f]{2})";
const URI = new RegExp(
  '^https?://' +
    "(?:(?:[A-Za-z0-9\\-._~!$&'()*+,;=:]|%[0-9A-Fa-f]{2})*@)?" + // userinfo
    "(?:[A-Za-z0-9\\-._~!$&'()*+,;=]|%[0-9A-Fa-f]{2})+" + // host
    '(?::\\d*)?' + // port
    `(?:/${PCHAR}*)*` + // path
    `(?:\\?(?:${PCHAR}|[/?])*)?` + // query
    `(?:#(?:${PCHAR}|[/?])*)?$`, // fragment
);

function formatOf(s: string): string | null {
  if (isDateTime(s)) return 'date-time';
  if (isDate(s)) return 'date';
  if (UUID.test(s)) return 'uuid';
  if (IPV4.test(s)) return 'ipv4';
  if (EMAIL.test(s)) return 'email';
  if (URI.test(s)) return 'uri';
  return null;
}

function addSample(s: Shape, v: JsonValue, detectFormats: boolean): void {
  if (Array.isArray(v)) {
    const items = (s.arr ??= newShape());
    for (const el of v) addSample(items, el, detectFormats);
    return;
  }
  if (isObject(v)) {
    const o = (s.obj ??= { count: 0, fields: new Map() });
    o.count++;
    for (const key of Object.keys(v)) {
      let f = o.fields.get(key);
      if (!f) o.fields.set(key, (f = { seen: 0, shape: newShape() }));
      f.seen++;
      addSample(f.shape, v[key], detectFormats);
    }
    return;
  }
  switch (typeOf(v)) {
    case 'null': s.nul = true; break;
    case 'boolean': s.bool = true; break;
    case 'number': if (isIntegerText(v as number | LosslessNumber)) s.int = true; else s.float = true; break;
    case 'string': {
      s.str = true;
      if (detectFormats && s.format !== null) {
        const f = formatOf(v as string);
        s.format = s.format === undefined || s.format === f ? f : null;
      }
      break;
    }
  }
}

/** Assign a key without letting "__proto__" change the object's prototype. */
function put(o: JsonObject, key: string, value: JsonValue): void {
  if (key === '__proto__') Object.defineProperty(o, key, { value, writable: true, enumerable: true, configurable: true });
  else o[key] = value;
}

function toSchema(s: Shape, opts: SchemaGenOptions): JsonObject {
  const simple: string[] = [];
  if (s.str) simple.push('string');
  if (s.int || s.float) simple.push(s.float ? 'number' : 'integer');
  if (s.bool) simple.push('boolean');

  const containers: JsonObject[] = [];
  if (s.obj) {
    const properties: JsonObject = {};
    const required: string[] = [];
    for (const [key, f] of s.obj.fields) {
      put(properties, key, toSchema(f.shape, opts));
      if (opts.requireAll || f.seen === s.obj.count) required.push(key);
    }
    const o: JsonObject = { type: 'object', properties };
    if (required.length) o.required = required;
    if (!opts.additionalProperties) o.additionalProperties = false;
    containers.push(o);
  }
  if (s.arr) containers.push({ type: 'array', items: toSchema(s.arr, opts) });

  const typeList = (names: string[]): JsonValue => (names.length === 1 ? names[0] : names);
  const withFormat = (o: JsonObject): JsonObject => {
    if (s.str && typeof s.format === 'string') o.format = s.format;
    return o;
  };
  if (s.nul) simple.push('null');

  if (!containers.length) return simple.length ? withFormat({ type: typeList(simple) }) : {};
  if (containers.length === 1) {
    // Object/array keywords only apply to their own type, so one schema can also allow the simple types.
    const [c] = containers;
    if (!simple.length) return c;
    const { type, ...rest } = c;
    return withFormat({ type: [type as string, ...simple], ...rest });
  }
  // Both objects and arrays were seen: keep their keywords apart with anyOf.
  const anyOf: JsonValue[] = [...containers];
  if (simple.length) anyOf.push(withFormat({ type: typeList(simple) }));
  return { anyOf };
}

export function generateSchema(value: JsonValue, opts: SchemaGenOptions): JsonValue {
  const shape = newShape();
  addSample(shape, value, opts.detectFormats);
  return { $schema: SCHEMA_URI[opts.draft], ...toSchema(shape, opts) };
}
