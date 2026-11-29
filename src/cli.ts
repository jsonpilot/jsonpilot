import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import {
  CODEGEN_VARIANTS,
  diff,
  flatten,
  format,
  fromCsv,
  fromJsonc,
  fromYaml,
  JsonPilotError,
  merge,
  minify,
  repair,
  toCsv,
  toMarkdown,
  toSchema,
  toSql,
  toTypes,
  toXml,
  toYaml,
  unflatten,
  validate,
  type CodeLang,
  type Delimiter,
  type Dialect,
  type Indent,
} from './index';

declare const __VERSION__: string;
const version = __VERSION__;

const HELP = `jsonpilot ${version}: the JSON tools from jsonpilot.com, in your terminal

Usage: jsonpilot <command> [file] [options]
Reads the file, or standard input when no file is given (or "-").

Check and tidy
  validate [file]          Check JSON; shows the line and column of an error
  format [file]            Pretty-print           --indent 2|4|tab  --sort
  minify [file]            Remove whitespace
  repair [file]            Fix broken JSON (quotes, commas, comments, AI output…)
  from-jsonc [file]        JSONC / JSON5 → JSON

Convert
  to-csv [file]            Array of objects → CSV      --delimiter ";"  --no-flatten
  from-csv [file]          CSV → JSON                  --delimiter ";"  --no-header
  to-yaml [file]           JSON → YAML
  from-yaml [file]         YAML → JSON
  to-xml [file]            JSON → XML                  --root name
  to-sql [file]            JSON → SQL INSERTs          --table name  --dialect postgres|mysql|sqlite|sqlserver
  to-markdown [file]       Array of objects → Markdown table

Generate
  types [file]             Types from sample JSON      --lang typescript|python|java|csharp|go|kotlin|swift|rust|php
                                                       --name Root  --variant <style>
  schema [file]            JSON Schema from sample JSON  --draft 2020-12|draft-07

Reshape and compare
  flatten [file]           {"a":{"b":1}} → {"a.b":1}   --separator "."
  unflatten [file]         {"a.b":1} → {"a":{"b":1}}
  diff <left> <right>      What was added, removed or changed (exit code 1 if different)
  merge <left> <right>     Deep-merge; the right side wins

Options
  -o, --output <file>      Write to a file instead of the terminal
  -h, --help               Show this help
  -v, --version            Show the version

Examples
  npx @jsonpilot/jsonpilot repair broken.json -o fixed.json
  curl -s https://api.example.com/users | npx @jsonpilot/jsonpilot to-csv -o users.csv
  npx @jsonpilot/jsonpilot types response.json --lang python --variant pydantic
`;

function main(argv: string[]): number {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      output: { type: 'string', short: 'o' },
      indent: { type: 'string', short: 'i' },
      sort: { type: 'boolean' },
      delimiter: { type: 'string', short: 'd' },
      'no-flatten': { type: 'boolean' },
      'no-header': { type: 'boolean' },
      root: { type: 'string' },
      table: { type: 'string' },
      dialect: { type: 'string' },
      lang: { type: 'string', short: 'l' },
      name: { type: 'string' },
      variant: { type: 'string' },
      draft: { type: 'string' },
      separator: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
    },
  });

  if (values.version) return out(version);
  const [command, ...files] = positionals;
  if (values.help || !command) return out(HELP.trimEnd());

  const input = (i = 0): string => {
    const file = files[i];
    if (!file || file === '-') {
      if (process.stdin.isTTY) throw new JsonPilotError(`No input. Pass a file, or pipe JSON in: echo '{"a":1}' | jsonpilot ${command}`);
      return readFileSync(0, 'utf8');
    }
    return readFileSync(file, 'utf8');
  };
  const indent = parseIndent(values.indent);
  const write = (text: string): number => {
    if (values.output) {
      writeFileSync(values.output, text.endsWith('\n') ? text : `${text}\n`);
      process.stderr.write(`Saved ${values.output}\n`);
      return 0;
    }
    return out(text);
  };

  switch (command) {
    case 'validate': {
      const r = validate(input());
      if (!r.valid) {
        process.stderr.write(`✖ Invalid JSON: ${r.error!.message} (line ${r.error!.line}, column ${r.error!.column})\n`);
        return 1;
      }
      for (const d of r.duplicateKeys) process.stderr.write(`! Duplicate key "${d.key}" (line ${d.line}, column ${d.column})\n`);
      return out('✔ Valid JSON');
    }
    case 'format':
      return write(format(input(), { indent: indent ?? 2, sortKeys: values.sort }));
    case 'minify':
      return write(minify(input()));
    case 'repair': {
      const r = repair(input(), { indent: indent ?? 2 });
      for (const f of r.fixes) process.stderr.write(`• ${f.message} (line ${f.line}, column ${f.column})\n`);
      if (!r.changed) process.stderr.write('Already valid JSON, nothing to fix.\n');
      return write(r.output);
    }
    case 'from-jsonc':
      return write(fromJsonc(input(), { indent: indent ?? 2 }));
    case 'to-csv':
      return write(toCsv(input(), { delimiter: delimiter(values.delimiter), flatten: !values['no-flatten'] }));
    case 'from-csv':
      return write(fromCsv(input(), { delimiter: delimiter(values.delimiter) ?? 'auto', header: !values['no-header'], indent: indent ?? 2 }));
    case 'to-yaml':
      return write(toYaml(input(), { indent: typeof indent === 'number' && indent > 0 ? indent : 2 }));
    case 'from-yaml':
      return write(fromYaml(input(), { indent: indent ?? 2 }));
    case 'to-xml':
      return write(toXml(input(), { root: values.root, indent: indent ?? 2 }));
    case 'to-sql':
      return write(toSql(input(), { table: values.table, dialect: oneOf(values.dialect, ['postgres', 'mysql', 'sqlite', 'sqlserver'], 'dialect') as Dialect | undefined }));
    case 'to-markdown':
      return write(toMarkdown(input(), { flatten: !values['no-flatten'] }));
    case 'types':
      return write(toTypes(input(), (oneOf(values.lang, Object.keys(CODEGEN_VARIANTS), 'lang') ?? 'typescript') as CodeLang, { rootName: values.name, variant: values.variant }));
    case 'schema':
      return write(toSchema(input(), { draft: oneOf(values.draft, ['2020-12', 'draft-07'], 'draft') as '2020-12' | 'draft-07' | undefined, indent: indent ?? 2 }));
    case 'flatten':
      return write(flatten(input(), { separator: values.separator, indent: indent ?? 2 }));
    case 'unflatten':
      return write(unflatten(input(), { separator: values.separator, indent: indent ?? 2 }));
    case 'diff': {
      if (files.length < 2) throw new JsonPilotError('diff needs two files: jsonpilot diff old.json new.json');
      const changes = diff(input(0), input(1));
      if (!changes.length) return out('✔ No differences');
      const sign = { added: '+', removed: '-', changed: '~' } as const;
      out(changes.map((c) => `${sign[c.kind]} ${c.path}: ${c.kind === 'changed' ? `${c.left} → ${c.right}` : (c.right ?? c.left)}`).join('\n'));
      return 1;
    }
    case 'merge':
      if (files.length < 2) throw new JsonPilotError('merge needs two files: jsonpilot merge base.json overrides.json');
      return write(merge(input(0), input(1), { indent: indent ?? 2 }));
    default:
      throw new JsonPilotError(`Unknown command "${command}". Run "jsonpilot --help" to see them all.`);
  }
}

function out(text: string): number {
  process.stdout.write(text.endsWith('\n') ? text : `${text}\n`);
  return 0;
}

function parseIndent(v: string | undefined): Indent | undefined {
  if (v === undefined) return undefined;
  if (v === 'tab' || v === '\\t') return '\t';
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0 || n > 10) throw new JsonPilotError('--indent must be a number from 0 to 10, or "tab"');
  return n;
}

function delimiter(v: string | undefined): Delimiter | undefined {
  if (v === undefined) return undefined;
  const d = v === 'tab' || v === '\\t' ? '\t' : v;
  return oneOf(d, [',', ';', '\t', '|'], 'delimiter') as Delimiter;
}

function oneOf(v: string | undefined, allowed: string[], name: string): string | undefined {
  if (v === undefined || allowed.includes(v)) return v;
  throw new JsonPilotError(`--${name} must be one of: ${allowed.map((a) => (a === '\t' ? 'tab' : a)).join(', ')}`);
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (e) {
  const err = e as NodeJS.ErrnoException;
  const message = err.code === 'ENOENT' ? `File not found: ${err.path}` : err.message;
  process.stderr.write(`✖ ${message}\n`);
  process.exitCode = 2;
}
