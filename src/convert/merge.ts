/* Deep merge of two JSON documents. */
import { canonical, deepEqual, isObject, type JsonObject, type JsonValue } from '../json';

export type ArrayStrategy = 'replace' | 'concat' | 'union' | 'index';
export type Winner = 'right' | 'left';

const setKey = (o: JsonObject, k: string, v: JsonValue) => {
  if (k === '__proto__') Object.defineProperty(o, k, { value: v, writable: true, enumerable: true, configurable: true });
  else o[k] = v;
};

/**
 * Objects are merged key by key, recursively. When both sides have a different
 * non-object value at the same place, `winner` decides which one is kept.
 * Returns the merged value and how many such conflicts were resolved.
 */
export function mergeJson(a: JsonValue, b: JsonValue, opts: { arrays: ArrayStrategy; winner: Winner }) {
  let conflicts = 0;
  const pick = (x: JsonValue, y: JsonValue) => {
    if (!deepEqual(x, y)) conflicts++;
    return opts.winner === 'right' ? y : x;
  };

  function merge(x: JsonValue, y: JsonValue): JsonValue {
    if (isObject(x) && isObject(y)) {
      const out: JsonObject = {};
      for (const k of Object.keys(x)) setKey(out, k, x[k]);
      for (const k of Object.keys(y)) setKey(out, k, Object.prototype.hasOwnProperty.call(x, k) ? merge(x[k], y[k]) : y[k]);
      return out;
    }
    if (Array.isArray(x) && Array.isArray(y)) {
      switch (opts.arrays) {
        case 'concat':
          return [...x, ...y];
        case 'union': {
          const seen = new Set(x.map(canonical));
          return [...x, ...y.filter((v) => !seen.has(canonical(v)))];
        }
        case 'index': {
          const n = Math.max(x.length, y.length);
          return Array.from({ length: n }, (_, i) => (i >= x.length ? y[i] : i >= y.length ? x[i] : merge(x[i], y[i])));
        }
        case 'replace':
          return pick(x, y);
      }
    }
    return pick(x, y);
  }

  return { value: merge(a, b), conflicts };
}
