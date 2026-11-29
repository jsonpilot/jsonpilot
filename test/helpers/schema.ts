/* JSON Schema validation with Ajv. The draft is picked from the schema's "$schema" keyword. */
import Ajv, { type ErrorObject, type Options } from 'ajv';
import Ajv2019 from 'ajv/dist/2019';
import Ajv2020 from 'ajv/dist/2020';
import draft06 from 'ajv/dist/refs/json-schema-draft-06.json';
import AjvDraft04 from 'ajv-draft-04';
import addFormats from 'ajv-formats';
import { toPlain, type JsonValue } from '../../src/json';

export type SchemaIssue = { path: string; message: string; keyword: string };
export type Draft = 'draft-04' | 'draft-06' | 'draft-07' | '2019-09' | '2020-12';
export type SchemaResult =
  | { ok: true; draft: Draft; warnings: string[] }
  | { ok: false; draft: Draft; issues: SchemaIssue[]; warnings: string[] };

type AnyAjv = Ajv | Ajv2019 | Ajv2020 | AjvDraft04;
const cache = new Map<Draft, AnyAjv>();

// Ajv reports schema problems that aren't fatal (unknown keywords, ignored keywords…) through its
// logger in "log" strict mode. Collect them per validation run so we can show them as warnings.
let warnings: string[] = [];
const logger = {
  log: () => {},
  warn: (...args: unknown[]) => { warnings.push(args.map(String).join(' ')); },
  error: (...args: unknown[]) => { warnings.push(args.map(String).join(' ')); },
};

export function detectDraft(schema: JsonValue): Draft {
  const s = schema !== null && typeof schema === 'object' && !Array.isArray(schema) ? (schema as Record<string, unknown>) : {};
  const uri = typeof s.$schema === 'string' ? s.$schema : '';
  if (uri.includes('2020-12')) return '2020-12';
  if (uri.includes('2019-09')) return '2019-09';
  if (uri.includes('draft-04')) return 'draft-04';
  if (uri.includes('draft-06')) return 'draft-06';
  return 'draft-07';
}

function ajvFor(draft: Draft): AnyAjv {
  let ajv = cache.get(draft);
  if (ajv) return ajv;
  const options: Options = { allErrors: true, strict: 'log', strictTypes: false, verbose: true, logger };
  switch (draft) {
    case '2020-12': ajv = new Ajv2020(options); break;
    case '2019-09': ajv = new Ajv2019(options); break;
    case 'draft-04': ajv = new AjvDraft04(options); break;
    case 'draft-06': {
      const a = new Ajv(options);
      a.addMetaSchema(draft06);
      ajv = a;
      break;
    }
    default: ajv = new Ajv(options);
  }
  addFormats(ajv as Ajv);
  cache.set(draft, ajv);
  return ajv;
}

function describe(e: ErrorObject): string {
  const p = e.params as Record<string, unknown>;
  const kind = (d: unknown) => (d === null ? 'null' : Array.isArray(d) ? 'array' : typeof d);
  switch (e.keyword) {
    case 'required': return `Missing required property “${p.missingProperty}”`;
    case 'additionalProperties': return `Unexpected property “${p.additionalProperty}”`;
    case 'type': return `Must be ${p.type}, got ${kind(e.data)}`;
    case 'enum': return `Must be one of: ${(p.allowedValues as unknown[]).map((v) => JSON.stringify(v)).join(', ')}`;
    case 'const': return `Must be ${JSON.stringify(p.allowedValue)}`;
    case 'format': return `Must be a valid ${p.format}`;
    case 'uniqueItems': return `Items ${p.j} and ${p.i} are identical, but items must be unique`;
    default: return e.message ? e.message.charAt(0).toUpperCase() + e.message.slice(1) : e.keyword;
  }
}

/** Make Ajv's log lines readable: 'strict mode: unknown keyword: "requred"' → 'Unknown keyword “requred” is ignored'. */
function tidyWarning(w: string): string {
  const unknown = /unknown keyword: "([^"]+)"/.exec(w);
  if (unknown) return `Unknown keyword “${unknown[1]}” is ignored. Is it a typo?`;
  return w.replace(/^strict mode:\s*/, '').replace(/^\w/, (c) => c.toUpperCase());
}

/** Throws if the schema itself is invalid. */
export function validateSchema(data: JsonValue, schema: JsonValue): SchemaResult {
  if (schema === null || (typeof schema !== 'object' && typeof schema !== 'boolean')) {
    throw new Error('The schema must be a JSON object (or true/false)');
  }
  const draft = detectDraft(schema);
  const ajv = ajvFor(draft);
  warnings = [];
  // Compile fresh each time (schemas change as you type); removeSchema avoids "$id already exists".
  ajv.removeSchema();
  const validate = ajv.compile(toPlain(schema) as object);
  const found = [...new Set(warnings.map(tidyWarning))];
  if (validate(toPlain(data))) return { ok: true, draft, warnings: found };

  // Ajv reports a failing "anyOf/oneOf" plus each branch; keep the branch errors, they're more useful.
  const issues = (validate.errors ?? [])
    .filter((e) => !['anyOf', 'oneOf', 'if'].includes(e.keyword) || validate.errors!.length === 1)
    .map((e) => ({
      path: '$' + e.instancePath.replace(/\/(\d+)(?=\/|$)/g, '[$1]').replace(/\/([^/[]+)/g, '.$1').replace(/~1/g, '/').replace(/~0/g, '~'),
      message: describe(e),
      keyword: e.keyword,
    }));
  return { ok: false, draft, issues, warnings: found };
}
