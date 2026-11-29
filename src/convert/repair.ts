/* JSON repair and JSONC/JSON5 → JSON conversion.
 *
 * One tolerant recursive-descent pass over the original text. Everything that is already fine is
 * copied through verbatim (whitespace, number text, escapes), and only the broken bits are rewritten,
 * so the output is the user's own document with minimal edits. Every edit is recorded as a fix whose
 * `pos` is an offset into the original input.
 *
 * The parser never copies text: it records edits (replace `d` chars at offset `p` with `s`) against the
 * original, and the output is assembled once at the end. Unchanged regions cost nothing, and an
 * insertion can be placed after the fact — e.g. a missing comma or bracket goes directly after the
 * previous value (remembered as an offset), not after the whitespace that follows it.
 *
 * Ambiguous cases, decided on purpose:
 * - Truncated input: an unterminated string is closed; a dangling `,` is dropped; a property whose
 *   name is complete but whose value is missing (`"key":`) gets `null` so no key the user wrote is
 *   lost; a property whose *name* was cut off (`"ke`) is dropped, because inventing a key from a
 *   fragment would be worse; a cut-off `tr`/`fa`/`nu` is completed to true/false/null; open `{`/`[`
 *   are closed innermost-first.
 * - Quotes inside strings (`"he said "hi""`): a quote only ends a string when what follows could
 *   follow a string — `,` (itself followed by something sensible), `:`, `}`, `]`, a comment, a line
 *   break, end of input, another string after whitespace, or `name:` in an object. Otherwise it is
 *   kept as content and escaped. If that guess makes a string run to the end of the input across
 *   lines, the string is re-read ending at the first rejected quote.
 */
import { parse } from '../json';

export type RepairFix = { pos: number; message: string }; // pos = offset in the ORIGINAL input text
export type RepairResult = { output: string; fixes: RepairFix[]; changed: boolean };

type Mode = 'repair' | 'jsonc' | 'json5';
type Ctx = 'key' | 'obj' | 'arr' | 'top';
type Kind =
  | 'comment' | 'hashComment' | 'trailingComma' | 'extraComma' | 'missingComma' | 'missingColon' | 'missingValue'
  | 'singleQuote' | 'otherQuote' | 'innerQuote' | 'unquotedKey' | 'python' | 'literalCase' | 'undefined' | 'nonFinite'
  | 'number5' | 'leadingZero' | 'invalidNumber' | 'escape5' | 'badEscape' | 'rawNewline' | 'rawControl'
  | 'truncated' | 'unterminated' | 'mismatch' | 'unexpected' | 'bareword' | 'wrapper' | 'concat' | 'ws' | 'bom';

const ALLOWED: Record<'jsonc' | 'json5', ReadonlySet<Kind>> = {
  jsonc: new Set<Kind>(['comment', 'trailingComma', 'bom']),
  json5: new Set<Kind>(['comment', 'trailingComma', 'bom', 'ws', 'singleQuote', 'unquotedKey', 'number5', 'nonFinite', 'escape5', 'rawControl']),
};

/** What is wrong, phrased for the error thrown by jsoncToJson when a fix isn't allowed in that mode. */
const PROBLEM: Record<Kind, string> = {
  comment: 'Comment',
  hashComment: '“#” comments are not allowed',
  trailingComma: 'Trailing comma',
  extraComma: 'Unexpected comma',
  missingComma: 'Missing comma between values',
  missingColon: 'Expected “:” after property name',
  missingValue: 'Missing value',
  singleQuote: 'Strings must use double quotes, not single quotes',
  otherQuote: 'Strings must use straight double quotes (")',
  innerQuote: 'Unescaped quote inside string',
  unquotedKey: 'Property names must be wrapped in double quotes',
  python: 'True/False/None are Python. JSON uses true, false and null',
  literalCase: 'true, false and null must be lowercase',
  undefined: '“undefined” is not a valid value',
  nonFinite: 'NaN and Infinity are not valid JSON numbers',
  number5: 'Invalid number',
  leadingZero: 'Numbers can’t have leading zeros',
  invalidNumber: 'Invalid number',
  escape5: 'Invalid escape sequence in string',
  badEscape: 'Invalid escape sequence in string',
  rawNewline: 'Line breaks inside strings must be escaped as \\n',
  rawControl: 'Control characters inside strings must be escaped',
  truncated: 'Unexpected end of input',
  unterminated: 'Unterminated string',
  mismatch: 'Mismatched bracket',
  unexpected: 'Unexpected character',
  bareword: 'Unexpected word. Strings must be wrapped in double quotes',
  wrapper: 'Unexpected content after the end of the JSON value',
  concat: 'Unexpected content after the end of the JSON value',
  ws: 'Non-standard whitespace character',
  bom: 'Byte-order mark',
};

const LITERALS = new Set(['true', 'false', 'null', 'True', 'False', 'None', 'undefined', 'NaN', 'Infinity']);

const isDigit = (c: number) => c >= 48 && c <= 57;
const isHexCode = (c: number) => isDigit(c) || (c >= 65 && c <= 70) || (c >= 97 && c <= 102);
const isWsCode = (c: number) => c === 32 || c === 10 || c === 13 || c === 9;
const isOddSpace = (c: number) =>
  c === 0x0b || c === 0x0c || c === 0xa0 || c === 0xfeff || c === 0x1680 || (c >= 0x2000 && c <= 0x200a) ||
  c === 0x2028 || c === 0x2029 || c === 0x202f || c === 0x205f || c === 0x3000;
const isQuoteCode = (c: number) => c === 34 || c === 39 || c === 96 || (c >= 0x2018 && c <= 0x2019) || (c >= 0x201c && c <= 0x201d);
const NON_ASCII_ID = /[\p{L}\p{N}\p{Mn}\p{Mc}\p{Pc}]/u;
const isIdStart = (c: number) =>
  (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 36 ||
  (c > 127 && !isOddSpace(c) && !isQuoteCode(c) && ((c >= 0xd800 && c <= 0xdfff) || /\p{L}/u.test(String.fromCharCode(c))));
const isIdPart = (c: number) =>
  isIdStart(c) || isDigit(c) || (c > 127 && !isOddSpace(c) && !isQuoteCode(c) && NON_ASCII_ID.test(String.fromCharCode(c)));

/** Shorten user text for use inside a fix message. */
function short(s: string, max = 30): string {
  const one = s.length <= max && !/\s/.test(s) ? s : s.replace(/\s+/g, ' ');
  return one.length > max ? one.slice(0, max - 1) + '…' : one;
}

function lineCol(text: string, pos: number): { line: number; col: number } {
  let line = 1;
  let last = -1;
  for (let k = 0; k < pos && k < text.length; k++) if (text.charCodeAt(k) === 10) { line++; last = k; }
  return { line, col: pos - last };
}

function escapeCtl(c: number): string {
  if (c === 10) return '\\n';
  if (c === 13) return '\\r';
  if (c === 9) return '\\t';
  if (c === 8) return '\\b';
  if (c === 12) return '\\f';
  return '\\u' + c.toString(16).padStart(4, '0');
}

type Region = { start: number; end: number; skipLeading: boolean; trimTail: boolean; fixes: RepairFix[] };

/** The core pass. Returns the repaired text and the fixes made (unsorted). */
function run(text: string, mode: Mode, region: Region): { output: string; fixes: RepairFix[] } {
  const strict = mode !== 'repair';
  const n = region.end;
  let i = region.start;
  let cut = n; // output stops here (text after the JSON is dropped)
  // Edits to the original text, as parallel arrays (no per-edit objects): replace eDel[k] characters at
  // ePos[k] with eStr[k]; eDel 0 = pure insertion.
  const ePos: number[] = [];
  const eDel: number[] = [];
  const eStr: string[] = [];
  const fixes: RepairFix[] = [];
  const stack: number[] = []; // open containers: 123 = {, 91 = [

  const edit = (p: number, d: number, s: string) => { ePos.push(p); eDel.push(d); eStr.push(s); };
  const editCount = () => ePos.length;
  const truncateEdits = (len: number) => { ePos.length = len; eDel.length = len; eStr.length = len; };
  let strDone = 0; // bit flags: one fix per kind per string
  const once = (bit: number, pos: number, kind: Kind, message: string) => {
    if (!(strDone & bit)) { strDone |= bit; fix(pos, kind, message); }
  };

  function fix(pos: number, kind: Kind, message: string, problem?: string) {
    if (strict && !ALLOWED[mode as 'jsonc' | 'json5'].has(kind)) {
      const { line, col } = lineCol(text, pos);
      throw new Error(`${problem ?? PROBLEM[kind]} at line ${line}, column ${col}. This is not valid ${mode === 'json5' ? 'JSON5' : 'JSONC'}.`);
    }
    fixes.push({ pos, message });
  }

  // ---------- whitespace and comments ----------

  function skipWs() {
    let seg = i;
    while (i < n) {
      const c = text.charCodeAt(i);
      if (isWsCode(c)) { i++; continue; }
      if (c === 47 && i + 1 < n) {
        const d = text.charCodeAt(i + 1);
        if (d !== 47 && d !== 42) break;
        seg = comment(seg, d === 42);
        continue;
      }
      if (c === 35 && !strict) { seg = comment(seg, false); continue; }
      if (isOddSpace(c)) {
        if (c === 0xfeff) fix(i, 'bom', 'Removed byte-order mark');
        else fix(i, 'ws', 'Removed non-standard whitespace character');
        edit(i, 1, '');
        i++;
        seg = i;
        continue;
      }
      break;
    }
  }

  /** Removes the comment at i, keeping the layout tidy. Returns the new segment start (= new i). */
  function comment(seg: number, block: boolean): number {
    const cs = i;
    let e: number;
    let unterminated = false;
    if (block) {
      const k = text.indexOf('*/', cs + 2);
      if (k < 0 || k + 2 > n) { e = n; unterminated = true; } else e = k + 2;
    } else {
      e = cs;
      while (e < n) { const ch = text.charCodeAt(e); if (ch === 10 || ch === 13) break; e++; }
    }
    fix(cs, text.charCodeAt(cs) === 35 ? 'hashComment' : 'comment', unterminated ? 'Removed unterminated comment' : 'Removed comment',
      unterminated ? 'Unterminated comment' : undefined);

    // Back over spaces/tabs before the comment: is the comment alone on its line?
    let k = cs - 1;
    while (k >= seg && (text.charCodeAt(k) === 32 || text.charCodeAt(k) === 9)) k--;
    const lineOnly = k >= seg
      ? text.charCodeAt(k) === 10 || text.charCodeAt(k) === 13
      : seg === region.start || text.charCodeAt(seg - 1) === 10 || text.charCodeAt(seg - 1) === 13;
    let f = e;
    while (f < n && (text.charCodeAt(f) === 32 || text.charCodeAt(f) === 9)) f++;
    const endsLine = f >= n || text.charCodeAt(f) === 10 || text.charCodeAt(f) === 13;
    let from: number;
    if (endsLine) {
      // Drop the spaces before the comment too; for a comment-only line drop the whole line.
      from = k + 1;
      if (lineOnly && f < n) f += text.charCodeAt(f) === 13 && text.charCodeAt(f + 1) === 10 ? 2 : 1;
      i = f;
    } else {
      from = cs;
      // Content follows on the same line: avoid leaving a double space behind.
      i = cs > seg && (text.charCodeAt(cs - 1) === 32 || text.charCodeAt(cs - 1) === 9) ? f : e;
    }
    edit(from, i - from, '');
    return i;
  }

  // ---------- values ----------

  function parseValue(ctx: Ctx) {
    const c = text.charCodeAt(i);
    if (c === 123 || c === 91) return parseContainer(c === 123);
    if (isQuoteCode(c)) { parseString(ctx, -1); return; }
    if (isDigit(c) || c === 45 || c === 43 || c === 46) return parseNumber();
    if (isIdStart(c)) return parseWord();
    return parseBare(i);
  }

  function parseContainer(isObj: boolean) {
    const closeCh = isObj ? 125 : 93;
    const closeStr = isObj ? '}' : ']';
    const open = i;
    i++;
    stack.push(isObj ? 123 : 91);
    let lastEnd = open + 1; // just after the last value (or after the opening bracket)
    let afterLast = editCount(); // edits made after the last value are only whitespace/comma/member edits
    let commaPos = -1; // a comma not yet followed by a member
    let expecting = true; // at the start, or right after a comma
    let count = 0;

    const dropPendingComma = (kind: Kind, message: string) => {
      if (commaPos >= 0) { edit(commaPos, 1, ''); fix(commaPos, kind, message); commaPos = -1; }
    };
    const close = (pos: number, kind: Kind) => {
      fix(pos, kind, `Added missing \`${closeStr}\``, kind === 'truncated' ? `Unexpected end of input: missing “${closeStr}”` : undefined);
      edit(lastEnd, 0, closeStr);
      stack.pop();
    };

    for (;;) {
      skipWs();
      if (i >= n) {
        dropPendingComma('truncated', 'Removed trailing comma at the end of the input');
        return close(n, 'truncated');
      }
      const c = text.charCodeAt(i);
      if (c === 125 || c === 93) {
        dropPendingComma('trailingComma', 'Removed trailing comma');
        if (c === closeCh) { i++; stack.pop(); return; }
        // Wrong kind of bracket. If it closes an outer container, our closer is just missing; else it's a typo.
        if (stack.lastIndexOf(c === 125 ? 123 : 91) >= 0) return close(i, 'mismatch');
        fix(i, 'mismatch', `Replaced \`${text[i]}\` with \`${closeStr}\``);
        edit(i, 1, closeStr);
        i++;
        stack.pop();
        return;
      }
      if (c === 44) {
        if (expecting) { fix(i, 'extraComma', count ? 'Removed extra comma' : 'Removed leading comma'); edit(i, 1, ''); i++; continue; }
        commaPos = i;
        i++;
        expecting = true;
        continue;
      }
      if (c === 58 || c === 59) { fix(i, 'unexpected', `Removed unexpected \`${text[i]}\``); edit(i, 1, ''); i++; continue; }

      const needComma = !expecting;
      if (isObj) {
        const fixMark = fixes.length;
        const memberStart = i;
        const key = parseKey();
        if (key === null) continue;
        if (key.truncated) {
          // The property name itself was cut off: drop the fragment (and everything after the last value).
          truncateEdits(afterLast);
          fixes.length = fixMark;
          if (commaPos >= 0) { fix(commaPos, 'truncated', 'Removed trailing comma at the end of the input'); commaPos = -1; }
          fix(memberStart, 'truncated', `Removed incomplete property \`${short(key.name)}\` at the end of the input`);
          edit(lastEnd, n - lastEnd, '');
          i = n;
          continue; // next turn hits the end and closes
        }
        const name = '`' + short(key.name) + '`';
        const keyEnd = i;
        skipWs();
        let valueEnd = -1; // set when we supply `null` ourselves
        if (i < n && text.charCodeAt(i) === 58) i++;
        else if (i >= n) {
          edit(keyEnd, 0, ': null'); valueEnd = keyEnd;
          fix(n, 'truncated', `Added \`null\` for ${name}, whose value was cut off`);
        } else if (text.charCodeAt(i) === 44 || text.charCodeAt(i) === 125 || text.charCodeAt(i) === 93) {
          edit(keyEnd, 0, ': null'); valueEnd = keyEnd;
          fix(i, 'missingValue', `Added missing value (\`null\`) for ${name}`);
        } else {
          edit(keyEnd, 0, ':');
          fix(i, 'missingColon', `Added missing colon after ${name}`);
        }
        if (valueEnd < 0) {
          const colonEnd = i;
          skipWs();
          const v = text.charCodeAt(i);
          if (i >= n || v === 44 || v === 125 || v === 93) {
            valueEnd = colonEnd < n && text.charCodeAt(colonEnd) === 32 ? colonEnd + 1 : colonEnd;
            edit(valueEnd, 0, 'null');
            if (i >= n) fix(n, 'truncated', `Added \`null\` for ${name}, whose value was cut off`);
            else fix(i, 'missingValue', `Added missing value (\`null\`) for ${name}`);
          } else parseValue('obj');
        }
        if (needComma) { edit(lastEnd, 0, ','); fix(lastEnd, 'missingComma', 'Added missing comma'); }
        lastEnd = valueEnd >= 0 ? valueEnd : i;
      } else {
        parseValue('arr');
        if (needComma) { edit(lastEnd, 0, ','); fix(lastEnd, 'missingComma', 'Added missing comma'); }
        lastEnd = i;
      }
      afterLast = editCount();
      expecting = false;
      commaPos = -1;
      count++;
    }
  }

  /** Property name. Returns null if the character at i was dropped instead. */
  function parseKey(): { name: string; truncated: boolean } | null {
    const c = text.charCodeAt(i);
    if (isQuoteCode(c)) return parseString('key', -1);
    const start = i;
    if (strict) {
      if (!isIdStart(c)) fix(i, 'unexpected', '', 'Expected a property name in double quotes');
      let j = i + 1;
      while (j < n && isIdPart(text.charCodeAt(j))) j++;
      const name = text.slice(start, j);
      fix(start, 'unquotedKey', `Quoted property name \`${short(name)}\``);
      edit(start, j - start, JSON.stringify(name));
      i = j;
      return { name, truncated: false };
    }
    if (c === 123 || c === 91) {
      fix(i, 'unexpected', `Removed unexpected \`${text[i]}\` where a property name was expected`);
      edit(i, 1, '');
      i++;
      return null;
    }
    let j = i;
    while (j < n) {
      const d = text.charCodeAt(j);
      if (d === 58 || d === 44 || d === 123 || d === 125 || d === 91 || d === 93 || d === 10 || d === 13 || isQuoteCode(d)) break;
      if (d === 47 && j > start && (text.charCodeAt(j + 1) === 47 || text.charCodeAt(j + 1) === 42)) break;
      j++;
    }
    let e = j;
    while (e > start && isWsCode(text.charCodeAt(e - 1))) e--;
    if (e === start) { fix(i, 'unexpected', `Removed unexpected \`${text[i]}\``); edit(i, 1, ''); i++; return null; }
    const name = text.slice(start, e);
    i = e;
    if (j >= n) return { name, truncated: true };
    fix(start, 'unquotedKey', `Quoted property name \`${short(name)}\``);
    edit(start, e - start, JSON.stringify(name));
    return { name, truncated: false };
  }

  /** Is a quote at k-1 really the end of the string? (Repair mode heuristic.) */
  function isStringEnd(k: number, ctx: Ctx): boolean {
    let m = k;
    let nl = false;
    while (m < n) {
      const c = text.charCodeAt(m);
      if (c === 32 || c === 9) m++;
      else if (c === 10 || c === 13) { nl = true; m++; }
      else break;
    }
    if (m >= n) return true;
    const c = text.charCodeAt(m);
    if (c === 58 || c === 125 || c === 93) return true;
    if (c === 47 && (text.charCodeAt(m + 1) === 47 || text.charCodeAt(m + 1) === 42)) return true;
    if (nl) return true;
    if (c === 44) return ctx === 'key' || afterCommaOk(m + 1, ctx);
    if (ctx === 'key') return m > k; // `"a" 1` — a missing colon is likelier than a quote inside a key
    if (isQuoteCode(c)) return m > k;
    if ((c === 123 || c === 91) && m > k) return true;
    if (ctx === 'obj' && isIdStart(c)) return identThenColon(m);
    return false;
  }

  function identThenColon(m: number): boolean {
    let p = m;
    while (p < n && isIdPart(text.charCodeAt(p))) p++;
    while (p < n && (text.charCodeAt(p) === 32 || text.charCodeAt(p) === 9)) p++;
    return text.charCodeAt(p) === 58;
  }

  function afterCommaOk(p: number, ctx: Ctx): boolean {
    while (p < n && isWsCode(text.charCodeAt(p))) p++;
    if (p >= n) return true;
    const c = text.charCodeAt(p);
    if (c === 125 || c === 93 || isQuoteCode(c)) return true;
    if (c === 47 && (text.charCodeAt(p + 1) === 47 || text.charCodeAt(p + 1) === 42)) return true;
    if (ctx === 'obj') return (isIdStart(c) || isDigit(c)) && identThenColon(p);
    if (c === 123 || c === 91 || c === 45 || isDigit(c)) return true;
    if (isIdStart(c)) {
      let q = p;
      while (q < n && isIdPart(text.charCodeAt(q))) q++;
      return LITERALS.has(text.slice(p, q));
    }
    return false;
  }

  /** After a raw line break inside a string: should the string be closed here? (rest is blank, or next line is clearly new syntax) */
  function endsAtLineBreak(j: number, ctx: Ctx): { end: boolean; truncated: boolean } {
    let m = j;
    while (m < n && isWsCode(text.charCodeAt(m))) m++;
    if (m >= n) return { end: true, truncated: true };
    if (ctx !== 'obj') return { end: ctx === 'arr' && text.charCodeAt(m) === 93, truncated: false };
    const c = text.charCodeAt(m);
    if (c === 125) return { end: true, truncated: false };
    if (c === 34 || c === 39) {
      const limit = Math.min(n, m + 200);
      let p = m + 1;
      while (p < limit && text.charCodeAt(p) !== c && text.charCodeAt(p) !== 10) p++;
      if (p >= limit || text.charCodeAt(p) !== c) return { end: false, truncated: false };
      p++;
      while (p < n && (text.charCodeAt(p) === 32 || text.charCodeAt(p) === 9)) p++;
      return { end: text.charCodeAt(p) === 58, truncated: false };
    }
    return { end: false, truncated: false };
  }

  function parseString(ctx: Ctx, forceEnd: number): { name: string; truncated: boolean } {
    const start = i;
    const editMark = editCount();
    const fixMark = fixes.length;
    strDone = 0;
    const q = text.charCodeAt(i);
    let c1 = q, c2 = -1, c3 = -1;
    if (q === 0x201c || q === 0x201d) { c1 = 0x201d; c2 = 0x201c; c3 = 34; }
    else if (q === 0x2018 || q === 0x2019) { c1 = 0x2019; c2 = 0x2018; }
    if (q !== 34) {
      if (q === 39) fix(start, 'singleQuote', 'Replaced single quotes with double quotes');
      else if (q === 96) fix(start, 'otherQuote', 'Replaced backticks with double quotes', 'Strings must use double quotes, not backticks');
      else fix(start, 'otherQuote', 'Replaced curly quotes with double quotes', 'Curly “smart” quotes aren’t valid. Use straight double quotes (")');
      edit(start, 1, '"');
    }

    let j = i + 1;
    let firstRejected = -1;
    let end = -1;
    let truncated = false;

    while (j < n) {
      if (j === forceEnd) { end = j; break; }
      const c = text.charCodeAt(j);
      if (c === c1 || c === c2 || c === c3) {
        if (strict || q === 96 || isStringEnd(j + 1, ctx)) { end = j; break; }
        if (firstRejected < 0) firstRejected = j;
        if (c === 34) { edit(j, 1, '\\"'); once(1, j, 'innerQuote', 'Escaped quote inside string'); }
        j++;
        continue;
      }
      if (c === 34) { edit(j, 1, '\\"'); j++; continue; } // " inside a '…' or “…” string
      if (c === 92) {
        if (j + 1 >= n) { edit(j, 1, ''); j++; continue; } // dangling backslash at the very end
        const e = text.charCodeAt(j + 1);
        if (e === 34 || e === 92 || e === 47 || e === 98 || e === 102 || e === 110 || e === 114 || e === 116) { j += 2; continue; }
        if (e === 117) {
          if (j + 5 < n && isHexCode(text.charCodeAt(j + 2)) && isHexCode(text.charCodeAt(j + 3)) &&
              isHexCode(text.charCodeAt(j + 4)) && isHexCode(text.charCodeAt(j + 5))) { j += 6; continue; }
          edit(j, 1, '\\\\');
          once(2, j, 'badEscape', 'Escaped stray backslash before `u` (not followed by 4 hex digits)');
          j++;
          continue;
        }
        if (e === 39) { edit(j, 2, "'"); once(4, j, 'escape5', "Replaced `\\'` with `'`"); j += 2; continue; }
        if (e === 120 && j + 3 < n && isHexCode(text.charCodeAt(j + 2)) && isHexCode(text.charCodeAt(j + 3))) {
          const hex = text.slice(j + 2, j + 4);
          edit(j, 4, '\\u00' + hex);
          once(8, j, 'escape5', `Converted \`\\x${hex}\` to \`\\u00${hex}\``);
          j += 4;
          continue;
        }
        if (e === 48 && !isDigit(text.charCodeAt(j + 2))) { edit(j, 2, '\\u0000'); once(16, j, 'escape5', 'Converted `\\0` to `\\u0000`'); j += 2; continue; }
        if (e === 118) { edit(j, 2, '\\u000b'); once(32, j, 'escape5', 'Converted `\\v` to `\\u000b`'); j += 2; continue; }
        if (e === 10 || e === 13 || e === 0x2028 || e === 0x2029) {
          const len = e === 13 && text.charCodeAt(j + 2) === 10 ? 3 : 2;
          edit(j, len, '');
          once(64, j, 'escape5', 'Removed line continuation (backslash + line break) inside string');
          j += len;
          continue;
        }
        if (mode === 'json5') { // JSON5: any other escaped character is just that character
          edit(j, 1, '');
          once(128, j, 'escape5', `Removed unnecessary backslash before \`${text[j + 1]}\``);
          j++;
          continue; // the character itself is handled by the next turn (escaped if needed)
        }
        edit(j, 1, '\\\\');
        once(2, j, 'badEscape', `Escaped stray backslash before \`${text[j + 1]}\``);
        j++;
        continue;
      }
      if (c < 32) {
        const lineBreak = c === 10 || c === 13;
        if (lineBreak && !strict && q !== 96) {
          const r = endsAtLineBreak(j, ctx);
          if (r.end) { truncated = r.truncated; break; }
        }
        edit(j, 1, escapeCtl(c));
        if (lineBreak) once(256, j, 'rawNewline', 'Escaped line break inside string');
        else once(512, j, 'rawControl', 'Escaped control character inside string');
        j++;
        continue;
      }
      j++;
    }

    if (end < 0 && !truncated && j >= n) {
      truncated = true;
      // A quote we took for content may have been the real end; if so the string swallowed whole lines.
      if (firstRejected >= 0 && forceEnd < 0) {
        let p = firstRejected;
        if (ctx !== 'key') while (p < n && text.charCodeAt(p) !== 10) p++;
        if (p < n) {
          truncateEdits(editMark);
          fixes.length = fixMark;
          i = start;
          return parseString(ctx, firstRejected);
        }
      }
    }
    const stop = end >= 0 ? end : j;
    if (end >= 0) {
      if (text.charCodeAt(end) !== 34) edit(end, 1, '"');
      i = end + 1;
    } else {
      edit(j, 0, '"');
      i = j;
      fix(start, strict ? 'unterminated' : 'truncated', 'Closed unterminated string');
    }
    return { name: text.slice(start + 1, Math.min(stop, start + 61)), truncated: end < 0 && truncated };
  }

  function nonFinite(start: number, raw: string) {
    edit(start, raw.length, 'null');
    fix(start, 'nonFinite', `Replaced \`${raw}\` with \`null\` (JSON has no ${raw.replace(/^[+-]/, '')})`);
  }

  function parseNumber() {
    const start = i;
    let j = i;
    const c0 = text.charCodeAt(j);
    let sign = '';
    if (c0 === 45) { sign = '-'; j++; } else if (c0 === 43) j++;
    for (const word of ['Infinity', 'NaN']) {
      if (j + word.length <= n && text.startsWith(word, j) && !isIdPart(text.charCodeAt(j + word.length))) {
        i = j + word.length;
        nonFinite(start, text.slice(start, i));
        return;
      }
    }
    // Hexadecimal: exact conversion via BigInt.
    if (text.charCodeAt(j) === 48 && (text.charCodeAt(j + 1) | 32) === 120 && isHexCode(text.charCodeAt(j + 2))) {
      let k = j + 2;
      while (k < n && isHexCode(text.charCodeAt(k))) k++;
      if (k >= n || !isIdPart(text.charCodeAt(k))) {
        const raw = text.slice(start, k);
        const dec = sign + BigInt('0x' + text.slice(j + 2, k)).toString();
        edit(start, k - start, dec);
        fix(start, 'number5', `Converted hex number \`${raw}\` to \`${dec}\``);
        i = k;
        return;
      }
    }
    const intStart = j;
    while (j < n && isDigit(text.charCodeAt(j))) j++;
    const intEnd = j;
    let dot = -1;
    let fracEnd = -1;
    if (j < n && text.charCodeAt(j) === 46) {
      dot = j;
      j++;
      while (j < n && isDigit(text.charCodeAt(j))) j++;
      fracEnd = j;
    }
    const hasInt = intEnd > intStart;
    const hasFrac = dot >= 0 && fracEnd > dot + 1;
    let expText = '';
    let badExp = false;
    if (j < n && (text.charCodeAt(j) | 32) === 101 && (hasInt || hasFrac)) {
      const es = j;
      j++;
      if (text.charCodeAt(j) === 43 || text.charCodeAt(j) === 45) j++;
      const ds = j;
      while (j < n && isDigit(text.charCodeAt(j))) j++;
      if (j > ds) expText = text.slice(es, j);
      else badExp = true;
    }
    // Followed by more word-ish characters (2024-01-01, 1.2.3, 12px): it is a bare string, not a number.
    if (j < n) {
      const d = text.charCodeAt(j);
      if (isIdPart(d) || d === 46 || d === 45 || d === 43) return parseBare(start);
    }
    const raw = text.slice(start, j);
    if (!hasInt && !hasFrac) {
      if (j >= n && !strict) {
        edit(start, j - start, 'null');
        fix(start, 'truncated', `Replaced incomplete number \`${raw}\` with \`null\``);
        i = j;
        return;
      }
      return parseBare(start);
    }
    i = j;
    if (c0 !== 43 && hasInt && hasFrac === (dot >= 0) && !badExp && (intEnd - intStart === 1 || text.charCodeAt(intStart) !== 48)) return; // fine as is
    if (c0 === 43) fix(start, 'number5', `Removed leading \`+\` from \`${short(raw)}\``);
    let intText = text.slice(intStart, intEnd);
    if (!hasInt) { intText = '0'; fix(start, 'number5', `Added leading zero to \`${short(raw)}\``); }
    else if (intText.length > 1 && intText.charCodeAt(0) === 48) {
      intText = intText.replace(/^0+(?=\d)/, '');
      fix(start, 'leadingZero', `Removed leading zeros from \`${short(raw)}\``);
    }
    let fracText = '';
    if (hasFrac) fracText = text.slice(dot, fracEnd);
    else if (dot >= 0) fix(start, 'number5', `Removed trailing decimal point from \`${short(raw)}\``);
    if (badExp) fix(start, j >= n ? 'truncated' : 'invalidNumber', `Removed incomplete exponent from \`${short(raw)}\``);
    edit(start, j - start, sign + intText + fracText + expText);
  }

  function parseWord() {
    const start = i;
    let j = i;
    while (j < n && isIdPart(text.charCodeAt(j))) j++;
    const word = text.slice(start, j);
    if (word === 'true' || word === 'false' || word === 'null') { i = j; return; }
    const lower = word.toLowerCase();
    let rep: string | null = null;
    if (word === 'True' || word === 'False') { rep = lower; fix(start, 'python', `Converted Python \`${word}\` to \`${lower}\``); }
    else if (word === 'None') { rep = 'null'; fix(start, 'python', 'Converted Python `None` to `null`'); }
    else if (lower === 'true' || lower === 'false' || lower === 'null') { rep = lower; fix(start, 'literalCase', `Converted \`${word}\` to \`${lower}\``); }
    else if (word === 'undefined') { rep = 'null'; fix(start, 'undefined', 'Replaced `undefined` with `null` (JSON has no undefined)'); }
    else if (word === 'NaN' || word === 'Infinity') { i = j; nonFinite(start, word); return; }
    else if (j >= n && !strict) {
      for (const lit of ['true', 'false', 'null']) {
        if (lit.startsWith(word)) { rep = lit; fix(start, 'truncated', `Completed truncated \`${word}\` to \`${lit}\``); break; }
      }
    }
    if (rep === null) return parseBare(start);
    edit(start, j - start, rep);
    i = j;
  }

  /** An unquoted value: everything up to the next delimiter becomes a string. */
  function parseBare(start: number) {
    let j = start + 1; // always consume at least one character
    while (j < n) {
      const d = text.charCodeAt(j);
      if (d === 44 || d === 125 || d === 93 || d === 123 || d === 91 || d === 10 || d === 13 || d === 34) break;
      if (d === 47 && isWsCode(text.charCodeAt(j - 1)) && (text.charCodeAt(j + 1) === 47 || text.charCodeAt(j + 1) === 42)) break;
      j++;
    }
    while (j > start + 1 && isWsCode(text.charCodeAt(j - 1))) j--;
    const value = text.slice(start, j);
    fix(start, 'bareword', `Quoted bare value \`${short(value)}\``, `Unexpected “${short(value, 20)}”. Strings must be wrapped in double quotes`);
    edit(start, j - start, JSON.stringify(value));
    i = j;
  }

  // ---------- top level ----------

  skipWs();
  if (i >= n) throw new Error(strict ? 'The input is empty (or contains only comments). There is no JSON value to convert.' : 'No JSON found. The input contains only whitespace or comments.');
  const firstStart = i;
  parseValue('top');
  let lastEnd = i;
  let count = 1;
  let secondPos = -1;
  let sawComma = false;
  for (;;) {
    const wsStart = i;
    skipWs();
    if (i >= n) break;
    const c = text.charCodeAt(i);
    if (!strict && text.startsWith('```', i)) {
      cut = wsStart;
      fix(i, 'wrapper', 'Removed markdown code fence');
      let k = i + 3;
      while (k < text.length && isWsCode(text.charCodeAt(k))) k++;
      if (k < text.length) fix(k, 'wrapper', 'Removed text after the JSON');
      break;
    }
    if (c === 125 || c === 93) {
      fix(i, 'unexpected', `Removed extra \`${text[i]}\``, `Unexpected “${text[i]}”: there is no matching opening bracket`);
      edit(i, 1, '');
      i++;
      continue;
    }
    if (c === 44) {
      let p = i + 1;
      while (p < n && isWsCode(text.charCodeAt(p))) p++;
      if (!strict && p < n && (text.charCodeAt(p) === 123 || text.charCodeAt(p) === 91)) { sawComma = true; i++; continue; }
      fix(i, 'trailingComma', 'Removed trailing comma');
      edit(i, 1, '');
      i++;
      continue;
    }
    if (c === 123 || c === 91) {
      if (strict) fix(i, 'concat', '');
      if (!sawComma) edit(lastEnd, 0, ',');
      sawComma = false;
      if (secondPos < 0) secondPos = i;
      parseValue('top');
      lastEnd = i;
      count++;
      continue;
    }
    cut = wsStart;
    fix(i, 'wrapper', 'Removed text after the JSON');
    break;
  }
  if (count > 1) {
    edit(firstStart, 0, '[');
    edit(lastEnd, 0, ']');
    fix(secondPos, 'concat', `Wrapped ${count} top-level values in an array (concatenated JSON / NDJSON)`);
  }

  // ---------- apply the edits ----------
  // Order: by offset; at the same offset insertions come before replacements/deletions (an insertion
  // always belongs after the preceding content); otherwise creation order. Usually already in order.
  const m = editCount();
  const before = (a: number, b: number) => ePos[a] - ePos[b] || (eDel[a] === 0 ? 0 : 1) - (eDel[b] === 0 ? 0 : 1) || a - b;
  let order: number[] | null = null;
  for (let k = 1; k < m; k++) {
    if (before(k - 1, k) > 0) { order = Array.from({ length: m }, (_, x) => x).sort(before); break; }
  }
  const parts: string[] = [];
  let cur = region.start;
  for (let x = 0; x < m; x++) {
    const k = order ? order[x] : x;
    const p = ePos[k];
    const d = eDel[k];
    if (p > cut || (p === cut && d > 0)) continue;
    if (p > cur) parts.push(text.slice(cur, p));
    if (eStr[k]) parts.push(eStr[k]);
    if (p + d > cur) cur = p + d;
  }
  if (cut > cur) parts.push(text.slice(cur, cut));
  let output = parts.join('');
  // Once a wrapper (prose, fence) or trailing text has been cut away, surrounding blank space goes too.
  if (region.skipLeading) output = output.trimStart();
  if (region.skipLeading || region.trimTail || cut < n) output = output.trimEnd();
  return { output, fixes };
}

// ---------- locating the JSON inside LLM output / prose ----------

function firstContent(text: string, from: number): number {
  let q = from;
  const len = text.length;
  while (q < len) {
    const c = text.charCodeAt(q);
    if (isWsCode(c) || isOddSpace(c)) { q++; continue; }
    if (c === 47 && text.charCodeAt(q + 1) === 47) { while (q < len && text.charCodeAt(q) !== 10) q++; continue; }
    if (c === 47 && text.charCodeAt(q + 1) === 42) { const e = text.indexOf('*/', q + 2); q = e < 0 ? len : e + 2; continue; }
    break;
  }
  return q;
}

function looksLikeJsonStart(text: string, q: number): boolean {
  const c = text.charCodeAt(q);
  if (c === 123 || c === 91 || isQuoteCode(c) || isDigit(c)) return true;
  if (c === 45 || c === 43 || c === 46) {
    const d = text.charCodeAt(q + 1);
    return isDigit(d) || (d === 46 && isDigit(text.charCodeAt(q + 2))) || text.startsWith('Infinity', q + 1) || text.startsWith('NaN', q + 1);
  }
  if (isIdStart(c)) {
    let j = q;
    while (j < text.length && isIdPart(text.charCodeAt(j))) j++;
    if (!LITERALS.has(text.slice(q, j))) return false;
    return firstContent(text, j) >= text.length;
  }
  return false;
}

function locate(text: string): Region {
  const len = text.length;
  const fixes: RepairFix[] = [];
  const q = firstContent(text, 0);
  if (q >= len) {
    throw new Error(text.trim()
      ? 'No JSON found. The input contains only comments.'
      : 'The input is empty. Paste some JSON (or JSON-like text) to repair.');
  }
  let start = 0;
  let fenceAt = -1;
  let skipLeading = false;
  if (text.startsWith('```', q)) fenceAt = q;
  else if (!looksLikeJsonStart(text, q)) {
    const find = (re: RegExp) => { re.lastIndex = q; return re.exec(text); };
    const fence = find(/^[ \t]*```/gm);
    const lineBracket = find(/^[ \t]*[[{]/gm);
    if (fence && (!lineBracket || fence.index < lineBracket.index)) fenceAt = fence.index + fence[0].length - 3;
    else if (lineBracket) start = lineBracket.index + lineBracket[0].length - 1;
    else {
      const any = find(/[[{]/g);
      if (!any) {
        throw new Error('No JSON found. Expected an object `{ … }` or an array `[ … ]` somewhere in the text. ' +
          'The input looks like plain text.');
      }
      start = any.index;
    }
    fixes.push({ pos: q, message: 'Removed text before the JSON' });
    skipLeading = true;
  }
  let end = len;
  let trimTail = false;
  if (fenceAt >= 0) {
    fixes.push({ pos: fenceAt, message: 'Removed markdown code fence' });
    let k = fenceAt + 3;
    while (k < len && /[\w+.-]/.test(text[k])) k++; // language tag, e.g. ```json
    start = k;
    skipLeading = true;
    const closeRe = /^[ \t]*```/gm;
    closeRe.lastIndex = start;
    const m = closeRe.exec(text);
    let closeAt = m ? m.index + m[0].length - 3 : -1;
    if (closeAt < 0) { // single-line fence: ```json {"a":1} ```
      const last = text.lastIndexOf('```');
      if (last >= start && !text.slice(last + 3).trim()) closeAt = last;
    }
    if (closeAt >= 0) {
      end = closeAt;
      trimTail = true;
      fixes.push({ pos: closeAt, message: 'Removed markdown code fence' });
      const after = firstContent(text, closeAt + 3);
      if (after < len) fixes.push({ pos: after, message: 'Removed text after the JSON' });
    }
  }
  return { start, end, skipLeading, trimTail, fixes };
}

/**
 * Grammar-only RFC 8259 check that allocates nothing (unlike parse(), which builds the whole value).
 * Used as a cheap safety net on our own output; parse() is only called to explain a failure.
 */
function isStrictJson(s: string): boolean {
  const n = s.length;
  let i = 0;
  const ws = () => { while (i < n) { const c = s.charCodeAt(i); if (c === 32 || c === 10 || c === 13 || c === 9) i++; else break; } };
  const digits = () => { const st = i; while (i < n && isDigit(s.charCodeAt(i))) i++; return i > st; };
  const stack: number[] = [];
  for (;;) {
    // expect a value
    ws();
    const c = s.charCodeAt(i);
    if (c === 123 || c === 91) {
      i++; ws();
      if (s.charCodeAt(i) === c + 2) { i++; } // {} or []
      else {
        if (stack.push(c) > 5000) return false; // same depth limit as lib/json.ts parse()
        if (c === 123) { if (s.charCodeAt(i) !== 34) return false; continue; } // key is parsed as a string value below
        continue;
      }
    } else if (c === 34) {
      i++;
      for (;;) {
        if (i >= n) return false;
        const d = s.charCodeAt(i);
        if (d === 34) { i++; break; }
        if (d < 32) return false;
        if (d === 92) {
          const e = s.charCodeAt(i + 1);
          if (e === 117) {
            if (!(isHexCode(s.charCodeAt(i + 2)) && isHexCode(s.charCodeAt(i + 3)) && isHexCode(s.charCodeAt(i + 4)) && isHexCode(s.charCodeAt(i + 5)))) return false;
            i += 6;
          } else if (e === 34 || e === 92 || e === 47 || e === 98 || e === 102 || e === 110 || e === 114 || e === 116) i += 2;
          else return false;
        } else i++;
      }
      // a string directly inside an object, not after a colon, is a key
      if (stack.length && stack[stack.length - 1] === 123) {
        ws();
        if (s.charCodeAt(i) !== 58) return false;
        i++;
        stack[stack.length - 1] = 58; // now inside an object, value expected
        continue;
      }
    } else if (c === 45 || isDigit(c)) {
      if (c === 45) i++;
      if (s.charCodeAt(i) === 48) i++;
      else if (!digits()) return false;
      if (s.charCodeAt(i) === 46) { i++; if (!digits()) return false; }
      if ((s.charCodeAt(i) | 32) === 101) { i++; if (s.charCodeAt(i) === 43 || s.charCodeAt(i) === 45) i++; if (!digits()) return false; }
    } else if (s.startsWith('true', i) || s.startsWith('null', i)) i += 4;
    else if (s.startsWith('false', i)) i += 5;
    else return false;
    // after a value: close containers or continue with a comma
    for (;;) {
      ws();
      if (!stack.length) { return i >= n; }
      const top = stack[stack.length - 1];
      const d = s.charCodeAt(i);
      if (top === 58) { // finished an object member's value
        if (d === 44) { i++; ws(); if (s.charCodeAt(i) !== 34) return false; stack[stack.length - 1] = 123; break; }
        if (d === 125) { i++; stack.pop(); continue; }
        return false;
      }
      // array
      if (d === 44) { i++; break; }
      if (d === 93) { i++; stack.pop(); continue; }
      return false;
    }
  }
}

function finish(text: string, output: string, fixes: RepairFix[], what: string): RepairResult {
  if (!isStrictJson(output)) {
    // Should not happen; better to say so than to hand back invalid JSON.
    let detail = 'invalid JSON';
    try { parse(output); } catch (e) { detail = (e as Error).message; }
    throw new Error(`${what}: the result still isn’t valid JSON (${detail}).`);
  }
  for (let k = 1; k < fixes.length; k++) {
    if (fixes[k - 1].pos > fixes[k].pos) { fixes.sort((a, b) => a.pos - b.pos); break; } // stable: keeps creation order on ties
  }
  return { output, fixes, changed: output !== text };
}

function isValidJson(text: string): boolean {
  try { parse(text); return true; } catch { return false; }
}

/** Turn broken / non-standard JSON into valid JSON. Throws Error with a helpful message only if nothing JSON-like is found. */
export function repairJson(text: string): RepairResult {
  if (isValidJson(text)) return { output: text, fixes: [], changed: false };
  const region = locate(text);
  let res: { output: string; fixes: RepairFix[] };
  try {
    res = run(text, 'repair', region);
  } catch (e) {
    if (e instanceof RangeError) throw new Error('The JSON is nested too deeply to repair.');
    throw e;
  }
  return finish(text, res.output, region.fixes.concat(res.fixes), 'Couldn’t fully repair this input');
}

/** JSONC / JSON5 → strict JSON. Same result shape; fixes list what was removed/converted. */
export function jsoncToJson(text: string, opts: { json5: boolean }): RepairResult {
  if (isValidJson(text)) return { output: text, fixes: [], changed: false };
  const mode: Mode = opts.json5 ? 'json5' : 'jsonc';
  let res: { output: string; fixes: RepairFix[] };
  try {
    res = run(text, mode, { start: 0, end: text.length, skipLeading: false, trimTail: false, fixes: [] });
  } catch (e) {
    if (e instanceof RangeError) throw new Error('The input is nested too deeply to convert.');
    throw e;
  }
  return finish(text, res.output, res.fixes, `Couldn’t convert this ${opts.json5 ? 'JSON5' : 'JSONC'}`);
}
