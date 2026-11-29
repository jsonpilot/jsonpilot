import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const version = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version;
let dir: string;

function run(args: string[], input?: string) {
  const r = spawnSync(process.execPath, [cli, ...args], { input, encoding: 'utf8' });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

beforeAll(() => {
  if (!existsSync(cli)) throw new Error('Run "npm run build" before the CLI tests');
  dir = mkdtempSync(join(tmpdir(), 'jsonpilot-'));
  writeFileSync(join(dir, 'users.json'), '[{"id":1,"name":"Ada"},{"id":2,"name":"Linus"}]');
  writeFileSync(join(dir, 'bad.json'), '{"a":1,\n "b": [1,2,}');
  writeFileSync(join(dir, 'left.json'), '{"a":1,"b":2}');
  writeFileSync(join(dir, 'right.json'), '{"a":1,"b":3}');
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('CLI', () => {
  it('--version and --help', () => {
    expect(run(['--version']).stdout.trim()).toBe(version);
    const help = run(['--help']);
    expect(help.code).toBe(0);
    expect(help.stdout).toMatch(/Usage: jsonpilot <command>/);
  });

  it('validate: exit 0 when valid, 1 with line and column when not', () => {
    expect(run(['validate', join(dir, 'users.json')])).toMatchObject({ code: 0, stdout: '✔ Valid JSON\n' });
    const bad = run(['validate', join(dir, 'bad.json')]);
    expect(bad.code).toBe(1);
    expect(bad.stderr).toMatch(/line 2, column 12/);
  });

  it('reads standard input', () => {
    expect(run(['minify'], '{ "a" : [ 1 , 2 ] }').stdout).toBe('{"a":[1,2]}\n');
    expect(run(['format', '-', '--indent', 'tab'], '{"a":1}').stdout).toBe('{\n\t"a": 1\n}\n');
  });

  it('repair prints the fixes to stderr and the JSON to stdout', () => {
    const r = run(['repair'], "{a: 'x',}");
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ a: 'x' });
    expect(r.stderr).toMatch(/Quoted property name/);
  });

  it('converts and writes to a file with -o', () => {
    const out = join(dir, 'users.csv');
    const r = run(['to-csv', join(dir, 'users.json'), '-o', out]);
    expect(r.code).toBe(0);
    expect(readFileSync(out, 'utf8')).toBe('id,name\n1,Ada\n2,Linus\n');
  });

  it('generates types in other languages', () => {
    expect(run(['types', join(dir, 'users.json'), '--lang', 'go', '--name', 'User']).stdout).toMatch(/type User struct/);
  });

  it('diff exits 1 and lists changes', () => {
    const r = run(['diff', join(dir, 'left.json'), join(dir, 'right.json')]);
    expect(r.code).toBe(1);
    expect(r.stdout).toBe('~ $.b: 2 → 3\n');
    expect(run(['diff', join(dir, 'left.json'), join(dir, 'left.json')]).code).toBe(0);
  });

  it('exit 2 with a clear message for usage errors', () => {
    expect(run(['nope'])).toMatchObject({ code: 2, stderr: expect.stringMatching(/Unknown command "nope"/) });
    expect(run(['validate', join(dir, 'missing.json')]).stderr).toMatch(/File not found/);
    expect(run(['types', '--lang', 'cobol'], '{}').stderr).toMatch(/--lang must be one of/);
  });
});
