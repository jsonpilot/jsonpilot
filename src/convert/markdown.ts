/* JSON → Markdown table (GitHub-flavoured). */
import { isContainer, isObject, LosslessNumber, stringify, type JsonValue } from '../json';
import { flattenJson } from './flatten';

const cellText = (v: JsonValue | undefined, code: boolean): string => {
  if (v === undefined || v === null) return '';
  let s: string;
  if (v instanceof LosslessNumber) s = v.raw;
  else if (isContainer(v)) s = stringify(v);
  else s = String(v);
  s = s.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>');
  return code && isContainer(v) ? '`' + s.replace(/`/g, '\\`') + '`' : s;
};

export function jsonToMarkdown(value: JsonValue, opts: { flatten: boolean; align: 'left' | 'center' | 'right' }) {
  let header: string[];
  let rows: (JsonValue | undefined)[][];

  if (Array.isArray(value) && value.length && value.every((r) => isObject(r))) {
    const records = value.map((r) => (opts.flatten ? flattenJson(r, { separator: '.', brackets: false }) : r) as Record<string, JsonValue>);
    header = [];
    const seen = new Set<string>();
    for (const r of records) for (const k of Object.keys(r)) if (!seen.has(k)) { seen.add(k); header.push(k); }
    rows = records.map((r) => header.map((h) => r[h]));
  } else if (Array.isArray(value)) {
    header = ['#', 'Value'];
    rows = value.map((v, i) => [i, v]);
  } else if (isObject(value)) {
    const obj = opts.flatten ? flattenJson(value, { separator: '.', brackets: false }) : value;
    header = ['Key', 'Value'];
    rows = Object.keys(obj).map((k) => [k, obj[k]]);
  } else {
    throw new Error('Expected an object or an array at the top level');
  }
  if (!rows.length) throw new Error('Nothing to put in a table: the array is empty');

  const sep = opts.align === 'center' ? ':---:' : opts.align === 'right' ? '---:' : '---';
  const line = (cells: string[]) => `| ${cells.join(' | ')} |`;
  const out = [
    line(header.map((h) => cellText(h, false))),
    line(header.map(() => sep)),
    ...rows.map((r) => line(r.map((c) => cellText(c, true)))),
  ];
  return { output: out.join('\n'), rows: rows.length, columns: header.length };
}
