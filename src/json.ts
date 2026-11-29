/* Lossless JSON core.
 *
 * Why not JSON.parse/JSON.stringify? They silently change data:
 *   12345678901234567890 → 12345678901234567000   (precision loss)
 *   1.10 → 1.1, 1.0 → 1, 1e2 → 100, -0 → 0         (number text rewritten)
 *   1e400 → null                                    (overflow)
 *   {"a":1,"a":2} → {"a":2}                         (duplicate key dropped, no warning)
 * This parser keeps every number exactly as written and reports duplicate keys.
 * Numbers that survive a round trip unchanged stay plain JS numbers; the rest become
 * LosslessNumber, which carries the original text.
 */

export class LosslessNumber {
  readonly raw: string;
  constructor(raw: string) { this.raw = raw; }
  valueOf(): number { return Number(this.raw); }
  toString(): string { return this.raw; }
  /** Degrades gracefully if something calls JSON.stringify on it anyway. */
  toJSON(): number { return Number(this.raw); }
}

export type JsonValue = null | boolean | number | string | LosslessNumber | JsonValue[] | JsonObject;
export interface JsonObject { [key: string]: JsonValue }

export const isObject = (v: unknown): v is JsonObject =>
  v !== null && typeof v === 'object' && !Array.isArray(v) && !(v instanceof LosslessNumber);
export const isNumber = (v: unknown): v is number | LosslessNumber => typeof v === 'number' || v instanceof LosslessNumber;
export const isContainer = (v: unknown): v is JsonObject | JsonValue[] => Array.isArray(v) || isObject(v);

/** Kind name used in messages and type checks ("object", "array", "number", …). */
export function typeOf(v: JsonValue): 'null' | 'boolean' | 'number' | 'string' | 'array' | 'object' {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  if (v instanceof LosslessNumber || typeof v === 'number') return 'number';
  if (typeof v === 'object') return 'object';
  return typeof v as 'boolean' | 'string';
}

export class JsonSyntaxError extends Error {
  constructor(message: string, public readonly pos: number) { super(message); }
}

export type DuplicateKey = { key: string; pos: number };
export type ParseResult = { value: JsonValue; duplicates: DuplicateKey[] };

const MAX_DEPTH = 5000;

/** Strict RFC 8259 parser. Throws JsonSyntaxError with a friendly message and position. */
export function parse(s: string): ParseResult {
  let i = 0;
  const n = s.length;
  let depth = 0;
  const duplicates: DuplicateKey[] = [];

  const fail = (message: string, at: number = i): never => { throw new JsonSyntaxError(message, at); };
  const eoi = (what?: string) => fail('Unexpected end of input' + (what ? `: missing ${what}` : ''));

  function ws() {
    while (i < n) {
      const c = s.charCodeAt(i);
      if (c === 32 || c === 9 || c === 10 || c === 13) i++;
      else break;
    }
  }

  function value(): JsonValue {
    ws();
    if (i >= n) eoi();
    const c = s.charCodeAt(i);
    if (c === 123) return object();          // {
    if (c === 91) return array();            // [
    if (c === 34) return string();           // "
    if (c === 45 || (c >= 48 && c <= 57)) return number();
    if (s.startsWith('true', i)) { i += 4; return true; }
    if (s.startsWith('false', i)) { i += 5; return false; }
    if (s.startsWith('null', i)) { i += 4; return null; }
    const ch = s[i];
    if (ch === "'") fail('Strings must use double quotes, not single quotes');
    if (ch === '/') fail('Comments are not allowed in JSON');
    if (ch === '“' || ch === '”') fail('Curly “smart” quotes aren’t valid. Use straight double quotes (")');
    if (/[A-Za-z_$]/.test(ch)) {
      const word = /^[A-Za-z_$][\w$]*/.exec(s.slice(i, i + 40))![0];
      if (/^(undefined|NaN|Infinity)$/.test(word)) fail(`“${word}” is not a valid JSON value`);
      if (/^(True|False|None)$/.test(word)) fail(`“${word}” is Python. JSON uses true, false and null`);
      fail(`Unexpected token “${word}”. Strings must be wrapped in double quotes`);
    }
    return fail(`Unexpected character “${ch}”`);
  }

  function enter() { if (++depth > MAX_DEPTH) fail(`Nesting is deeper than ${MAX_DEPTH} levels`); }

  function object(): JsonObject {
    enter();
    i++; ws();
    const obj: JsonObject = {};
    if (s.charCodeAt(i) === 125) { i++; depth--; return obj; }
    for (;;) {
      ws();
      if (i >= n) eoi("'}'");
      if (s.charCodeAt(i) !== 34) {
        const ch = s[i];
        if (ch === '}') fail('Trailing comma before “}” is not allowed');
        if (ch === "'") fail('Property names must use double quotes, not single quotes');
        if (ch === '/') fail('Comments are not allowed in JSON');
        fail('Expected a property name in double quotes');
      }
      const keyPos = i;
      const key = string();
      ws();
      if (s.charCodeAt(i) !== 58) { if (i >= n) eoi("':'"); fail('Expected “:” after property name'); }
      i++;
      const v = value();
      if (Object.prototype.hasOwnProperty.call(obj, key)) duplicates.push({ key, pos: keyPos });
      // Plain assignment of "__proto__" would change the object's prototype instead of adding a key.
      if (key === '__proto__') Object.defineProperty(obj, key, { value: v, writable: true, enumerable: true, configurable: true });
      else obj[key] = v;
      ws();
      const c = s.charCodeAt(i);
      if (c === 44) { i++; continue; }
      if (c === 125) { i++; depth--; return obj; }
      if (i >= n) eoi("'}'");
      fail('Expected “,” or “}” after property value. Is a comma missing?');
    }
  }

  function array(): JsonValue[] {
    enter();
    i++; ws();
    const arr: JsonValue[] = [];
    if (s.charCodeAt(i) === 93) { i++; depth--; return arr; }
    for (;;) {
      arr.push(value());
      ws();
      const c = s.charCodeAt(i);
      if (c === 44) {
        i++; ws();
        if (s.charCodeAt(i) === 93) fail('Trailing comma before “]” is not allowed');
        continue;
      }
      if (c === 93) { i++; depth--; return arr; }
      if (i >= n) eoi("']'");
      fail('Expected “,” or “]” after array item. Is a comma missing?');
    }
  }

  function string(): string {
    const start = i;
    i++;
    let out = '';
    let chunk = i;
    while (i < n) {
      const c = s.charCodeAt(i);
      if (c === 34) { out += s.slice(chunk, i); i++; return out; }
      if (c === 92) {
        out += s.slice(chunk, i);
        const e = s[i + 1];
        switch (e) {
          case '"': out += '"'; break;
          case '\\': out += '\\'; break;
          case '/': out += '/'; break;
          case 'b': out += '\b'; break;
          case 'f': out += '\f'; break;
          case 'n': out += '\n'; break;
          case 'r': out += '\r'; break;
          case 't': out += '\t'; break;
          case 'u': {
            const hex = s.substr(i + 2, 4);
            if (!/^[0-9a-fA-F]{4}$/.test(hex)) fail('Invalid \\u escape: expected 4 hex digits');
            out += String.fromCharCode(parseInt(hex, 16));
            i += 4;
            break;
          }
          default: fail('Invalid escape sequence in string');
        }
        i += 2;
        chunk = i;
        continue;
      }
      if (c === 10) fail('Unterminated string. Line breaks must be escaped as \\n');
      if (c < 32) fail('Control characters must be escaped inside strings');
      i++;
    }
    return fail('Unterminated string', start);
  }

  function number(): number | LosslessNumber {
    const start = i;
    if (s.charCodeAt(i) === 45) i++;
    if (s.charCodeAt(i) === 48) {
      i++;
      if (/\d/.test(s[i] ?? '')) fail('Invalid number (leading zeros are not allowed)', start);
    } else if (/\d/.test(s[i] ?? '')) {
      while (i < n && s.charCodeAt(i) >= 48 && s.charCodeAt(i) <= 57) i++;
    } else {
      fail('Invalid number', start);
    }
    if (s.charCodeAt(i) === 46) {
      i++;
      if (!/\d/.test(s[i] ?? '')) fail('Invalid number: expected digits after the decimal point', start);
      while (i < n && s.charCodeAt(i) >= 48 && s.charCodeAt(i) <= 57) i++;
    }
    if (s[i] === 'e' || s[i] === 'E') {
      i++;
      if (s[i] === '+' || s[i] === '-') i++;
      if (!/\d/.test(s[i] ?? '')) fail('Invalid number: expected digits in the exponent', start);
      while (i < n && s.charCodeAt(i) >= 48 && s.charCodeAt(i) <= 57) i++;
    }
    const raw = s.slice(start, i);
    const num = Number(raw);
    // Keep a plain number only if printing it gives back exactly what was written.
    return String(num) === raw ? num : new LosslessNumber(raw);
  }

  try {
    const v = value();
    ws();
    if (i < n) fail('Unexpected content after the end of the JSON value');
    return { value: v, duplicates };
  } catch (e) {
    if (e instanceof RangeError) throw new JsonSyntaxError('The JSON is nested too deeply to process', i);
    throw e;
  }
}

/**
 * Serialize without changing any value. `indent` is a number of spaces, a string such as "\t",
 * or 0 for compact output. Output matches JSON.stringify formatting for ordinary values.
 */
export function stringify(value: JsonValue, indent: number | string = 0): string {
  const unit = typeof indent === 'number' ? ' '.repeat(Math.max(0, Math.min(indent, 10))) : indent;
  const parts: string[] = [];

  function write(v: JsonValue, pad: string) {
    if (v === null) { parts.push('null'); return; }
    switch (typeof v) {
      case 'boolean': parts.push(v ? 'true' : 'false'); return;
      case 'number': parts.push(Number.isFinite(v) ? String(v) : 'null'); return;
      case 'string': parts.push(JSON.stringify(v)); return;
    }
    if (v instanceof LosslessNumber) { parts.push(v.raw); return; }
    const inner = pad + unit;
    const nl = unit ? '\n' : '';
    if (Array.isArray(v)) {
      if (!v.length) { parts.push('[]'); return; }
      parts.push('[', nl);
      for (let k = 0; k < v.length; k++) {
        if (k) parts.push(',', nl);
        parts.push(inner);
        write(v[k], inner);
      }
      parts.push(nl, pad, ']');
      return;
    }
    const keys = Object.keys(v);
    if (!keys.length) { parts.push('{}'); return; }
    parts.push('{', nl);
    keys.forEach((k, idx) => {
      if (idx) parts.push(',', nl);
      parts.push(inner, JSON.stringify(k), unit ? ': ' : ':');
      write((v as JsonObject)[k], inner);
    });
    parts.push(nl, pad, '}');
  }

  write(value, '');
  return parts.join('');
}

/**
 * Convert to plain JS values for libraries that need them (Ajv, YAML, JSONPath).
 * LosslessNumber → number, or with `{ bigint: true }` integers become exact BigInts.
 */
export function toPlain(v: JsonValue, opts: { bigint?: boolean } = {}): unknown {
  if (v instanceof LosslessNumber) {
    return opts.bigint && /^-?\d+$/.test(v.raw) ? BigInt(v.raw) : Number(v.raw);
  }
  if (Array.isArray(v)) return v.map((x) => toPlain(x, opts));
  if (isObject(v)) {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v)) {
      const val = toPlain(v[k], opts);
      if (k === '__proto__') Object.defineProperty(out, k, { value: val, writable: true, enumerable: true, configurable: true });
      else out[k] = val;
    }
    return out;
  }
  return v;
}

/** Wrap a plain JS value (e.g. from a YAML parser) as JsonValue; unsafe integers stay exact via BigInt text. */
export function fromPlain(v: unknown): JsonValue {
  if (v === null || v === undefined) return null;
  if (typeof v === 'bigint') {
    const n = Number(v);
    return Number.isSafeInteger(n) ? n : new LosslessNumber(v.toString());
  }
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' || typeof v === 'boolean') return v;
  if (v instanceof Date) return v.toISOString();
  if (Array.isArray(v)) return v.map(fromPlain);
  if (typeof v === 'object') {
    const out: JsonObject = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      if (k === '__proto__') Object.defineProperty(out, k, { value: fromPlain(val), writable: true, enumerable: true, configurable: true });
      else out[k] = fromPlain(val);
    }
    return out;
  }
  return String(v);
}

/** Numeric text in canonical form, for comparing numbers exactly (1.0 == 1, but big integers stay exact). */
function numKey(v: number | LosslessNumber): string {
  const raw = v instanceof LosslessNumber ? v.raw : String(v);
  if (/^-?\d+$/.test(raw)) return BigInt(raw).toString();
  const num = Number(raw);
  return Number.isFinite(num) ? String(num) : raw.toLowerCase();
}

export function numbersEqual(a: number | LosslessNumber, b: number | LosslessNumber): boolean {
  return numKey(a) === numKey(b);
}

/** Order-independent canonical text: object keys sorted, numbers normalized. Used for equality/dedup. */
export function canonical(v: JsonValue): string {
  if (isNumber(v)) return numKey(v);
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  if (isObject(v)) return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}';
  return JSON.stringify(v);
}

export const deepEqual = (a: JsonValue, b: JsonValue) => canonical(a) === canonical(b);
