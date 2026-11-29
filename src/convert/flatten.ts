/* Flatten nested JSON into single-level dot-notation keys, and back. */
import { isContainer, isObject, type JsonObject, type JsonValue } from '../json';

const setKey = (o: JsonObject, k: string, v: JsonValue) => {
  if (k === '__proto__') Object.defineProperty(o, k, { value: v, writable: true, enumerable: true, configurable: true });
  else o[k] = v;
};

/** {"a":{"b":[1,2]}} → {"a.b.0":1,"a.b.1":2} (or "a.b[0]" with bracket style). Empty containers are kept as {} / []. */
export function flattenJson(value: JsonValue, opts: { separator: string; brackets: boolean }): JsonObject {
  const out: JsonObject = {};
  const sep = opts.separator || '.';
  function walk(v: JsonValue, path: string) {
    if (!isContainer(v)) { setKey(out, path, v); return; }
    const entries: [string, JsonValue, boolean][] = Array.isArray(v)
      ? v.map((x, i) => [String(i), x, true])
      : Object.keys(v).map((k) => [k, v[k], false]);
    if (!entries.length) { if (path) setKey(out, path, Array.isArray(v) ? [] : {}); return; }
    for (const [k, child, isIndex] of entries) {
      const next = !path ? (isIndex && opts.brackets ? `[${k}]` : k) : isIndex && opts.brackets ? `${path}[${k}]` : `${path}${sep}${k}`;
      walk(child, next);
    }
  }
  if (!isContainer(value)) throw new Error('Expected an object or array at the top level');
  walk(value, '');
  return out;
}

/** Reverse of flattenJson. Numeric segments become array indexes. */
export function unflattenJson(value: JsonValue, opts: { separator: string }): JsonValue {
  if (!isObject(value)) throw new Error('Expected a flat object, like {"a.b": 1}');
  const sep = opts.separator || '.';
  const root: { v: JsonValue } = { v: null };
  const esc = sep.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const splitter = new RegExp(`${esc}|\\[(\\d+)\\]`, 'g');

  for (const flatKey of Object.keys(value)) {
    const parts = flatKey.split(splitter).filter((p) => p !== undefined && p !== '');
    let holder: { v: JsonValue } | JsonObject | JsonValue[] = root;
    let key: string | number = 'v';
    for (let i = 0; i < parts.length; i++) {
      const seg = parts[i];
      const nextIsIndex = /^\d+$/.test(seg);
      const container = (holder as Record<string | number, JsonValue>)[key];
      if (!isContainer(container)) (holder as Record<string | number, JsonValue>)[key] = nextIsIndex ? [] : {};
      holder = (holder as Record<string | number, JsonValue>)[key] as JsonObject | JsonValue[];
      key = Array.isArray(holder) && nextIsIndex ? Number(seg) : seg;
    }
    if (holder === root) root.v = value[flatKey];
    else if (Array.isArray(holder)) holder[key as number] = value[flatKey];
    else setKey(holder as JsonObject, String(key), value[flatKey]);
  }
  // Fill holes left by sparse indexes with null so the output is valid JSON.
  const fill = (v: JsonValue): JsonValue => {
    if (Array.isArray(v)) return Array.from({ length: v.length }, (_, i) => (i in v ? fill(v[i]) : null));
    if (isObject(v)) { for (const k of Object.keys(v)) v[k] = fill(v[k]); }
    return v;
  };
  return fill(root.v ?? {});
}
