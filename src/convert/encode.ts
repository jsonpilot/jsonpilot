/* String-level tools: JSON escape/unescape/stringify, Base64, JWT decoding. All UTF-8 safe. */
import { parse, stringify, type JsonValue } from '../json';

/* ---------- Escape / unescape / stringify ---------- */

/** Escape text so it can be pasted inside a JSON (or JS) double-quoted string. */
export function escapeJsonString(text: string, opts: { wrapQuotes: boolean; escapeUnicode: boolean }): string {
  let s = JSON.stringify(text);
  if (opts.escapeUnicode) s = s.replace(/[\u007f-￿]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
  return opts.wrapQuotes ? s : s.slice(1, -1);
}

/**
 * Reverse of escape. Accepts `"…"` (with quotes) or the bare escaped content, and unescapes
 * repeatedly-escaped text (e.g. `\\\"`) up to `levels` times.
 */
export function unescapeJsonString(text: string, opts: { levels: number }): { output: string; levels: number } {
  let s = text.trim();
  let done = 0;
  for (let n = 0; n < Math.max(1, opts.levels); n++) {
    const quoted = s.length >= 2 && s.startsWith('"') && s.endsWith('"') ? s : `"${s.replace(/(^|[^\\])"/g, '$1\\"')}"`;
    let next: unknown;
    try { next = JSON.parse(quoted); } catch (e) {
      if (done) break;
      throw new Error(`Not a valid escaped string: ${(e as Error).message.replace(/^JSON\.parse: /, '')}`);
    }
    if (typeof next !== 'string' || next === s) break;
    s = next;
    done++;
    if (!/\\["\\/bfnrtu]/.test(s) && !(s.startsWith('"') && s.endsWith('"'))) break;
  }
  return { output: s, levels: done };
}

/** JSON document → a single JSON string literal containing it (what JSON.stringify(JSON.stringify(x)) gives). */
export function stringifyJson(text: string, opts: { minify: boolean; indent: number | string }): string {
  const { value } = parse(text);
  return JSON.stringify(stringify(value, opts.minify ? 0 : opts.indent));
}

/* ---------- Base64 ---------- */

export function base64Encode(text: string, opts: { urlSafe: boolean; lineBreaks: boolean }): string {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  let out = btoa(bin);
  if (opts.urlSafe) out = out.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  if (opts.lineBreaks) out = out.replace(/.{1,76}/g, '$&\n').trimEnd();
  return out;
}

export function base64Decode(text: string): string {
  const clean = text.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(clean)) throw new Error('That isn’t valid Base64. It contains characters outside A to Z, a to z, 0 to 9, +, /, - and _');
  const padded = clean + '='.repeat((4 - (clean.length % 4)) % 4);
  let bin: string;
  try { bin = atob(padded); } catch { throw new Error('That isn’t valid Base64. The length or padding is wrong'); }
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new Error('The decoded data is binary, not UTF-8 text');
  }
}

/* ---------- JWT ---------- */

export type JwtInfo = { header: JsonValue; payload: JsonValue; notes: string[] };

const TIME_CLAIMS: Record<string, string> = { exp: 'Expires', iat: 'Issued', nbf: 'Not valid before', auth_time: 'Authenticated' };

function relative(seconds: number, now: number): string {
  const diff = seconds - now;
  const abs = Math.abs(diff);
  const units: [number, string][] = [[86400 * 365, 'year'], [86400 * 30, 'month'], [86400, 'day'], [3600, 'hour'], [60, 'minute'], [1, 'second']];
  const [size, name] = units.find(([s]) => abs >= s) ?? [1, 'second'];
  const n = Math.round(abs / size);
  const label = `${n} ${name}${n === 1 ? '' : 's'}`;
  return diff >= 0 ? `in ${label}` : `${label} ago`;
}

/** Decode (not verify!) a JWT. `now` is injectable for tests (seconds since epoch). */
export function decodeJwt(token: string, now = Math.floor(Date.now() / 1000)): JwtInfo {
  const t = token.trim().replace(/^Bearer\s+/i, '');
  const parts = t.split('.');
  if (parts.length === 5) throw new Error('This looks like an encrypted JWT (JWE). Its payload can’t be read without the key');
  if (parts.length !== 3) throw new Error(`A JWT has 3 parts separated by dots; this has ${parts.length}`);
  const decodePart = (p: string, label: string) => {
    let text: string;
    try { text = base64Decode(p); } catch (e) { throw new Error(`The ${label} isn’t valid Base64URL: ${(e as Error).message}`); }
    try { return parse(text).value; } catch { throw new Error(`The ${label} isn’t valid JSON`); }
  };
  const header = decodePart(parts[0], 'header');
  const payload = decodePart(parts[1], 'payload');
  const notes: string[] = [];
  const h = header as Record<string, unknown>;
  const pl = (payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {}) as Record<string, unknown>;
  if (typeof h.alg === 'string') notes.push(h.alg === 'none' ? '⚠ alg is “none”, so this token is unsigned' : `Algorithm ${h.alg}`);
  for (const [claim, label] of Object.entries(TIME_CLAIMS)) {
    const v = Number(pl[claim]);
    if (pl[claim] !== undefined && Number.isFinite(v)) {
      const when = new Date(v * 1000).toISOString().replace('.000Z', 'Z');
      const expired = claim === 'exp' && v < now ? ' (EXPIRED)' : '';
      notes.push(`${label} ${when} (${relative(v, now)})${expired}`);
    }
  }
  notes.push('Signature not verified. Decoding only reads the token, it doesn’t prove it’s genuine');
  return { header, payload, notes };
}
