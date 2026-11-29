/* JSON → XML.
 * Conventions:
 *   - keys starting with "@" are attributes:   {"book": {"@id": "1"}}      → <book id="1"/>
 *   - "#text" holds text next to attributes:   {"b": {"@x":"1","#text":"hi"}} → <b x="1">hi</b>
 *   - arrays become repeated elements:         {"tag": ["a","b"]}          → <tag>a</tag><tag>b</tag>
 */
import { isContainer, type JsonValue } from '../json';

const escapeText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escapeAttr = (s: string) => escapeText(s).replace(/"/g, '&quot;');

/** Turn any JSON key into a valid XML element name. */
export function toTagName(key: string): string {
  let name = key.trim().replace(/[^A-Za-z0-9_.:-]/g, '_');
  if (!name) name = '_';
  if (!/^[A-Za-z_]/.test(name) || /^xml/i.test(name)) name = '_' + name;
  return name;
}

const scalar = (v: JsonValue) => (v === null ? '' : String(v));

export function jsonToXml(value: JsonValue, opts: { root: string; indent: number | '\t' | 0; declaration: boolean }) {
  const unit = opts.indent === 0 ? '' : typeof opts.indent === 'number' ? ' '.repeat(opts.indent) : opts.indent;
  const nl = unit ? '\n' : '';
  let elements = 0;

  function element(name: string, v: JsonValue, depth: number): string {
    elements++;
    const pad = unit.repeat(depth);
    const tag = toTagName(name);

    if (!isContainer(v)) {
      return v === null ? `${pad}<${tag}/>` : `${pad}<${tag}>${escapeText(scalar(v))}</${tag}>`;
    }
    if (Array.isArray(v)) {
      // Array directly inside an array → <item> wrappers.
      return v.map((item) => element('item', item, depth)).join(nl) || `${pad}<${tag}/>`;
    }

    let attrs = '';
    let text: string | null = null;
    const children: string[] = [];
    for (const [k, child] of Object.entries(v)) {
      if (k.startsWith('@') && !isContainer(child)) {
        attrs += ` ${toTagName(k.slice(1))}="${escapeAttr(scalar(child))}"`;
      } else if (k === '#text' && !isContainer(child)) {
        text = escapeText(scalar(child));
      } else if (Array.isArray(child)) {
        for (const item of child) children.push(element(k, item, depth + 1));
      } else {
        children.push(element(k, child, depth + 1));
      }
    }
    if (!children.length && text === null) return `${pad}<${tag}${attrs}/>`;
    if (!children.length) return `${pad}<${tag}${attrs}>${text}</${tag}>`;
    const inner = (text !== null ? [unit.repeat(depth + 1) + text] : []).concat(children).join(nl);
    return `${pad}<${tag}${attrs}>${nl}${inner}${nl}${pad}</${tag}>`;
  }

  const rootName = opts.root.trim() || 'root';
  const body = Array.isArray(value)
    ? element(rootName, { item: value }, 0)
    : element(rootName, value, 0);
  const decl = opts.declaration ? `<?xml version="1.0" encoding="UTF-8"?>${nl || '\n'}` : '';
  return { output: decl + body, elements };
}
