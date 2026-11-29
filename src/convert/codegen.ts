/* JSON → typed source code ("JSON to TypeScript / Python / Java / …").
 *
 * One language-neutral model is inferred from the sample (named object types, merged array
 * items, optional/nullable fields, int vs float), then a small emitter per language prints it.
 */
import { isObject, LosslessNumber, typeOf, type JsonValue } from '../json';

export type CodeLang = 'typescript' | 'python' | 'java' | 'csharp' | 'go' | 'kotlin' | 'swift' | 'rust' | 'php';

/** Output styles per language; the first entry is the default. */
export const CODEGEN_VARIANTS: Record<CodeLang, [value: string, label: string][]> = {
  typescript: [['interface', 'Interfaces'], ['type', 'Type aliases']],
  python: [['dataclass', 'Dataclasses'], ['pydantic', 'Pydantic models'], ['typeddict', 'TypedDict']],
  java: [['class', 'Classes (getters/setters)'], ['record', 'Records (Java 16+)'], ['lombok', 'Lombok @Data']],
  csharp: [['class', 'Classes'], ['record', 'Records']],
  go: [['struct', 'Structs']],
  kotlin: [['data-class', 'Data classes'], ['serializable', 'kotlinx.serialization']],
  swift: [['codable', 'Codable structs']],
  rust: [['serde', 'Serde structs']],
  php: [['class', 'PHP 8.1 classes']],
};

export type CodegenOptions = { rootName: string; variant: string; optionalNulls: boolean };

/* ───────────────────────────── Inference ───────────────────────────── */

/** Everything observed at one position of the document (all samples merged). */
type Shape = { nul: boolean; bool: boolean; int: boolean; float: boolean; str: boolean; arr?: Shape; obj?: ObjShape };
type ObjShape = { count: number; fields: Map<string, { seen: number; shape: Shape }> };

const newShape = (): Shape => ({ nul: false, bool: false, int: false, float: false, str: false });

/** Integer only if the number is written as one: `1.0` and `1e2` are floats, big integers stay integers. */
const isIntegerText = (v: number | LosslessNumber) => /^-?\d+$/.test(v instanceof LosslessNumber ? v.raw : String(v));

function addSample(s: Shape, v: JsonValue): void {
  if (Array.isArray(v)) {
    const items = (s.arr ??= newShape());
    for (const el of v) addSample(items, el);
    return;
  }
  if (isObject(v)) {
    const o = (s.obj ??= { count: 0, fields: new Map() });
    o.count++;
    for (const key of Object.keys(v)) {
      let f = o.fields.get(key);
      if (!f) o.fields.set(key, (f = { seen: 0, shape: newShape() }));
      f.seen++;
      addSample(f.shape, v[key]);
    }
    return;
  }
  switch (typeOf(v)) {
    case 'null': s.nul = true; break;
    case 'boolean': s.bool = true; break;
    case 'string': s.str = true; break;
    case 'number': if (isIntegerText(v as number | LosslessNumber)) s.int = true; else s.float = true; break;
  }
}

/* ───────────────────────────── Model ───────────────────────────── */

type T =
  | { k: 'any' }
  | { k: 'bool' }
  | { k: 'int' }
  | { k: 'float' }
  | { k: 'string' }
  | { k: 'array'; item: Ref }
  | { k: 'class'; cls: Cls }
  | { k: 'union'; members: T[] };
/** A type plus whether null was observed. `any` + nullable means "only null was ever seen". */
type Ref = { t: T; nullable: boolean };
type Prop = { key: string; ref: Ref; optional: boolean };
type Cls = { name: string; props: Prop[]; order: number };
type Model = {
  root: Ref;
  rootName: string;
  /** Set when the root is an array of objects: the element type is `rootName`, the list alias is this. */
  listName?: string;
  /** Dependencies first (a class appears after every class it references). */
  classes: Cls[];
};

/* Identifier helpers */

function words(s: string): string[] {
  return s
    .replace(/([a-z\d])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[^A-Za-z\d]+/)
    .filter(Boolean)
    .map((w) => w.toLowerCase());
}
const cap = (w: string) => w.charAt(0).toUpperCase() + w.slice(1);
const pascalWords = (ws: string[]) => ws.map(cap).join('');

const IRREGULAR = new Map(Object.entries({
  people: 'person', children: 'child', men: 'man', women: 'woman', mice: 'mouse', geese: 'goose', feet: 'foot',
  teeth: 'tooth', criteria: 'criterion', indices: 'index', matrices: 'matrix', vertices: 'vertex', analyses: 'analysis',
  statuses: 'status', aliases: 'alias', buses: 'bus', quizzes: 'quiz', movies: 'movie', cookies: 'cookie',
  series: 'series', species: 'species', news: 'news', databases: 'database', responses: 'response', courses: 'course',
}));

function singularWord(w: string): string {
  const irregular = IRREGULAR.get(w);
  if (irregular) return irregular;
  if (/[^aeiou]ies$/.test(w)) return w.slice(0, -3) + 'y';
  if (/(ss|x|z|ch|sh)es$/.test(w)) return w.slice(0, -2);
  if (/(ss|us|is)$/.test(w)) return w;
  if (/[^s]s$/.test(w)) return w.slice(0, -1);
  return w;
}

/** "users" → "user", "categories" → "category"; words with no plural form get "item" ("data" → "data item"). */
function singularHint(hint: string): string {
  const ws = words(hint);
  if (!ws.length) return 'item';
  const last = ws[ws.length - 1];
  const one = singularWord(last);
  if (one === last) ws.push('item');
  else ws[ws.length - 1] = one;
  return ws.join(' ');
}

function typeNameFrom(hint: string): string {
  const ws = words(hint);
  if (!ws.length) return '';
  if (/^\d/.test(ws[0])) ws.unshift('type');
  return pascalWords(ws);
}

/** Type names that would clash with a keyword, builtin or something we import, per language (lowercase). */
const RESERVED_TYPES: Record<CodeLang, Set<string>> = {
  typescript: set('array string number boolean object date map set record promise function error symbol bigint json partial'),
  python: set('any list dict optional union field dataclass basemodel typeddict notrequired str int float bool type object none'),
  java: set('string object long integer double boolean list map set record class void character byte short float number override deprecated data jsonproperty system math thread exception error'),
  csharp: set('string object list dictionary int long double bool decimal type system jsonpropertyname jsonignore jsonignorecondition exception'),
  go: set(''),
  kotlin: set('any unit nothing string long int double float boolean list map set array serializable serialname jsonelement char byte short number pair'),
  swift: set('any type protocol self string int double float bool array dictionary set data date url codable codingkey codingkeys decoder encoder jsonvalue error character optional result'),
  rust: set('self option result vec string box serialize deserialize value hashmap'),
  php: set(
    'abstract and array as break callable case catch class clone const continue declare default do echo else elseif empty ' +
      'enddeclare endfor endforeach endif endswitch endwhile enum eval exit die extends final finally fn for foreach function ' +
      'global goto if implements include instanceof insteadof interface isset list match namespace new or print private ' +
      'protected public readonly require return static switch throw trait try unset use var while xor yield bool float int ' +
      'string true false null void iterable object mixed never parent self resource numeric',
  ),
};
function set(s: string): Set<string> {
  return new Set(s.split(/\s+/).filter(Boolean));
}

function buildModel(value: JsonValue, rootNameOpt: string, lang: CodeLang): Model {
  const shape = newShape();
  addSample(shape, value);

  const reserved = RESERVED_TYPES[lang];
  const used = new Set<string>(); // lowercase: PHP class names are case-insensitive, file systems may be too
  const take = (base: string): string => {
    const b = reserved.has(base.toLowerCase()) ? base + 'Model' : base;
    let name = b;
    for (let i = 2; used.has(name.toLowerCase()); i++) name = b + i;
    used.add(name.toLowerCase());
    return name;
  };

  const rootName = take(typeNameFrom(rootNameOpt) || 'Root');
  const classes: Cls[] = [];
  const bySig = new Map<string, Cls>();
  let order = 0;
  let forceUsed = false;

  const sigT = (t: T): string => {
    switch (t.k) {
      case 'array': return '[' + sigRef(t.item) + ']';
      case 'class': return '#' + t.cls.name;
      case 'union': return '(' + t.members.map(sigT).join('|') + ')';
      default: return t.k;
    }
  };
  const sigRef = (r: Ref): string => (r.nullable ? '?' : '') + sigT(r.t);

  function toRef(s: Shape, hint: string, singular: boolean, force?: string): Ref {
    const members: T[] = [];
    if (s.str) members.push({ k: 'string' });
    if (s.int || s.float) members.push({ k: s.float ? 'float' : 'int' });
    if (s.bool) members.push({ k: 'bool' });
    if (s.arr) members.push({ k: 'array', item: toRef(s.arr, singular ? hint : singularHint(hint), true, force) });
    if (s.obj) members.push({ k: 'class', cls: toClass(s.obj, hint, force) });
    const t: T = members.length === 0 ? { k: 'any' } : members.length === 1 ? members[0] : { k: 'union', members };
    return { t, nullable: s.nul };
  }

  function toClass(o: ObjShape, hint: string, force?: string): Cls {
    const myOrder = order++;
    const props: Prop[] = [...o.fields].map(([key, f]) => ({ key, ref: toRef(f.shape, key, false), optional: f.seen < o.count }));
    const sig = props.map((p) => JSON.stringify(p.key) + (p.optional ? '?' : '') + ':' + sigRef(p.ref)).sort().join(',');
    const forced = force !== undefined && !forceUsed;
    if (!forced) {
      const existing = bySig.get(sig);
      if (existing) return existing; // identical shape seen before: reuse that type
    }
    if (forced) forceUsed = true;
    const cls: Cls = { name: forced ? force : take(typeNameFrom(hint) || 'Item'), props, order: myOrder };
    classes.push(cls);
    if (!bySig.has(sig)) bySig.set(sig, cls);
    return cls;
  }

  const root = toRef(shape, rootNameOpt || 'Root', true, rootName);
  const model: Model = { root, rootName, classes };
  const rootIsClass = root.t.k === 'class' && root.t.cls.name === rootName && !root.nullable;
  if (!rootIsClass && classes.some((c) => c.name === rootName)) model.listName = take(rootName + 'List');
  return model;
}

/** Root-first reading order (the root object, then nested types in the order they appear). */
const readingOrder = (m: Model) => [...m.classes].sort((a, b) => a.order - b.order);
const rootIsClass = (m: Model) => m.root.t.k === 'class' && m.root.t.cls.name === m.rootName && !m.root.nullable;

/** What the root of the document is, for a comment in languages without type aliases. */
function rootKindText(m: Model): string {
  if (m.root.t.k === 'any') return m.root.nullable ? 'null' : 'an empty array';
  if (m.root.t.k === 'array') return 'an array';
  if (m.root.t.k === 'union') return 'a mixed value';
  return 'a ' + ({ bool: 'boolean', int: 'number', float: 'number', string: 'string', class: 'object' } as const)[m.root.t.k];
}

/* Field names */

type Style = 'camel' | 'snake' | 'pascal' | 'go';
const GO_INITIALISMS = set('id url uri api http https json xml html uuid ip sql ui css cpu tcp udp dns ssh tls ttl utf8 ascii');

function baseFieldName(key: string, style: Style): string {
  let ws = words(key);
  if (!ws.length) ws = ['field'];
  else if (/^\d/.test(ws[0])) ws = ['field', ...ws];
  switch (style) {
    case 'snake': return ws.join('_');
    case 'camel': return ws[0] + pascalWords(ws.slice(1));
    case 'pascal': return pascalWords(ws);
    case 'go': return ws.map((w) => (GO_INITIALISMS.has(w) ? w.toUpperCase() : cap(w))).join('');
  }
}

type FieldId = { key: string; id: string; bare: string; renamed: boolean };
type IdRules = { style: Style; rename?: Set<string>; renameWith?: (s: string) => string; escape?: Set<string>; escapeWith?: (s: string) => string };

/** Turn each key into a unique, valid identifier; `renamed` says the original key must be mapped back. */
function fieldIds(keys: string[], r: IdRules): FieldId[] {
  const used = new Set<string>();
  return keys.map((key) => {
    let bare = baseFieldName(key, r.style);
    if (r.rename?.has(bare)) bare = (r.renameWith ?? ((s: string) => s + 'Value'))(bare);
    const b = bare;
    for (let i = 2; used.has(bare); i++) bare = b + i;
    used.add(bare);
    const id = r.escape?.has(bare) && r.escapeWith ? r.escapeWith(bare) : bare;
    return { key, id, bare, renamed: bare !== key };
  });
}

/** Optional in output: the key may be absent (missing in some samples, or nullable with optionalNulls). */
const isOpt = (p: Prop, o: CodegenOptions) => p.optional || (p.ref.nullable && o.optionalNulls);

/** Stable partition: fields without defaults first (needed by Python dataclasses, PHP and C# parameters). */
function requiredFirst<X>(items: X[], hasDefault: (x: X) => boolean): X[] {
  return [...items.filter((x) => !hasDefault(x)), ...items.filter(hasDefault)];
}

const indentLines = (s: string, pad: string) => s.split('\n').map((l) => (l ? pad + l : l)).join('\n');
const braceUnicode = (s: string) => s.replace(/\\u([0-9a-fA-F]{4})/g, '\\u{$1}');
const quote = (s: string) => JSON.stringify(s);

/* ───────────────────────────── TypeScript ───────────────────────────── */

function emitTypeScript(m: Model, variant: string, o: CodegenOptions): string {
  const tsT = (t: T): string => {
    switch (t.k) {
      case 'any': return 'unknown';
      case 'bool': return 'boolean';
      case 'int': case 'float': return 'number';
      case 'string': return 'string';
      case 'class': return t.cls.name;
      case 'union': return t.members.map(tsT).join(' | ');
      case 'array': {
        const inner = ty(t.item);
        return (inner.includes(' ') ? `(${inner})` : inner) + '[]';
      }
    }
  };
  const ty = (r: Ref): string => {
    if (r.t.k === 'any') return r.nullable ? 'null' : 'unknown';
    return r.nullable ? `${tsT(r.t)} | null` : tsT(r.t);
  };
  const out: string[] = [];
  if (!rootIsClass(m)) out.push(`export type ${m.listName ?? m.rootName} = ${ty(m.root)};`);
  for (const c of readingOrder(m)) {
    const lines = c.props.map((p) => {
      const name = /^[A-Za-z_$][\w$]*$/.test(p.key) ? p.key : quote(p.key);
      return `  ${name}${isOpt(p, o) ? '?' : ''}: ${ty(p.ref)};`;
    });
    const body = lines.length ? `{\n${lines.join('\n')}\n}` : '{}';
    out.push(variant === 'type' ? `export type ${c.name} = ${body};` : `export interface ${c.name} ${body}`);
  }
  return out.join('\n\n') + '\n';
}

/* ───────────────────────────── Python ───────────────────────────── */

const PY_KEYWORDS = set(
  'False None True and as assert async await break class continue def del elif else except finally for from global if ' +
    'import in is lambda nonlocal not or pass raise return try while with yield',
);
/** Names that would shadow something the generated module uses, or a BaseModel attribute. */
const PY_SHADOW = set('self int float str bool list dict any field dataclass optional union typing json copy schema schema_json construct validate fields parse_obj parse_raw parse_file from_orm update_forward_refs model_config model_fields model_dump model_validate');

function emitPython(m: Model, variant: string, o: CodegenOptions): string {
  const typing = new Set<string>();
  const pyT = (t: T): string => {
    switch (t.k) {
      case 'any': typing.add('Any'); return 'Any';
      case 'bool': return 'bool';
      case 'int': return 'int';
      case 'float': return 'float';
      case 'string': return 'str';
      case 'class': return t.cls.name;
      case 'array': typing.add('List'); return `List[${ty(t.item)}]`;
      case 'union': typing.add('Union'); return `Union[${t.members.map(pyT).join(', ')}]`;
    }
  };
  const ty = (r: Ref, forceNullable = false): string => {
    const base = pyT(r.t);
    if (!(r.nullable || forceNullable)) return base;
    typing.add('Optional');
    return `Optional[${base}]`;
  };

  const blocks: string[] = [];
  const imports: string[] = [];
  let usesField = false;

  for (const c of m.classes) {
    if (variant === 'typeddict') {
      const fieldType = (p: Prop) => {
        const t = ty(p.ref);
        if (!isOpt(p, o)) return t;
        typing.add('NotRequired');
        return `NotRequired[${t}]`;
      };
      const identifiers = c.props.every((p) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(p.key) && !PY_KEYWORDS.has(p.key));
      typing.add('TypedDict');
      if (!c.props.length) blocks.push(`class ${c.name}(TypedDict):\n    pass`);
      else if (identifiers) blocks.push(`class ${c.name}(TypedDict):\n` + c.props.map((p) => `    ${p.key}: ${fieldType(p)}`).join('\n'));
      else blocks.push(`${c.name} = TypedDict(${quote(c.name)}, {\n` + c.props.map((p) => `    ${quote(p.key)}: ${fieldType(p)},`).join('\n') + '\n})');
      continue;
    }

    const ids = fieldIds(c.props.map((p) => p.key), { style: 'snake', rename: new Set([...PY_KEYWORDS, ...PY_SHADOW]), renameWith: (s) => s + '_' });
    const fields = c.props.map((p, i) => ({ p, id: ids[i] }));
    const lines = requiredFirst(fields, (f) => isOpt(f.p, o)).map(({ p, id }) => {
      const opt = isOpt(p, o);
      const t = ty(p.ref, p.optional);
      if (variant === 'pydantic') {
        if (id.renamed) return `    ${id.id}: ${t} = Field(${opt ? 'default=None, ' : ''}alias=${quote(p.key)})`;
        return `    ${id.id}: ${t}${opt ? ' = None' : ''}`;
      }
      if (id.renamed) {
        usesField = true;
        return `    ${id.id}: ${t} = field(${opt ? 'default=None, ' : ''}metadata={"json_key": ${quote(p.key)}})`;
      }
      return `    ${id.id}: ${t}${opt ? ' = None' : ''}`;
    });
    const body = lines.length ? lines.join('\n') : '    pass';
    blocks.push(variant === 'pydantic' ? `class ${c.name}(BaseModel):\n${body}` : `@dataclass\nclass ${c.name}:\n${body}`);
  }

  if (!rootIsClass(m)) {
    const alias = `${m.listName ?? m.rootName} = ${ty(m.root)}`;
    blocks.push(m.listName ? `# The JSON root is a list of ${m.rootName}.\n${alias}` : alias);
  }

  if (m.classes.length && variant === 'dataclass') imports.push(`from dataclasses import ${usesField ? 'dataclass, field' : 'dataclass'}`);
  if (typing.size) imports.push(`from typing import ${[...typing].sort().join(', ')}`);
  if (m.classes.length && variant === 'pydantic') {
    const usesAlias = blocks.some((b) => b.includes('Field('));
    imports.push(`from pydantic import BaseModel${usesAlias ? ', Field' : ''}`);
  }
  const head = imports.length ? imports.join('\n') + '\n\n\n' : '';
  return head + blocks.join('\n\n\n') + '\n';
}

/* ───────────────────────────── Java ───────────────────────────── */

const JAVA_KEYWORDS = set(
  'abstract assert boolean break byte case catch char class const continue default do double else enum extends final ' +
    'finally float for goto if implements import instanceof int interface long native new package private protected public ' +
    'return short static strictfp super switch synchronized this throw throws transient try void volatile while true false null _ ' +
    // Record components may not use these Object method names (JLS 8.10.1).
    'clone finalize getClass hashCode notify notifyAll toString wait',
);

function emitJava(m: Model, variant: string): string {
  let usesList = false;
  let usesJsonProperty = false;
  const javaT = (t: T, boxed: boolean): string => {
    switch (t.k) {
      case 'any': case 'union': return 'Object';
      case 'bool': return boxed ? 'Boolean' : 'boolean';
      case 'int': return boxed ? 'Long' : 'long';
      case 'float': return boxed ? 'Double' : 'double';
      case 'string': return 'String';
      case 'class': return t.cls.name;
      case 'array': usesList = true; return `List<${javaT(t.item.t, true)}>`;
    }
  };

  const classSrc = (c: Cls, isRoot: boolean, nested: string[]): string => {
    const ids = fieldIds(c.props.map((p) => p.key), { style: 'camel', rename: JAVA_KEYWORDS });
    const fields = c.props.map((p, i) => ({ p, id: ids[i], type: javaT(p.ref.t, p.ref.nullable || p.optional) }));
    const annotation = (f: (typeof fields)[number]) => {
      if (!f.id.renamed) return '';
      usesJsonProperty = true;
      return `@JsonProperty(${quote(f.p.key)}) `;
    };
    const modifier = isRoot ? 'public' : 'public static';
    const nestedSrc = nested.map((n) => indentLines(n, '    '));

    if (variant === 'record') {
      // Nested records are implicitly static.
      const params = fields.map((f) => `    ${annotation(f)}${f.type} ${f.id.id}`).join(',\n');
      const sig = fields.length ? `public record ${c.name}(\n${params}\n)` : `public record ${c.name}()`;
      return nestedSrc.length ? `${sig} {\n${nestedSrc.join('\n\n')}\n}` : `${sig} {\n}`;
    }

    const parts: string[] = [];
    const decls = fields.map((f) => (f.id.renamed ? `    ${annotation(f).trim()}\n` : '') + `    private ${f.type} ${f.id.id};`);
    if (decls.length) parts.push(decls.join('\n'));
    if (variant === 'class' && fields.length) {
      parts.push(
        fields
          .map((f) => {
            const suffix = cap(f.id.bare);
            const getter = (f.type === 'boolean' ? 'is' : 'get') + suffix;
            return `    public ${f.type} ${getter}() { return ${f.id.id}; }\n    public void set${suffix}(${f.type} ${f.id.id}) { this.${f.id.id} = ${f.id.id}; }`;
          })
          .join('\n\n'),
      );
    }
    parts.push(...nestedSrc);
    const head = (variant === 'lombok' ? '@Data\n' : '') + `${modifier} class ${c.name} {`;
    return parts.length ? `${head}\n${parts.join('\n\n')}\n}` : `${head}\n}`;
  };

  const ordered = readingOrder(m);
  const root = ordered.find((c) => c.name === m.rootName);
  let body: string;
  if (root) {
    // One compilable file: the root class is public, every other type is a static nested class inside it.
    const nested = ordered.filter((c) => c !== root).map((c) => classSrc(c, false, []));
    body = classSrc(root, true, nested);
    if (!rootIsClass(m)) body = `// The JSON root is an array: deserialize it as List<${m.rootName}>.\n` + body;
  } else {
    body = `// The JSON root is ${rootKindText(m)}, so there is no class to generate.`;
  }
  const imports: string[] = [];
  if (usesJsonProperty) imports.push('import com.fasterxml.jackson.annotation.JsonProperty;');
  if (usesList) imports.push('import java.util.List;');
  if (variant === 'lombok' && root) imports.push('import lombok.Data;');
  return (imports.length ? imports.join('\n') + '\n\n' : '') + body + '\n';
}

/* ───────────────────────────── C# ───────────────────────────── */

const CS_MEMBER_CLASHES = ['Equals', 'GetHashCode', 'ToString', 'GetType', 'MemberwiseClone', 'EqualityContract', 'Finalize', 'Deconstruct'];

function emitCSharp(m: Model, variant: string, o: CodegenOptions): string {
  let usesList = false;
  const csT = (t: T): string => {
    switch (t.k) {
      case 'any': case 'union': return 'object';
      case 'bool': return 'bool';
      case 'int': return 'long';
      case 'float': return 'double';
      case 'string': return 'string';
      case 'class': return t.cls.name;
      case 'array': usesList = true; return `List<${ty(t.item)}>`;
    }
  };
  const ty = (r: Ref, forceNullable = false) => csT(r.t) + (r.nullable || forceNullable ? '?' : '');
  const isValueType = (t: T) => t.k === 'bool' || t.k === 'int' || t.k === 'float';

  const blocks = readingOrder(m).map((c) => {
    // A member can't share its enclosing type's name (CS0542) or hide object/record members.
    const ids = fieldIds(c.props.map((p) => p.key), { style: 'pascal', rename: new Set([c.name, ...CS_MEMBER_CLASHES]) });
    const fields = c.props.map((p, i) => ({ p, id: ids[i], type: ty(p.ref, p.optional) }));
    const attr = (key: string) => `JsonPropertyName(${quote(key)})`;
    if (variant === 'record') {
      if (!fields.length) return `public record ${c.name}();`;
      const params = requiredFirst(fields, (f) => isOpt(f.p, o)).map(
        (f) => `    [property: ${attr(f.p.key)}] ${f.type} ${f.id.id}${isOpt(f.p, o) ? ' = null' : ''}`,
      );
      return `public record ${c.name}(\n${params.join(',\n')}\n);`;
    }
    const props = fields.map((f) => {
      const lines = [`    [${attr(f.p.key)}]`];
      if (isOpt(f.p, o)) {
        lines.push('    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]');
      }
      const needsInit = !f.type.endsWith('?') && !isValueType(f.p.ref.t);
      lines.push(`    public ${f.type} ${f.id.id} { get; set; }${needsInit ? ' = default!;' : ''}`);
      return lines.join('\n');
    });
    return `public class ${c.name}\n{\n${props.join('\n\n')}${props.length ? '\n' : ''}}`;
  });

  if (!m.classes.length) blocks.push(`// The JSON root is ${rootKindText(m)}, so there is no class to generate.`);
  else if (!rootIsClass(m)) blocks.unshift(`// The JSON root is an array: deserialize it as List<${m.rootName}>.`);
  const head = ['#nullable enable'];
  if (usesList) head.push('using System.Collections.Generic;');
  if (m.classes.length) head.push('using System.Text.Json.Serialization;');
  return head.join('\n') + '\n\n' + blocks.join('\n\n') + '\n';
}

/* ───────────────────────────── Go ───────────────────────────── */

function emitGo(m: Model, o: CodegenOptions): string {
  const goT = (t: T): string => {
    switch (t.k) {
      case 'any': case 'union': return 'interface{}';
      case 'bool': return 'bool';
      case 'int': return 'int64';
      case 'float': return 'float64';
      case 'string': return 'string';
      case 'class': return t.cls.name;
      case 'array': return '[]' + ty(t.item, false);
    }
  };
  /** Nullable/absent scalars and structs become pointers; slices and interface{} are already nil-able. */
  const ty = (r: Ref, forcePtr: boolean) => {
    const base = goT(r.t);
    const pointable = r.t.k !== 'any' && r.t.k !== 'union' && r.t.k !== 'array';
    return pointable && (r.nullable || forcePtr) ? '*' + base : base;
  };
  const tag = (key: string, omitempty: boolean) => {
    const value = `json:${quote(key + (omitempty ? ',omitempty' : ''))}`;
    return value.includes('`') ? quote(value) : '`' + value + '`';
  };

  const blocks: string[] = [];
  if (!rootIsClass(m)) blocks.push(`type ${m.listName ?? m.rootName} ${ty(m.root, false)}`);
  for (const c of readingOrder(m)) {
    const ids = fieldIds(c.props.map((p) => p.key), { style: 'go' });
    const rows = c.props.map((p, i) => [ids[i].id, ty(p.ref, p.optional), tag(p.key, isOpt(p, o))]);
    const w0 = Math.max(0, ...rows.map((r) => r[0].length));
    const w1 = Math.max(0, ...rows.map((r) => r[1].length));
    const lines = rows.map((r) => `\t${r[0].padEnd(w0)} ${r[1].padEnd(w1)} ${r[2]}`);
    blocks.push(lines.length ? `type ${c.name} struct {\n${lines.join('\n')}\n}` : `type ${c.name} struct{}`);
  }
  return 'package main\n\n' + blocks.join('\n\n') + '\n';
}

/* ───────────────────────────── Kotlin ───────────────────────────── */

const KOTLIN_KEYWORDS = set(
  'as break class continue do else false for fun if in interface is null object package return super this throw true try typealias typeof val var when while',
);

function emitKotlin(m: Model, variant: string, o: CodegenOptions): string {
  const ser = variant === 'serializable';
  let usesJsonElement = false;
  let usesSerialName = false;
  const ktT = (t: T): string => {
    switch (t.k) {
      case 'any': case 'union':
        if (ser) { usesJsonElement = true; return 'JsonElement'; }
        return 'Any';
      case 'bool': return 'Boolean';
      case 'int': return 'Long';
      case 'float': return 'Double';
      case 'string': return 'String';
      case 'class': return t.cls.name;
      case 'array': return `List<${ty(t.item)}>`;
    }
  };
  const ty = (r: Ref, forceNullable = false) => ktT(r.t) + (r.nullable || forceNullable ? '?' : '');
  const ktString = (s: string) => quote(s).replace(/\$/g, '\\$');

  const blocks: string[] = [];
  if (!rootIsClass(m)) blocks.push(`typealias ${m.listName ?? m.rootName} = ${ty(m.root)}`);
  for (const c of readingOrder(m)) {
    const ann = ser ? '@Serializable\n' : '';
    if (!c.props.length) { blocks.push(`${ann}class ${c.name}`); continue; } // a data class needs at least one property
    const ids = fieldIds(c.props.map((p) => p.key), { style: 'camel', escape: KOTLIN_KEYWORDS, escapeWith: (s) => '`' + s + '`' });
    const params = c.props.map((p, i) => {
      const id = ids[i];
      const decl = `val ${id.id}: ${ty(p.ref, p.optional)}${isOpt(p, o) ? ' = null' : ''}`;
      if (!id.renamed) return `    ${decl}`;
      if (ser) {
        usesSerialName = true;
        return `    @SerialName(${ktString(p.key)})\n    ${decl}`;
      }
      return `    ${decl} /* JSON key: ${quote(p.key).replace(/\*\//g, '*\\/')} */`;
    });
    blocks.push(`${ann}data class ${c.name}(\n${params.join(',\n')}\n)`);
  }
  const imports: string[] = [];
  if (ser && m.classes.length) {
    if (usesSerialName) imports.push('import kotlinx.serialization.SerialName');
    imports.push('import kotlinx.serialization.Serializable');
  }
  if (usesJsonElement) imports.push('import kotlinx.serialization.json.JsonElement');
  return (imports.length ? imports.join('\n') + '\n\n' : '') + blocks.join('\n\n') + '\n';
}

/* ───────────────────────────── Swift ───────────────────────────── */

const SWIFT_KEYWORDS = set(
  'associatedtype class deinit enum extension fileprivate func import init inout internal let open operator private ' +
    'precedencegroup protocol public rethrows static struct subscript typealias var break case catch continue default defer ' +
    'do else fallthrough for guard if in repeat return throw switch where while as await false is nil true try throws',
);

const SWIFT_JSON_VALUE = `/// Any JSON value: used where the sample has no single type.
enum JSONValue: Codable {
    case string(String)
    case number(Double)
    case bool(Bool)
    case object([String: JSONValue])
    case array([JSONValue])
    case null

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() {
            self = .null
        } else if let value = try? container.decode(Bool.self) {
            self = .bool(value)
        } else if let value = try? container.decode(Double.self) {
            self = .number(value)
        } else if let value = try? container.decode(String.self) {
            self = .string(value)
        } else if let value = try? container.decode([JSONValue].self) {
            self = .array(value)
        } else {
            self = .object(try container.decode([String: JSONValue].self))
        }
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .string(let value): try container.encode(value)
        case .number(let value): try container.encode(value)
        case .bool(let value): try container.encode(value)
        case .object(let value): try container.encode(value)
        case .array(let value): try container.encode(value)
        case .null: try container.encodeNil()
        }
    }
}`;

function emitSwift(m: Model): string {
  let usesJsonValue = false;
  const swT = (t: T): string => {
    switch (t.k) {
      case 'any': case 'union': usesJsonValue = true; return 'JSONValue';
      case 'bool': return 'Bool';
      case 'int': return 'Int';
      case 'float': return 'Double';
      case 'string': return 'String';
      case 'class': return t.cls.name;
      case 'array': return `[${ty(t.item)}]`;
    }
  };
  const ty = (r: Ref, forceNullable = false) => swT(r.t) + (r.nullable || forceNullable ? '?' : '');

  const blocks: string[] = [];
  if (!rootIsClass(m)) blocks.push(`typealias ${m.listName ?? m.rootName} = ${ty(m.root)}`);
  for (const c of readingOrder(m)) {
    const ids = fieldIds(c.props.map((p) => p.key), {
      style: 'camel',
      rename: set('self super init deinit'),
      escape: SWIFT_KEYWORDS,
      escapeWith: (s) => '`' + s + '`',
    });
    const lines = c.props.map((p, i) => `    let ${ids[i].id}: ${ty(p.ref, p.optional)}`);
    if (ids.some((id) => id.renamed)) {
      const cases = ids.map((id) => `        case ${id.id}${id.renamed ? ` = ${braceUnicode(quote(id.key))}` : ''}`);
      lines.push('', '    enum CodingKeys: String, CodingKey {', ...cases, '    }');
    }
    blocks.push(lines.length ? `struct ${c.name}: Codable {\n${lines.join('\n')}\n}` : `struct ${c.name}: Codable {}`);
  }
  if (usesJsonValue) blocks.push(SWIFT_JSON_VALUE);
  return 'import Foundation\n\n' + blocks.join('\n\n') + '\n';
}

/* ───────────────────────────── Rust ───────────────────────────── */

const RUST_KEYWORDS = set(
  'as async await break const continue dyn else enum extern false fn for if impl in let loop match mod move mut pub ref ' +
    'return static struct trait true type unsafe use where while abstract become box do final macro override priv typeof ' +
    'unsized virtual yield try gen',
);

function emitRust(m: Model, o: CodegenOptions): string {
  const rsT = (t: T): string => {
    switch (t.k) {
      case 'any': case 'union': return 'serde_json::Value';
      case 'bool': return 'bool';
      case 'int': return 'i64';
      case 'float': return 'f64';
      case 'string': return 'String';
      case 'class': return t.cls.name;
      case 'array': return `Vec<${ty(t.item)}>`;
    }
  };
  const ty = (r: Ref, forceOption = false) => (r.nullable || forceOption ? `Option<${rsT(r.t)}>` : rsT(r.t));

  const blocks: string[] = [];
  if (!rootIsClass(m)) blocks.push(`pub type ${m.listName ?? m.rootName} = ${ty(m.root)};`);
  for (const c of readingOrder(m)) {
    const ids = fieldIds(c.props.map((p) => p.key), {
      style: 'snake',
      rename: set('self super crate'),
      renameWith: (s) => s + '_',
      escape: RUST_KEYWORDS,
      escapeWith: (s) => 'r#' + s,
    });
    const fields = c.props.map((p, i) => {
      const lines: string[] = [];
      if (ids[i].renamed) lines.push(`    #[serde(rename = ${braceUnicode(quote(p.key))})]`);
      if (isOpt(p, o)) lines.push('    #[serde(default, skip_serializing_if = "Option::is_none")]');
      lines.push(`    pub ${ids[i].id}: ${ty(p.ref, p.optional)},`);
      return lines.join('\n');
    });
    const derive = '#[derive(Debug, Clone, Serialize, Deserialize)]';
    blocks.push(`${derive}\npub struct ${c.name} {${fields.length ? '\n' + fields.join('\n') + '\n' : ''}}`);
  }
  const head = m.classes.length ? 'use serde::{Deserialize, Serialize};\n\n' : '';
  return head + blocks.join('\n\n') + '\n';
}

/* ───────────────────────────── PHP ───────────────────────────── */

function emitPhp(m: Model, o: CodegenOptions): string {
  const native = (r: Ref, forceNullable = false): string => {
    const t = r.t;
    const base =
      t.k === 'any' || t.k === 'union' ? 'mixed'
        : t.k === 'bool' ? 'bool' : t.k === 'int' ? 'int' : t.k === 'float' ? 'float' : t.k === 'string' ? 'string'
          : t.k === 'array' ? 'array' : t.cls.name;
    return base !== 'mixed' && (r.nullable || forceNullable) ? '?' + base : base;
  };
  const doc = (r: Ref): string => {
    const t = r.t;
    let base: string;
    switch (t.k) {
      case 'any': return 'mixed';
      case 'union': base = t.members.map((x) => doc({ t: x, nullable: false })).join('|'); break;
      case 'array': { const inner = doc(t.item); base = (inner.includes('|') ? `(${inner})` : inner) + '[]'; break; }
      case 'class': base = t.cls.name; break;
      default: base = native({ t, nullable: false });
    }
    return r.nullable ? base + '|null' : base;
  };
  const phpString = (s: string) => "'" + s.replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'";
  const needsConversion = (r: Ref): boolean => r.t.k === 'class' || (r.t.k === 'array' && needsConversion(r.t.item));
  /** Expression turning decoded array data into typed objects. `expr` is known to be non-null here unless r.nullable. */
  const convert = (r: Ref, expr: string, depth: number): string => {
    let out: string;
    if (r.t.k === 'class') out = `${r.t.cls.name}::fromArray(${expr})`;
    else if (r.t.k === 'array' && needsConversion(r.t.item)) {
      const v = '$item' + (depth || '');
      out = `array_map(static fn (${v}) => ${convert(r.t.item, v, depth + 1)}, ${expr})`;
    } else return expr;
    return r.nullable ? `${expr} === null ? null : ${out}` : out;
  };

  const blocks = readingOrder(m).map((c) => {
    const ids = fieldIds(c.props.map((p) => p.key), { style: 'camel', rename: set('this') });
    const fields = c.props.map((p, i) => ({ p, id: ids[i], absent: p.optional || p.ref.nullable, opt: isOpt(p, o) }));
    const ordered = requiredFirst(fields, (f) => f.opt);
    const params = ordered.map((f) => {
      const arrayDoc = f.p.ref.t.k === 'array' && f.p.ref.t.item.t.k !== 'any';
      const docLine = arrayDoc ? `        /** @var ${doc({ t: f.p.ref.t, nullable: f.absent })} */\n` : '';
      return `${docLine}        public ${native(f.p.ref, f.p.optional)} $${f.id.id}${f.opt ? ' = null' : ''},`;
    });
    const args = ordered.map((f) => {
      const access = `$data[${phpString(f.p.key)}]`;
      let value: string;
      if (!needsConversion({ t: f.p.ref.t, nullable: false })) value = f.opt ? `${access} ?? null` : access;
      else if (f.absent) value = `isset(${access}) ? ${convert({ t: f.p.ref.t, nullable: false }, access, 0)} : null`;
      else value = convert(f.p.ref, access, 0);
      return `            ${f.id.id}: ${value},`;
    });
    const ctor = params.length ? `    public function __construct(\n${params.join('\n')}\n    ) {\n    }` : '    public function __construct()\n    {\n    }';
    const factory =
      '    /** @param array<string, mixed> $data */\n' +
      `    public static function fromArray(array $data): self\n    {\n` +
      (args.length ? `        return new self(\n${args.join('\n')}\n        );\n` : '        return new self();\n') +
      '    }';
    return `class ${c.name}\n{\n${ctor}\n\n${factory}\n}`;
  });

  if (!m.classes.length) blocks.push(`// The JSON root is ${rootKindText(m)}, so there is no class to generate.`);
  else if (!rootIsClass(m)) {
    blocks.unshift(`// The JSON root is an array: array_map(fn (array $item) => ${m.rootName}::fromArray($item), $data)`);
  }
  return '<?php\n\ndeclare(strict_types=1);\n\n' + blocks.join('\n\n') + '\n';
}

/* ───────────────────────────── Entry point ───────────────────────────── */

export function generateCode(value: JsonValue, lang: CodeLang, opts: CodegenOptions): string {
  const variants = CODEGEN_VARIANTS[lang];
  const variant = variants.some(([v]) => v === opts.variant) ? opts.variant : variants[0][0];
  const m = buildModel(value, opts.rootName?.trim() || 'Root', lang);
  switch (lang) {
    case 'typescript': return emitTypeScript(m, variant, opts);
    case 'python': return emitPython(m, variant, opts);
    case 'java': return emitJava(m, variant);
    case 'csharp': return emitCSharp(m, variant, opts);
    case 'go': return emitGo(m, opts);
    case 'kotlin': return emitKotlin(m, variant, opts);
    case 'swift': return emitSwift(m);
    case 'rust': return emitRust(m, opts);
    case 'php': return emitPhp(m, opts);
  }
}
