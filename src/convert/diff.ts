/* Structural JSON diff. Objects are compared by key (order ignored); arrays by index,
 * or as unordered collections when `ignoreArrayOrder` is set. Numbers compare exactly. */
import { canonical, isNumber, isObject, numbersEqual, type JsonValue } from '../json';

export type DiffKind = 'added' | 'removed' | 'changed';
export type DiffEntry = { kind: DiffKind; path: string; left?: JsonValue; right?: JsonValue };
export type DiffOptions = { ignoreCase?: boolean; ignoreArrayOrder?: boolean };

/** JSONPath-style path segment: $.name, $["odd key"], $[0] */
function join(path: string, key: string | number): string {
  if (typeof key === 'number') return `${path}[${key}]`;
  return /^[A-Za-z_$][\w$]*$/.test(key) ? `${path}.${key}` : `${path}[${JSON.stringify(key)}]`;
}

export function diffJson(a: JsonValue, b: JsonValue, opts: DiffOptions = {}): DiffEntry[] {
  const out: DiffEntry[] = [];

  const sameScalar = (x: JsonValue, y: JsonValue) => {
    if (isNumber(x) && isNumber(y)) return numbersEqual(x, y);
    if (opts.ignoreCase && typeof x === 'string' && typeof y === 'string') return x.toLowerCase() === y.toLowerCase();
    return x === y;
  };
  // Case-insensitive canonical form (only matters when ignoreCase is on).
  const key = (v: JsonValue) => (opts.ignoreCase ? canonical(v).toLowerCase() : canonical(v));

  function walkUnordered(x: JsonValue[], y: JsonValue[], path: string) {
    // Pair up equal items first; whatever is left over was removed/added (or changed, when both sides have leftovers).
    const pool = new Map<string, number[]>();
    y.forEach((v, j) => { const k = key(v); pool.set(k, [...(pool.get(k) ?? []), j]); });
    const leftovers: number[] = [];
    x.forEach((v, i) => {
      const slots = pool.get(key(v));
      if (slots?.length) slots.shift();
      else leftovers.push(i);
    });
    const unmatchedRight = [...pool.values()].flat().sort((p, q) => p - q);
    const pairs = Math.min(leftovers.length, unmatchedRight.length);
    for (let k = 0; k < pairs; k++) walk(x[leftovers[k]], y[unmatchedRight[k]], join(path, leftovers[k]));
    for (const i of leftovers.slice(pairs)) out.push({ kind: 'removed', path: join(path, i), left: x[i] });
    for (const j of unmatchedRight.slice(pairs)) out.push({ kind: 'added', path: join(path, j), right: y[j] });
  }

  function walk(x: JsonValue, y: JsonValue, path: string) {
    if (Array.isArray(x) && Array.isArray(y)) {
      if (opts.ignoreArrayOrder) return walkUnordered(x, y, path);
      const n = Math.max(x.length, y.length);
      for (let i = 0; i < n; i++) {
        if (i >= x.length) out.push({ kind: 'added', path: join(path, i), right: y[i] });
        else if (i >= y.length) out.push({ kind: 'removed', path: join(path, i), left: x[i] });
        else walk(x[i], y[i], join(path, i));
      }
      return;
    }
    if (isObject(x) && isObject(y)) {
      for (const k of Object.keys(x)) {
        if (!Object.prototype.hasOwnProperty.call(y, k)) out.push({ kind: 'removed', path: join(path, k), left: x[k] });
        else walk(x[k], y[k], join(path, k));
      }
      for (const k of Object.keys(y)) {
        if (!Object.prototype.hasOwnProperty.call(x, k)) out.push({ kind: 'added', path: join(path, k), right: y[k] });
      }
      return;
    }
    const bothScalar = !Array.isArray(x) && !isObject(x) && !Array.isArray(y) && !isObject(y);
    if (!bothScalar || !sameScalar(x, y)) out.push({ kind: 'changed', path, left: x, right: y });
  }

  walk(a, b, '$');
  return out;
}
