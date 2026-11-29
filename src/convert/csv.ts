/* CSV ⇄ JSON (RFC 4180: quoted fields, escaped quotes, embedded newlines, CRLF). */
import { isObject, LosslessNumber, stringify, type JsonObject, type JsonValue } from '../json';
import { inferScalar } from './infer';

export type Delimiter = ',' | ';' | '\t' | '|';

/** Pick the delimiter that splits the first few lines most consistently. */
export function detectDelimiter(text: string): Delimiter {
  const sample = text.split(/\r?\n/).slice(0, 10).filter(Boolean);
  let best: Delimiter = ',';
  let bestScore = 0;
  for (const d of [',', ';', '\t', '|'] as Delimiter[]) {
    const counts = sample.map((l) => l.split(d).length - 1);
    const min = Math.min(...counts);
    const consistent = counts.every((c) => c === counts[0]);
    const score = min * (consistent ? 2 : 1);
    if (score > bestScore) { bestScore = score; best = d; }
  }
  return best;
}

export function parseCSV(text: string, delimiter: Delimiter): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let i = 0;
  const n = text.length;

  while (i < n) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
        quoted = false; i++; continue;
      }
      field += c; i++; continue;
    }
    if (c === '"' && field === '') { quoted = true; i++; continue; }
    if (c === delimiter) { row.push(field); field = ''; i++; continue; }
    if (c === '\r' || c === '\n') {
      row.push(field); rows.push(row); row = []; field = '';
      i += c === '\r' && text[i + 1] === '\n' ? 2 : 1;
      continue;
    }
    field += c; i++;
  }
  if (quoted) throw new Error('Unclosed quoted field: a “"” is missing its closing quote');
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  // Drop blank lines.
  return rows.filter((r) => !(r.length === 1 && r[0] === ''));
}

function inferType(v: string): JsonValue {
  return v === '' ? '' : inferScalar(v, { nullWord: true });
}

export function csvToJson(text: string, opts: { delimiter: Delimiter | 'auto'; header: boolean; inferTypes: boolean }) {
  const delimiter = opts.delimiter === 'auto' ? detectDelimiter(text) : opts.delimiter;
  const rows = parseCSV(text, delimiter);
  if (!rows.length) throw new Error('No rows found');
  const cell = (v: string) => (opts.inferTypes ? inferType(v) : v);

  if (!opts.header) return { value: rows.map((r) => r.map(cell)) as JsonValue, rows: rows.length, delimiter };

  const [head, ...body] = rows;
  // Make header names unique and non-empty.
  const seen = new Map<string, number>();
  const keys = head.map((h, i) => {
    const base = h.trim() || `column${i + 1}`;
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return count ? `${base}_${count + 1}` : base;
  });
  const value = body.map((r) => {
    const obj: JsonObject = {};
    keys.forEach((k, i) => {
      if (k === '__proto__') Object.defineProperty(obj, k, { value: cell(r[i] ?? ''), writable: true, enumerable: true, configurable: true });
      else obj[k] = cell(r[i] ?? '');
    });
    return obj;
  });
  return { value: value as JsonValue, rows: body.length, delimiter };
}

/** Flatten nested objects/arrays into dot-notation keys: {a:{b:1}, t:[x]} → {"a.b":1, "t.0":"x"}. */
function flatten(value: JsonValue, prefix: string, out: Record<string, JsonValue>) {
  if (Array.isArray(value) || isObject(value)) {
    const entries = Array.isArray(value) ? value.map((v, i) => [String(i), v] as const) : Object.entries(value);
    // Empty arrays/objects add no columns; their cells are simply left blank.
    if (!entries.length) return;
    for (const [k, v] of entries) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  } else {
    out[prefix] = value;
  }
}

function escapeCell(v: JsonValue, delimiter: string): string {
  let s: string;
  if (v === null || v === undefined) s = '';
  else if (v instanceof LosslessNumber) s = v.raw;
  else if (typeof v === 'object') s = stringify(v);
  else s = String(v);
  return /["\r\n]/.test(s) || s.includes(delimiter) || /^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function jsonToCsv(value: JsonValue, opts: { delimiter: Delimiter; header: boolean; flatten: boolean }) {
  let records: JsonValue[];
  if (Array.isArray(value)) records = value;
  else if (isObject(value)) records = [value];
  else throw new Error('Expected an array of objects (or a single object) at the top level');
  if (!records.length) throw new Error('The array is empty, so there is nothing to convert');

  const d = opts.delimiter;

  // Array of arrays → rows as-is.
  if (records.every(Array.isArray)) {
    const lines = (records as JsonValue[][]).map((r) => r.map((c) => escapeCell(c, d)).join(d));
    return { output: lines.join('\n'), rows: records.length, columns: Math.max(...(records as JsonValue[][]).map((r) => r.length)) };
  }

  const rows: Record<string, JsonValue>[] = records.map((r) => {
    if (!isObject(r)) return { value: r };
    if (!opts.flatten) return r as Record<string, JsonValue>;
    const flat: Record<string, JsonValue> = {};
    flatten(r, '', flat);
    return flat;
  });

  // Union of keys in first-seen order.
  const columns: string[] = [];
  const known = new Set<string>();
  for (const r of rows) for (const k of Object.keys(r)) if (!known.has(k)) { known.add(k); columns.push(k); }

  const lines = rows.map((r) => columns.map((c) => escapeCell(r[c] ?? null, d)).join(d));
  if (opts.header) lines.unshift(columns.map((c) => escapeCell(c, d)).join(d));
  return { output: lines.join('\n'), rows: rows.length, columns: columns.length };
}
