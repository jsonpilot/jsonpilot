<div align="center">

<a href="https://jsonpilot.com/">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/jsonpilot/jsonpilot/main/docs/logo-dark.svg">
    <img src="https://raw.githubusercontent.com/jsonpilot/jsonpilot/main/docs/logo.svg" alt="JSONPilot" width="300">
  </picture>
</a>

**Your co-pilot for JSON.** Validate, format, repair, convert and explore JSON in one fast workspace.

**[Open JSONPilot → jsonpilot.com](https://jsonpilot.com/)**

![Free](https://img.shields.io/badge/price-free-2ea44f)
![No sign-up](https://img.shields.io/badge/sign--up-not%20needed-2ea44f)
![Runs in your browser](https://img.shields.io/badge/runs%20in-your%20browser-0969da)
![44 tools](https://img.shields.io/badge/tools-44-8250df)
[![npm](https://img.shields.io/npm/v/@jsonpilot/jsonpilot?label=npm)](https://www.npmjs.com/package/@jsonpilot/jsonpilot)

</div>

<a href="https://jsonpilot.com/"><img src="https://raw.githubusercontent.com/jsonpilot/jsonpilot/main/docs/home-dark.png" alt="JSONPilot in dark mode: the JSON Validator and Formatter with formatted sample JSON, line numbers, a Valid JSON status, and buttons to format, minify, sort keys, validate, copy and download" width="100%"></a>

## What is JSONPilot?

JSONPilot is a free set of **44 JSON tools** that run right in your browser. Paste your JSON and it's validated as you type. Then format it, fix it, convert it or explore it, without installing anything or creating an account.

The same tools are also an **[npm package](#-use-it-in-code-and-the-terminal)** for your code and terminal.

## ✨ Tools

### ✅ Validate
- Checks your JSON **as you type**
- Points to the exact **line and column** of each error

### 📝 Format
- Beautify with **2 spaces, 4 spaces or tabs**
- **Minify** for production
- **Sort keys** alphabetically

### 🛠️ Repair
- Fixes **broken JSON**, including the messy output AI tools often produce: missing quotes, trailing commas, cut-off endings

### 🌳 Explore
- **Tree viewer** with collapsible nodes for large, nested data
- **Table viewer** for arrays of records

### 🔄 Convert
Turn JSON into **CSV · Excel · YAML · XML · SQL · Markdown**

### 💻 Generate code
Create types and classes from your JSON in **TypeScript · Python · Java · C# · Go · Kotlin · Swift · Rust · PHP**

## 🎯 Great for
- Debugging **API and webhook responses**
- Checking **config files** before you deploy
- Turning API data into **spreadsheets** or **SQL inserts**
- Generating **types** for a new API in seconds
- Cleaning up **AI-generated JSON**
- Learning how a JSON structure fits together

## 🌟 Why JSONPilot
- 🆓 **Free.** No paid tier and no limits on everyday use
- 🚪 **No sign-up.** Open it and start
- 🌐 **In your browser.** Nothing to install, on desktop, tablet or phone
- 🧰 **Everything in one place.** Validate, format, repair, convert and generate without switching sites

## 📦 Use it in code and the terminal

The engine behind jsonpilot.com, as a library and a command-line tool. Same results as the website.

**1. Install**

```bash
npm install @jsonpilot/jsonpilot
```

**2. Use it**

```js
import { validate, format, repair, toCsv, toTypes } from "@jsonpilot/jsonpilot";

validate('{"a": 1,}');
// { valid: false, error: { message: "Trailing comma…", line: 1, column: 9 } }

format('{"a":[1,2]}');
// pretty-printed with 2 spaces

repair("{name: 'Ada', ok: True,}").output;
// '{"name": "Ada", "ok": true}'

toCsv('[{"id":1,"user":{"name":"Ada"}}]');
// 'id,user.name\n1,Ada'

toTypes('{"id":1,"name":"Ada"}', "typescript", { rootName: "User" });
// 'export interface User {\n  id: number;\n  name: string;\n}\n'
```

Every function takes JSON text and returns text. Big numbers like `12345678901234567890` are kept exactly, and errors tell you the line and column.

**No code?** Run it in your terminal without installing anything:

```bash
npx @jsonpilot/jsonpilot repair broken.json -o fixed.json
curl -s https://api.example.com/users | npx @jsonpilot/jsonpilot to-csv -o users.csv
```

### Everything it can do

| Task | In code | In the terminal |
|---|---|---|
| Check JSON | `validate(text)` | `jsonpilot validate a.json` |
| Pretty-print | `format(text)` | `jsonpilot format a.json` |
| Minify | `minify(text)` | `jsonpilot minify a.json` |
| Sort keys | `sortKeys(text)` | `jsonpilot format a.json --sort` |
| Fix broken JSON | `repair(text)` | `jsonpilot repair a.txt` |
| JSONC / JSON5 → JSON | `fromJsonc(text)` | `jsonpilot from-jsonc a.jsonc` |
| JSON → CSV | `toCsv(text)` | `jsonpilot to-csv a.json` |
| CSV → JSON | `fromCsv(text)` | `jsonpilot from-csv a.csv` |
| JSON → YAML | `toYaml(text)` | `jsonpilot to-yaml a.json` |
| YAML → JSON | `fromYaml(text)` | `jsonpilot from-yaml a.yaml` |
| JSON → XML | `toXml(text)` | `jsonpilot to-xml a.json` |
| JSON → SQL | `toSql(text)` | `jsonpilot to-sql a.json` |
| JSON → Markdown | `toMarkdown(text)` | `jsonpilot to-markdown a.json` |
| Types | `toTypes(text, "go")` | `jsonpilot types a.json --lang go` |
| JSON Schema | `toSchema(text)` | `jsonpilot schema a.json` |
| Flatten | `flatten(text)` | `jsonpilot flatten a.json` |
| Unflatten | `unflatten(text)` | `jsonpilot unflatten a.json` |
| Compare | `diff(a, b)` | `jsonpilot diff a.json b.json` |
| Deep-merge | `merge(a, b)` | `jsonpilot merge a.json b.json` |

**Types** can be generated for TypeScript, Python, Java, C#, Go, Kotlin, Swift, Rust and PHP, in styles such as TypeScript type aliases, Pydantic models or Java records.

**Useful terminal options:**

- `-o file` saves the result instead of printing it
- `--indent 4` or `--indent tab` sets the indentation
- `--table users --dialect mysql` for `to-sql` (also `postgres`, `sqlite`, `sqlserver`)
- `--lang python --name User --variant pydantic` for `types`
- `--delimiter ";"` for `to-csv` and `from-csv`

With no file, the terminal reads standard input, so you can pipe JSON in. Run `npx @jsonpilot/jsonpilot --help` to see everything.

**Exit codes:** `0` OK, `1` invalid JSON or files differ, `2` a usage error such as a missing file.

**Using `require` (CommonJS)?** That works too:

```js
const { format } = require("@jsonpilot/jsonpilot");
```

Works in Node 20+, browsers, Deno, Bun and edge runtimes, with TypeScript types included. The only dependency is [`yaml`](https://www.npmjs.com/package/yaml), for YAML.

## 🧭 More free tools

| Tool | What it does |
|---|---|
| [**SMTP Checker**](https://smtpchecker.com) | Test any SMTP server: SSL/TLS, login and a test email, plus MX, SPF, DKIM and DMARC checks |
| [**Loremly**](https://www.loremly.com) | Lorem Ipsum and placeholder content as text, HTML, Markdown, JSON or JSX |
| [**HTTP Audit**](https://httpaudit.vercel.app) | Check a website's security headers, CSP, TLS and cookies, graded A+ to F with fixes |

## 💬 Feedback

Found a bug or want a new tool? [Open an issue](https://github.com/jsonpilot/jsonpilot/issues). Every suggestion is read.

If JSONPilot saves you time, a ⭐ on this repo helps other developers find it.

---

<div align="center">

**[jsonpilot.com](https://jsonpilot.com/)** · Fast · Free · No sign-up

</div>
