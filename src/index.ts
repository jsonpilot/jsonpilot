/* JSONPilot: the JSON tools from jsonpilot.com as a library.
 *
 * Every function takes JSON text and returns text (or a small result object), so it works the
 * same in Node, browsers, Deno, Bun and edge runtimes. Numbers are kept exactly as written
 * (12345678901234567890 stays 12345678901234567890) and duplicate keys are reported.
 */
import { generateCode, CODEGEN_VARIANTS, type CodeLang } from './convert/codegen';
import { csvToJson, jsonToCsv, type Delimiter } from './convert/csv';
import { diffJson, type DiffKind } from './convert/diff';
import { flattenJson, unflattenJson } from './convert/flatten';
import { jsonToMarkdown } from './convert/markdown';
import { mergeJson, type ArrayStrategy } from './convert/merge';
import { jsoncToJson, repairJson } from './convert/repair';
import { generateSchema } from './convert/schema-gen';
import { jsonToSql, type Dialect } from './convert/sql';
import { jsonToXml } from './convert/xml';
import { jsonToYaml, yamlToJson, YamlError } from './convert/yaml';
import { isObject, JsonSyntaxError, parse, stringify, type JsonObject, type JsonValue } from './json';

export { LosslessNumber, JsonSyntaxError, parse, stringify, toPlain, fromPlain } from './json';
export type { JsonValue, JsonObject, ParseResult, DuplicateKey } from './json';
export type { CodeLang, Delimiter, Dialect, ArrayStrategy, DiffKind };
export { CODEGEN_VARIANTS };

/** Spaces per level, or "\t" for tabs. 0 means minified. */
export type Indent = number | '\t';

/** Thrown when the input isn't valid JSON (or YAML/CSV for the `from*` functions). */
export class JsonPilotError extends Error {
  readonly line?: number;
  readonly column?: number;
  readonly position?: number;
  constructor(message: string, where?: { line: number; column: number; position: number }) {
    super(where ? `${message} (line ${where.line}, column ${where.column})` : message);
    this.name = 'JsonPilotError';
    if (where) {
      this.line = where.line;
      this.column = where.column;
      this.position = where.position;
    }
  }
}

/** 1-based line and column for a character offset. */
export function lineColumn(text: string, position: number): { line: number; column: number; position: number } {
  const before = text.slice(0, Math.max(0, position));
  const lines = before.split('\n');
  return { line: lines.length, column: lines[lines.length - 1]!.length + 1, position };
}

function read(text: string): JsonValue {
  try {
    return parse(String(text)).value;
  } catch (e) {
    if (e instanceof JsonSyntaxError) throw new JsonPilotError(e.message, lineColumn(String(text), e.pos));
    throw e;
  }
}

function fail(e: unknown): never {
  throw e instanceof JsonPilotError ? e : new JsonPilotError(e instanceof Error ? e.message : String(e));
}

/* ─────────────────────────────── Validate ─────────────────────────────── */

export interface ValidateResult {
  valid: boolean;
  /** Where the first syntax error is, when `valid` is false. */
  error?: { message: string; line: number; column: number; position: number };
  /** Keys that appear twice in the same object. Valid JSON, but usually a mistake. */
  duplicateKeys: { key: string; line: number; column: number }[];
}

/** Check JSON and point to the exact line and column of the first error. Never throws. */
export function validate(text: string): ValidateResult {
  const src = String(text);
  try {
    const { duplicates } = parse(src);
    const duplicateKeys = duplicates.map((d) => {
      const { line, column } = lineColumn(src, d.pos);
      return { key: d.key, line, column };
    });
    return { valid: true, duplicateKeys };
  } catch (e) {
    if (e instanceof JsonSyntaxError) return { valid: false, error: { message: e.message, ...lineColumn(src, e.pos) }, duplicateKeys: [] };
    return { valid: false, error: { message: e instanceof Error ? e.message : String(e), line: 1, column: 1, position: 0 }, duplicateKeys: [] };
  }
}

/** `true` if the text is valid JSON. */
export const isValid = (text: string): boolean => validate(text).valid;

/* ──────────────────────────────── Format ──────────────────────────────── */

function sortValue(value: JsonValue): JsonValue {
  if (Array.isArray(value)) return value.map(sortValue);
  if (isObject(value)) {
    const out: JsonObject = {};
    for (const k of Object.keys(value).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) out[k] = sortValue(value[k]!);
    return out;
  }
  return value;
}

/** Pretty-print JSON. Numbers keep their exact text. */
export function format(text: string, opts: { indent?: Indent; sortKeys?: boolean } = {}): string {
  const value = read(text);
  return stringify(opts.sortKeys ? sortValue(value) : value, opts.indent ?? 2);
}

/** Remove all whitespace. */
export const minify = (text: string): string => stringify(read(text), 0);

/** Sort object keys alphabetically, at every level. */
export const sortKeys = (text: string, opts: { indent?: Indent } = {}): string => format(text, { indent: opts.indent, sortKeys: true });

/* ──────────────────────────────── Repair ──────────────────────────────── */

export interface RepairResult {
  /** Valid JSON. */
  output: string;
  /** What was fixed, with where it was in the input. */
  fixes: { message: string; line: number; column: number }[];
  /** `false` when the input was already valid JSON. */
  changed: boolean;
}

/**
 * Fix broken JSON: missing quotes, single quotes, trailing commas, comments, Python/JS literals,
 * cut-off endings, code fences and chat text around AI output. Throws only if nothing JSON-like is found.
 */
export function repair(text: string, opts: { indent?: Indent } = {}): RepairResult {
  const src = String(text);
  let r;
  try {
    r = repairJson(src);
  } catch (e) {
    fail(e);
  }
  const output = opts.indent === undefined ? r.output : format(r.output, { indent: opts.indent });
  return { output, changed: r.changed, fixes: r.fixes.map((f) => { const { line, column } = lineColumn(src, f.pos); return { message: f.message, line, column }; }) };
}

/** JSONC (comments, trailing commas) or JSON5 → strict JSON. */
export function fromJsonc(text: string, opts: { json5?: boolean; indent?: Indent } = {}): string {
  let r;
  try {
    r = jsoncToJson(String(text), { json5: opts.json5 ?? true });
  } catch (e) {
    fail(e);
  }
  return opts.indent === undefined ? r.output : format(r.output, { indent: opts.indent });
}

/* ─────────────────────────────── Convert ─────────────────────────────── */

/** Array of objects → CSV. Nested objects become `a.b` columns unless `flatten` is false. */
export function toCsv(text: string, opts: { delimiter?: Delimiter; header?: boolean; flatten?: boolean } = {}): string {
  const value = read(text);
  try {
    return jsonToCsv(value, { delimiter: opts.delimiter ?? ',', header: opts.header ?? true, flatten: opts.flatten ?? true }).output;
  } catch (e) {
    fail(e);
  }
}

/** CSV → JSON. The delimiter is detected unless given. Numbers, booleans and null are typed. */
export function fromCsv(text: string, opts: { delimiter?: Delimiter | 'auto'; header?: boolean; inferTypes?: boolean; indent?: Indent } = {}): string {
  try {
    const r = csvToJson(String(text), { delimiter: opts.delimiter ?? 'auto', header: opts.header ?? true, inferTypes: opts.inferTypes ?? true });
    return stringify(r.value, opts.indent ?? 2);
  } catch (e) {
    fail(e);
  }
}

/** JSON → YAML 1.2. Big integers stay exact. */
export function toYaml(text: string, opts: { indent?: number; quoteStrings?: boolean } = {}): string {
  return jsonToYaml(read(text), { indent: opts.indent ?? 2, quoteStrings: opts.quoteStrings ?? false });
}

/** YAML → JSON. Several `---` documents become an array. */
export function fromYaml(text: string, opts: { indent?: Indent } = {}): string {
  const src = String(text);
  try {
    return stringify(yamlToJson(src).value, opts.indent ?? 2);
  } catch (e) {
    if (e instanceof YamlError && e.pos !== null) throw new JsonPilotError(e.message, lineColumn(src, e.pos));
    fail(e);
  }
}

/** JSON → XML. Keys starting with "@" become attributes and "#text" becomes element text. */
export function toXml(text: string, opts: { root?: string; indent?: number | '\t'; declaration?: boolean } = {}): string {
  return jsonToXml(read(text), { root: opts.root ?? 'root', indent: opts.indent ?? 2, declaration: opts.declaration ?? true }).output;
}

/** Array of objects → SQL INSERT statements, with an optional CREATE TABLE. */
export function toSql(
  text: string,
  opts: { table?: string; dialect?: Dialect; createTable?: boolean; flatten?: boolean; batchSize?: number } = {},
): string {
  const value = read(text);
  try {
    return jsonToSql(value, {
      table: opts.table ?? 'data',
      dialect: opts.dialect ?? 'postgres',
      create: opts.createTable ?? true,
      flatten: opts.flatten ?? true,
      batch: opts.batchSize ?? 100,
    }).output;
  } catch (e) {
    fail(e);
  }
}

/** Array of objects → a Markdown table. */
export function toMarkdown(text: string, opts: { flatten?: boolean; align?: 'left' | 'center' | 'right' } = {}): string {
  const value = read(text);
  try {
    return jsonToMarkdown(value, { flatten: opts.flatten ?? true, align: opts.align ?? 'left' }).output;
  } catch (e) {
    fail(e);
  }
}

/* ────────────────────────────── Generate ────────────────────────────── */

/**
 * Generate types or classes from sample JSON.
 * `variant` picks a style, e.g. "type" for TypeScript type aliases or "pydantic" for Python (see CODEGEN_VARIANTS).
 */
export function toTypes(
  text: string,
  lang: CodeLang = 'typescript',
  opts: { rootName?: string; variant?: string; optionalNulls?: boolean } = {},
): string {
  if (!(lang in CODEGEN_VARIANTS)) throw new JsonPilotError(`Unknown language "${lang}". Use one of: ${Object.keys(CODEGEN_VARIANTS).join(', ')}`);
  return generateCode(read(text), lang, { rootName: opts.rootName ?? 'Root', variant: opts.variant ?? '', optionalNulls: opts.optionalNulls ?? false });
}

/** Generate a JSON Schema that the sample JSON matches. */
export function toSchema(
  text: string,
  opts: { draft?: '2020-12' | 'draft-07'; requireAll?: boolean; additionalProperties?: boolean; detectFormats?: boolean; indent?: Indent } = {},
): string {
  const schema = generateSchema(read(text), {
    draft: opts.draft ?? '2020-12',
    requireAll: opts.requireAll ?? true,
    additionalProperties: opts.additionalProperties ?? true,
    detectFormats: opts.detectFormats ?? true,
  });
  return stringify(schema, opts.indent ?? 2);
}

/* ─────────────────────────── Reshape and compare ─────────────────────────── */

/** {"a":{"b":[1,2]}} → {"a.b.0":1,"a.b.1":2}. With `brackets`, arrays use "a.b[0]". */
export function flatten(text: string, opts: { separator?: string; brackets?: boolean; indent?: Indent } = {}): string {
  return stringify(flattenJson(read(text), { separator: opts.separator ?? '.', brackets: opts.brackets ?? false }), opts.indent ?? 2);
}

/** Reverse of `flatten`. Numeric segments become array indexes. */
export function unflatten(text: string, opts: { separator?: string; indent?: Indent } = {}): string {
  const value = read(text);
  try {
    return stringify(unflattenJson(value, { separator: opts.separator ?? '.' }), opts.indent ?? 2);
  } catch (e) {
    fail(e);
  }
}

export interface DiffEntry {
  kind: DiffKind;
  /** JSONPath-style location, e.g. `$.user.roles[1]`. */
  path: string;
  /** The old value as JSON text (for "removed" and "changed"). */
  left?: string;
  /** The new value as JSON text (for "added" and "changed"). */
  right?: string;
}

/** List what was added, removed or changed between two JSON documents. Empty when they're equal. */
export function diff(left: string, right: string, opts: { ignoreCase?: boolean; ignoreArrayOrder?: boolean } = {}): DiffEntry[] {
  return diffJson(read(left), read(right), opts).map((d) => ({
    kind: d.kind,
    path: d.path,
    ...(d.left !== undefined ? { left: stringify(d.left) } : {}),
    ...(d.right !== undefined ? { right: stringify(d.right) } : {}),
  }));
}

/** Deep-merge two JSON documents. By default the right side wins and arrays are replaced. */
export function merge(
  left: string,
  right: string,
  opts: { arrays?: ArrayStrategy; winner?: 'left' | 'right'; indent?: Indent } = {},
): string {
  const { value } = mergeJson(read(left), read(right), { arrays: opts.arrays ?? 'replace', winner: opts.winner ?? 'right' });
  return stringify(value, opts.indent ?? 2);
}
