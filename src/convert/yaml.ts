/* JSON ⇄ YAML using the `yaml` package (YAML 1.2). Big integers stay exact via BigInt. */
import { Document, parseAllDocuments, type YAMLParseError } from 'yaml';
import { fromPlain, toPlain, type JsonValue } from '../json';

export class YamlError extends Error {
  constructor(message: string, public pos: number | null) { super(message); }
}

export function jsonToYaml(value: JsonValue, opts: { indent: number; quoteStrings: boolean }): string {
  const doc = new Document(toPlain(value, { bigint: true }), {
    // Keep keys in their original order and never emit aliases (&a / *a) — they confuse many consumers.
    aliasDuplicateObjects: false,
  });
  return doc.toString({
    indent: opts.indent,
    lineWidth: 0, // don't fold long strings
    defaultStringType: opts.quoteStrings ? 'QUOTE_DOUBLE' : 'PLAIN',
    defaultKeyType: 'PLAIN',
    collectionStyle: 'block',
  });
}

/** Parse YAML (multiple `---` documents become an array). Throws YamlError with a position. */
export function yamlToJson(text: string): { value: JsonValue; documents: number } {
  const docs = parseAllDocuments(text, { intAsBigInt: true, prettyErrors: true, uniqueKeys: false });
  if (!Array.isArray(docs)) throw new YamlError('Could not read YAML', null);
  for (const d of docs) {
    const err = d.errors[0];
    if (err) throw new YamlError(cleanMessage(err), err.pos?.[0] ?? null);
  }
  const values = docs
    .filter((d) => d.contents !== null || docs.length === 1)
    // maxAliasCount guards against "billion laughs" alias bombs.
    .map((d) => d.toJS({ maxAliasCount: 1000 }));
  if (!values.length) throw new YamlError('The YAML is empty', null);
  return { value: fromPlain(values.length === 1 ? values[0] : values), documents: values.length };
}

function cleanMessage(err: YAMLParseError): string {
  // yaml's pretty errors append a code frame; keep just the first line for the status bar.
  return err.message.split('\n')[0].replace(/ at line \d+, column \d+:?$/, '');
}
