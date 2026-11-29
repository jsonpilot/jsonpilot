/* JSON → SQL (CREATE TABLE + INSERT) and SQL INSERT statements → JSON. */
import { isContainer, isObject, LosslessNumber, stringify, type JsonObject, type JsonValue } from '../json';
import { flattenJson } from './flatten';

export type Dialect = 'postgres' | 'mysql' | 'sqlite' | 'sqlserver';

const quoteIdent = (name: string, d: Dialect) => {
  if (d === 'mysql') return '`' + name.replace(/`/g, '``') + '`';
  if (d === 'sqlserver') return '[' + name.replace(/]/g, ']]') + ']';
  return '"' + name.replace(/"/g, '""') + '"';
};

const sqlString = (s: string) => `'${s.replace(/'/g, "''")}'`;

function literal(v: JsonValue | undefined, d: Dialect): string {
  if (v === undefined || v === null) return 'NULL';
  if (typeof v === 'boolean') return d === 'sqlite' || d === 'sqlserver' ? (v ? '1' : '0') : v ? 'TRUE' : 'FALSE';
  if (typeof v === 'number') return String(v);
  if (v instanceof LosslessNumber) return v.raw; // JSON number syntax is valid SQL numeric literal syntax
  if (isContainer(v)) return sqlString(stringify(v));
  return d === 'sqlserver' && /[^\x00-\x7f]/.test(v) ? 'N' + sqlString(v) : sqlString(v);
}

type ColType = 'int' | 'float' | 'bool' | 'text' | 'json';

function columnType(values: (JsonValue | undefined)[]): ColType {
  let t: ColType | null = null;
  for (const v of values) {
    if (v === undefined || v === null) continue;
    let k: ColType;
    if (typeof v === 'boolean') k = 'bool';
    else if (typeof v === 'number' || v instanceof LosslessNumber) k = /^-?\d+$/.test(String(v)) ? 'int' : 'float';
    else if (isContainer(v)) k = 'json';
    else k = 'text';
    if (t === null) t = k;
    else if (t !== k) t = (t === 'int' && k === 'float') || (t === 'float' && k === 'int') ? 'float' : 'text';
  }
  return t ?? 'text';
}

const TYPES: Record<Dialect, Record<ColType, string>> = {
  postgres: { int: 'BIGINT', float: 'DOUBLE PRECISION', bool: 'BOOLEAN', text: 'TEXT', json: 'JSONB' },
  mysql: { int: 'BIGINT', float: 'DOUBLE', bool: 'BOOLEAN', text: 'TEXT', json: 'JSON' },
  sqlite: { int: 'INTEGER', float: 'REAL', bool: 'INTEGER', text: 'TEXT', json: 'TEXT' },
  sqlserver: { int: 'BIGINT', float: 'FLOAT', bool: 'BIT', text: 'NVARCHAR(MAX)', json: 'NVARCHAR(MAX)' },
};

export function jsonToSql(value: JsonValue, opts: { table: string; dialect: Dialect; create: boolean; flatten: boolean; batch: number }) {
  const records = Array.isArray(value) ? value : [value];
  if (!records.length) throw new Error('The array is empty, so there is nothing to insert');
  if (!records.every(isObject)) throw new Error('Expected an object or an array of objects (one object per row)');
  const rows = (records as JsonObject[]).map((r) => (opts.flatten ? flattenJson(r, { separator: '_', brackets: false }) : r));

  const columns: string[] = [];
  const seen = new Set<string>();
  for (const r of rows) for (const k of Object.keys(r)) if (!seen.has(k)) { seen.add(k); columns.push(k); }
  const d = opts.dialect;
  const table = quoteIdent(opts.table.trim() || 'my_table', d);
  const cols = columns.map((c) => quoteIdent(c, d));
  const out: string[] = [];

  if (opts.create) {
    const defs = columns.map((c, i) => `  ${cols[i]} ${TYPES[d][columnType(rows.map((r) => r[c]))]}`);
    out.push(`CREATE TABLE ${table} (\n${defs.join(',\n')}\n);`, '');
  }
  const tuples = rows.map((r) => `(${columns.map((c) => literal(r[c], d)).join(', ')})`);
  const size = Math.max(1, opts.batch);
  for (let i = 0; i < tuples.length; i += size) {
    const chunk = tuples.slice(i, i + size);
    out.push(`INSERT INTO ${table} (${cols.join(', ')}) VALUES\n  ${chunk.join(',\n  ')};`);
  }
  return { output: out.join('\n'), rows: rows.length, columns: columns.length };
}

/* ---------- SQL → JSON ---------- */

type Tok = { t: 'word' | 'str' | 'num' | 'punct' | 'ident'; v: string; pos: number };

function tokenize(sql: string): Tok[] {
  const toks: Tok[] = [];
  let i = 0;
  while (i < sql.length) {
    const c = sql[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '-' && sql[i + 1] === '-') { while (i < sql.length && sql[i] !== '\n') i++; continue; }
    if (c === '/' && sql[i + 1] === '*') { const end = sql.indexOf('*/', i + 2); i = end < 0 ? sql.length : end + 2; continue; }
    const start = i;
    if (c === "'" || ((c === 'N' || c === 'n' || c === 'E' || c === 'e') && sql[i + 1] === "'")) {
      if (c !== "'") i++;
      i++;
      let s = '';
      for (;;) {
        if (i >= sql.length) throw new SqlError('Unterminated string', start);
        if (sql[i] === "'" && sql[i + 1] === "'") { s += "'"; i += 2; continue; }
        if (sql[i] === '\\' && (c === 'E' || c === 'e') && i + 1 < sql.length) { s += sql[i + 1] === 'n' ? '\n' : sql[i + 1]; i += 2; continue; }
        if (sql[i] === "'") { i++; break; }
        s += sql[i++];
      }
      toks.push({ t: 'str', v: s, pos: start });
      continue;
    }
    if (c === '"' || c === '`' || c === '[') {
      const close = c === '[' ? ']' : c;
      i++;
      let s = '';
      while (i < sql.length && !(sql[i] === close && sql[i + 1] !== close)) { if (sql[i] === close) i++; s += sql[i++]; }
      i++;
      toks.push({ t: 'ident', v: s, pos: start });
      continue;
    }
    const num = /^-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(sql.slice(i, i + 400));
    if (num && (c !== '-' || !toks.length || toks[toks.length - 1].t === 'punct')) {
      toks.push({ t: 'num', v: num[0], pos: start });
      i += num[0].length;
      continue;
    }
    const word = /^[A-Za-z_][\w$]*/.exec(sql.slice(i, i + 200));
    if (word) { toks.push({ t: 'word', v: word[0], pos: start }); i += word[0].length; continue; }
    toks.push({ t: 'punct', v: c, pos: start });
    i++;
  }
  return toks;
}

export class SqlError extends Error {
  constructor(message: string, public pos: number | null) { super(message); }
}

function numberValue(raw: string): JsonValue {
  const normalized = raw.replace(/^(-?)\./, '$10.').replace(/\.$/, '').replace(/\.(?=[eE])/, '');
  const n = Number(normalized);
  return String(n) === normalized ? n : new LosslessNumber(normalized);
}

/** Reads INSERT statements (and CREATE TABLE for column names). Other statements are skipped. */
export function sqlToJson(sql: string, opts: { inferBooleans: boolean }) {
  const toks = tokenize(sql);
  const tables = new Map<string, { columns: string[] | null; rows: JsonObject[] }>();
  let p = 0;
  const peek = (o = 0) => toks[p + o];
  const isWord = (tok: Tok | undefined, w: string) => tok?.t === 'word' && tok.v.toUpperCase() === w;
  const expect = (v: string) => {
    if (peek()?.v !== v) throw new SqlError(`Expected “${v}”${peek() ? ` but found “${peek().v}”` : ' but the input ended'}`, peek()?.pos ?? sql.length);
    p++;
  };
  const name = (): string => {
    const parts: string[] = [];
    for (;;) {
      const tok = peek();
      if (!tok || (tok.t !== 'word' && tok.t !== 'ident')) throw new SqlError('Expected a table or column name', tok?.pos ?? sql.length);
      parts.push(tok.v); p++;
      if (peek()?.v === '.') { p++; continue; }
      return parts[parts.length - 1];
    }
  };
  const identList = (): string[] => {
    expect('(');
    const out: string[] = [];
    for (;;) { out.push(name()); if (peek()?.v === ',') { p++; continue; } expect(')'); return out; }
  };
  const readValue = (): JsonValue => {
    const tok = peek();
    if (!tok) throw new SqlError('Unexpected end of input inside VALUES', sql.length);
    p++;
    if (tok.t === 'str') return tok.v;
    if (tok.t === 'num') return numberValue(tok.v);
    if (tok.t === 'word') {
      const w = tok.v.toUpperCase();
      if (w === 'NULL') return null;
      if (w === 'TRUE') return true;
      if (w === 'FALSE') return false;
      if (w === 'DEFAULT') return null;
      // Function call like NOW() or CAST(...): keep its source text.
      if (peek()?.v === '(') {
        let depth = 0;
        const start = tok.pos;
        while (peek()) { if (peek().v === '(') depth++; if (peek().v === ')') { depth--; if (depth === 0) { p++; break; } } p++; }
        return sql.slice(start, toks[p - 1].pos + 1);
      }
      return tok.v;
    }
    throw new SqlError(`Unexpected “${tok.v}” in VALUES`, tok.pos);
  };

  while (p < toks.length) {
    if (isWord(peek(), 'CREATE') && isWord(peek(1), 'TABLE')) {
      p += 2;
      if (isWord(peek(), 'IF')) p += 3; // IF NOT EXISTS
      const t = name();
      expect('(');
      const columns: string[] = [];
      let depth = 1;
      let atStart = true;
      while (peek() && depth > 0) {
        const tok = peek();
        if (atStart && (tok.t === 'word' || tok.t === 'ident') && !/^(PRIMARY|FOREIGN|UNIQUE|CONSTRAINT|KEY|INDEX|CHECK)$/i.test(tok.v)) columns.push(tok.v);
        atStart = false;
        if (tok.v === '(') depth++;
        if (tok.v === ')') depth--;
        if (tok.v === ',' && depth === 1) atStart = true;
        p++;
      }
      tables.set(t, { columns, rows: tables.get(t)?.rows ?? [] });
      continue;
    }
    if (isWord(peek(), 'INSERT')) {
      p++;
      if (isWord(peek(), 'IGNORE')) p++;
      if (isWord(peek(), 'INTO')) p++;
      const t = name();
      const entry = tables.get(t) ?? { columns: null, rows: [] };
      tables.set(t, entry);
      const columns = peek()?.v === '(' ? identList() : entry.columns;
      if (!isWord(peek(), 'VALUES') && !isWord(peek(), 'VALUE')) throw new SqlError('Expected VALUES. Only INSERT … VALUES statements are supported', peek()?.pos ?? sql.length);
      p++;
      for (;;) {
        expect('(');
        const vals: JsonValue[] = [];
        for (;;) { vals.push(readValue()); if (peek()?.v === ',') { p++; continue; } expect(')'); break; }
        const row: JsonObject = {};
        vals.forEach((v, i) => {
          const col = columns?.[i] ?? `column${i + 1}`;
          const val = opts.inferBooleans && (v === 0 || v === 1) && /^(is_|has_|can_)|active|enabled|deleted/i.test(col) ? v === 1 : v;
          if (col === '__proto__') Object.defineProperty(row, col, { value: val, writable: true, enumerable: true, configurable: true });
          else row[col] = val;
        });
        entry.rows.push(row);
        if (peek()?.v === ',') { p++; continue; }
        break;
      }
      // Skip ON CONFLICT / ON DUPLICATE KEY … up to the statement end.
      while (peek() && peek().v !== ';') p++;
      continue;
    }
    // Any other statement: skip to the next semicolon.
    while (peek() && peek().v !== ';') p++;
    p++;
  }

  const withRows = [...tables.entries()].filter(([, v]) => v.rows.length);
  if (!withRows.length) throw new SqlError('No INSERT … VALUES statements found', null);
  const total = withRows.reduce((n, [, v]) => n + v.rows.length, 0);
  const value: JsonValue = withRows.length === 1 ? withRows[0][1].rows : Object.fromEntries(withRows.map(([k, v]) => [k, v.rows]));
  return { value, rows: total, tables: withRows.length };
}
