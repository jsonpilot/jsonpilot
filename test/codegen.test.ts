import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { CODEGEN_VARIANTS, generateCode, type CodeLang, type CodegenOptions } from '../src/convert/codegen';
import { parse, type JsonValue } from '../src/json';

const json = (s: string): JsonValue => parse(s).value;

/** Nested object, array of objects with a missing + a null key, renamed and reserved keys, int vs float,
 *  a big integer (LosslessNumber), a LosslessNumber float (1.0), a mixed array and an empty array. */
const SAMPLE = json(`{
  "id": 12345678901234567890,
  "count": 3,
  "ratio": 1.0,
  "user-name": "ann",
  "class": "x",
  "type": "t",
  "this": "me",
  "tags": ["a"],
  "mixed": [1, "a"],
  "empty": [],
  "shipping_address": {"zip": "02134"},
  "items": [{"sku": "x", "price": 9.5}, {"sku": "y", "price": 3, "note": null}]
}`);
const TOP_ARRAY = json('[{"a": 1}, {"a": 2, "b": "x"}]');
const NULLABLE = json('{"rows": [{"n": 1, "s": "a"}, {"n": null, "s": "b"}]}');

const gen = (value: JsonValue, lang: CodeLang, o: Partial<CodegenOptions> = {}) =>
  generateCode(value, lang, { rootName: 'Root', variant: CODEGEN_VARIANTS[lang][0][0], optionalNulls: false, ...o });

/** Assert every snippet appears in the output (keeps tests readable without full snapshots). */
function has(out: string, ...snippets: (string | RegExp)[]) {
  for (const s of snippets) {
    if (typeof s === 'string') expect(out, `missing: ${s}`).toContain(s);
    else expect(out).toMatch(s);
  }
}

const ALL: [CodeLang, string][] = (Object.keys(CODEGEN_VARIANTS) as CodeLang[]).flatMap((lang) =>
  CODEGEN_VARIANTS[lang].map(([v]) => [lang, v] as [CodeLang, string]),
);

describe('variants table', () => {
  it('lists the expected variants, default first', () => {
    expect(CODEGEN_VARIANTS.typescript.map(([v]) => v)).toEqual(['interface', 'type']);
    expect(CODEGEN_VARIANTS.python.map(([v]) => v)).toEqual(['dataclass', 'pydantic', 'typeddict']);
    expect(CODEGEN_VARIANTS.java.map(([v]) => v)).toEqual(['class', 'record', 'lombok']);
    expect(CODEGEN_VARIANTS.csharp.map(([v]) => v)).toEqual(['class', 'record']);
    expect(CODEGEN_VARIANTS.go.map(([v]) => v)).toEqual(['struct']);
    expect(CODEGEN_VARIANTS.kotlin.map(([v]) => v)).toEqual(['data-class', 'serializable']);
    expect(CODEGEN_VARIANTS.swift.map(([v]) => v)).toEqual(['codable']);
    expect(CODEGEN_VARIANTS.rust.map(([v]) => v)).toEqual(['serde']);
    expect(CODEGEN_VARIANTS.php.map(([v]) => v)).toEqual(['class']);
  });
  it('falls back to the default variant for an unknown one', () => {
    expect(gen(SAMPLE, 'typescript', { variant: 'nope' })).toBe(gen(SAMPLE, 'typescript'));
  });
});

describe('every language and variant', () => {
  const edgeInputs = ['null', '[]', '{}', '[[]]', '[null]', '"x"', '1.5', 'true', '{"__proto__": {"a": 1}, "constructor": 1}',
    '{"名前": 1, "": 2, "-": 3}', '[1, {"a": 1}, [{"b": 2}]]', '{"a": [[[{"deep": [1.5]}]]]}'];
  it.each(ALL)('%s/%s: never throws and ends with a newline', (lang, variant) => {
    for (const src of [...edgeInputs, '{"x":1}']) {
      const out = gen(json(src), lang, { variant });
      expect(out.endsWith('\n')).toBe(true);
      expect(out.endsWith('\n\n')).toBe(false);
    }
    expect(gen(SAMPLE, lang, { variant, optionalNulls: true }).endsWith('\n')).toBe(true);
  });
});

describe('model inference (via TypeScript output)', () => {
  it('names nested types from keys and array items from the singular key', () => {
    const out = gen(json('{"shipping_address": {"a": 1}, "users": [{"b": 1}], "categories": [{"c": 1}], "addresses": [{"d": 1}], "data": [{"e": 1}]}'), 'typescript');
    has(out, 'shipping_address: ShippingAddress;', 'users: User[];', 'categories: Category[];', 'addresses: Address[];', 'data: DataItem[];');
    has(out, 'export interface ShippingAddress', 'export interface User ', 'export interface Category ', 'export interface Address ');
  });
  it('reuses one type for identical shapes', () => {
    const out = gen(json('{"home": {"zip": "1", "n": 2}, "work": {"n": 3, "zip": "2"}}'), 'typescript');
    has(out, 'home: Home;', 'work: Home;');
    expect(out).not.toContain('interface Work');
  });
  it('resolves name collisions with numeric suffixes', () => {
    const out = gen(json('{"address": {"zip": "1"}, "user": {"address": {"street": "x"}}}'), 'typescript');
    has(out, 'export interface Address {', 'export interface Address2 {', 'address: Address2;');
  });
  it('sanitizes the root name', () => {
    expect(gen(json('{"a":1}'), 'typescript', { rootName: 'my api-response' })).toContain('export interface MyApiResponse {');
    expect(gen(json('{"a":1}'), 'typescript', { rootName: '  ' })).toContain('export interface Root {');
    expect(gen(json('{"a":1}'), 'typescript', { rootName: '123' })).toContain('export interface Type123 {');
  });
  it('avoids type names that clash with the language', () => {
    expect(gen(json('{"string": {"a": 1}}'), 'java')).toContain('public static class StringModel {');
    expect(gen(json('{"list": {"a": 1}}'), 'php')).toContain('class ListModel');
  });
  it('emits the root type first, nested types after', () => {
    const out = gen(SAMPLE, 'typescript');
    expect(out.indexOf('interface Root')).toBeLessThan(out.indexOf('interface ShippingAddress'));
    expect(out.indexOf('interface ShippingAddress')).toBeLessThan(out.indexOf('interface Item'));
  });
  it('merges array items: missing keys optional, null keys nullable, int+float → float', () => {
    const out = gen(json('[{"a": 1, "b": "x", "c": 1}, {"a": 2.5, "b": null}]'), 'go');
    has(out, /A\s+float64\s+`json:"a"`/, /B\s+\*string\s+`json:"b"`/, /C\s+\*int64\s+`json:"c,omitempty"`/);
  });
  it('treats 1.0 as float and a 20-digit integer as an integer', () => {
    const out = gen(json('{"big": 12345678901234567890, "f": 1.0, "e": 1e2, "mix": [1, 98765432109876543210]}'), 'rust');
    has(out, 'pub big: i64,', 'pub f: f64,', 'pub e: f64,', 'pub mix: Vec<i64>,');
  });
});

describe('TypeScript', () => {
  it('interface variant', () => {
    const out = gen(SAMPLE, 'typescript');
    has(out, 'export interface Root {', 'id: number;', '"user-name": string;', 'class: string;', 'tags: string[];',
      'mixed: (string | number)[];', 'empty: unknown[];', 'shipping_address: ShippingAddress;', 'items: Item[];',
      'export interface Item {', 'sku: string;', 'price: number;', 'note?: null;');
  });
  it('type variant', () => {
    has(gen(SAMPLE, 'typescript', { variant: 'type' }), 'export type Root = {', 'export type Item = {', '};');
  });
  it('optionalNulls', () => {
    expect(gen(NULLABLE, 'typescript')).toContain('  n: number | null;');
    expect(gen(NULLABLE, 'typescript', { optionalNulls: true })).toContain('  n?: number | null;');
  });
  it('top-level array and primitive', () => {
    has(gen(TOP_ARRAY, 'typescript'), 'export type RootList = Root[];', 'export interface Root {', 'b?: string;');
    expect(gen(json('"hello"'), 'typescript')).toBe('export type Root = string;\n');
    expect(gen(json('[1, 2]'), 'typescript')).toBe('export type Root = number[];\n');
    expect(gen(json('null'), 'typescript')).toBe('export type Root = null;\n');
  });
  it('output is syntactically valid TypeScript', () => {
    for (const variant of ['interface', 'type']) {
      for (const v of [SAMPLE, TOP_ARRAY, NULLABLE, json('{"a": [1, "x", {"b": [null]}], "e": {}}')]) {
        const r = ts.transpileModule(gen(v, 'typescript', { variant }), { reportDiagnostics: true });
        expect(r.diagnostics ?? []).toEqual([]);
      }
    }
  });
});

describe('Python', () => {
  it('dataclass variant', () => {
    const out = gen(SAMPLE, 'python');
    has(out, 'from dataclasses import dataclass, field', 'from typing import Any, List, Optional, Union',
      '@dataclass\nclass Root:', 'id: int', 'count: int', 'ratio: float',
      'user_name: str = field(metadata={"json_key": "user-name"})', 'class_: str = field(metadata={"json_key": "class"})',
      'mixed: List[Union[str, int]]', 'empty: List[Any]', 'shipping_address: ShippingAddress', 'items: List[Item]',
      'price: float', 'note: Optional[Any] = None');
    // Referenced classes are defined first, and defaulted fields come last.
    expect(out.indexOf('class Item:')).toBeLessThan(out.indexOf('class Root:'));
    const root = out.slice(out.indexOf('class Root:'));
    expect(root.indexOf('note')).toBe(-1);
  });
  it('dataclass puts defaulted fields after required ones', () => {
    const out = gen(json('[{"a": 1, "b": 2}, {"b": 3}]'), 'python');
    expect(out).toMatch(/b: int\n {4}a: Optional\[int\] = None/);
  });
  it('pydantic variant', () => {
    const out = gen(SAMPLE, 'python', { variant: 'pydantic' });
    has(out, 'from pydantic import BaseModel, Field', 'class Root(BaseModel):', 'user_name: str = Field(alias="user-name")',
      'class_: str = Field(alias="class")', 'note: Optional[Any] = None');
  });
  it('typeddict variant uses functional syntax only when needed', () => {
    const out = gen(SAMPLE, 'python', { variant: 'typeddict' });
    has(out, 'Root = TypedDict("Root", {', '"user-name": str,', '"class": str,', 'class Item(TypedDict):',
      'note: NotRequired[Optional[Any]]', 'NotRequired', 'TypedDict');
  });
  it('optionalNulls', () => {
    expect(gen(NULLABLE, 'python')).toContain('n: Optional[int]\n');
    expect(gen(NULLABLE, 'python', { optionalNulls: true })).toContain('n: Optional[int] = None');
  });
  it('top-level array and primitive', () => {
    has(gen(TOP_ARRAY, 'python'), 'class Root:', 'RootList = List[Root]', 'b: Optional[str] = None');
    expect(gen(json('"hello"'), 'python')).toBe('Root = str\n');
  });
});

describe('Java', () => {
  it('class variant (POJO)', () => {
    const out = gen(SAMPLE, 'java');
    has(out, 'import com.fasterxml.jackson.annotation.JsonProperty;', 'import java.util.List;', 'public class Root {',
      'private long id;', 'private double ratio;', '@JsonProperty("user-name")\n    private String userName;',
      '@JsonProperty("class")\n    private String classValue;', '@JsonProperty("this")', 'private List<Object> mixed;',
      'private List<Object> empty;', 'private ShippingAddress shippingAddress;', 'private List<Item> items;',
      'public String getUserName() { return userName; }', 'public void setUserName(String userName)',
      'public static class Item {', 'private Object note;');
  });
  it('boxes nullable numbers', () => {
    has(gen(NULLABLE, 'java'), 'private Long n;', 'private List<Row> rows;');
  });
  it('record variant', () => {
    const out = gen(SAMPLE, 'java', { variant: 'record' });
    has(out, 'public record Root(', 'long id,', '@JsonProperty("user-name") String userName,', 'public record Item(', 'Object note');
  });
  it('lombok variant', () => {
    const out = gen(SAMPLE, 'java', { variant: 'lombok' });
    has(out, 'import lombok.Data;', '@Data\npublic class Root {', '@Data\n    public static class Item {', 'private String userName;');
    expect(out).not.toContain('getUserName');
  });
  it('top-level array and primitive', () => {
    has(gen(TOP_ARRAY, 'java'), 'deserialize it as List<Root>', 'public class Root {', 'private String b;');
    expect(gen(json('"hello"'), 'java')).toContain('The JSON root is a string, so there is no class to generate.');
  });
});

describe('C#', () => {
  it('class variant', () => {
    const out = gen(SAMPLE, 'csharp');
    has(out, 'using System.Text.Json.Serialization;', 'using System.Collections.Generic;', 'public class Root',
      '[JsonPropertyName("id")]\n    public long Id { get; set; }', '[JsonPropertyName("ratio")]\n    public double Ratio',
      '[JsonPropertyName("user-name")]\n    public string UserName { get; set; }', '[JsonPropertyName("class")]\n    public string Class',
      'public List<object> Mixed', 'public List<object> Empty', 'public ShippingAddress ShippingAddress', 'public object? Note { get; set; }');
  });
  it('record variant', () => {
    const out = gen(SAMPLE, 'csharp', { variant: 'record' });
    has(out, 'public record Root(', '[property: JsonPropertyName("user-name")] string UserName,',
      '[property: JsonPropertyName("note")] object? Note = null');
  });
  it('renames a property that matches its type name', () => {
    expect(gen(json('{"item": {"item": 1}}'), 'csharp')).toContain('public long ItemValue { get; set; }');
  });
  it('nullable value types', () => {
    expect(gen(NULLABLE, 'csharp')).toContain('public long? N { get; set; }');
  });
  it('top-level array and primitive', () => {
    has(gen(TOP_ARRAY, 'csharp'), 'deserialize it as List<Root>', 'public string? B { get; set; }');
    expect(gen(json('42'), 'csharp')).toContain('The JSON root is a number, so there is no class to generate.');
  });
});

describe('Go', () => {
  it('struct variant', () => {
    const out = gen(SAMPLE, 'go');
    has(out, 'package main', 'type Root struct {', /ID\s+int64\s+`json:"id"`/, /Ratio\s+float64\s+`json:"ratio"`/,
      /UserName\s+string\s+`json:"user-name"`/, /Class\s+string\s+`json:"class"`/, /Mixed\s+\[\]interface\{\}/,
      /Empty\s+\[\]interface\{\}/, /ShippingAddress\s+ShippingAddress\s+`json:"shipping_address"`/, /Items\s+\[\]Item/,
      /Note\s+interface\{\}\s+`json:"note,omitempty"`/);
  });
  it('nullable fields are pointers; omitempty only for optional ones', () => {
    expect(gen(NULLABLE, 'go')).toMatch(/N\s+\*int64\s+`json:"n"`/);
    expect(gen(NULLABLE, 'go', { optionalNulls: true })).toMatch(/N\s+\*int64\s+`json:"n,omitempty"`/);
  });
  it('top-level array and primitive', () => {
    has(gen(TOP_ARRAY, 'go'), 'type RootList []Root', /B\s+\*string\s+`json:"b,omitempty"`/);
    expect(gen(json('"hello"'), 'go')).toBe('package main\n\ntype Root string\n');
  });
});

describe('Kotlin', () => {
  it('data-class variant', () => {
    const out = gen(SAMPLE, 'kotlin');
    has(out, 'data class Root(', 'val id: Long,', 'val ratio: Double,', 'val userName: String /* JSON key: "user-name" */',
      'val `class`: String,', 'val mixed: List<Any>,', 'val empty: List<Any>,', 'val shippingAddress: ShippingAddress',
      'val items: List<Item>', 'val note: Any? = null');
  });
  it('serializable variant', () => {
    const out = gen(SAMPLE, 'kotlin', { variant: 'serializable' });
    has(out, 'import kotlinx.serialization.Serializable', 'import kotlinx.serialization.SerialName',
      'import kotlinx.serialization.json.JsonElement', '@Serializable\ndata class Root(', '@SerialName("user-name")\n    val userName: String',
      'val `class`: String', 'val mixed: List<JsonElement>', 'val note: JsonElement? = null', '@SerialName("shipping_address")');
  });
  it('escapes $ in SerialName and uses a plain class for empty objects', () => {
    const out = gen(json('{"$id": 1, "meta": {}}'), 'kotlin', { variant: 'serializable' });
    has(out, '@SerialName("\\$id")', '@Serializable\nclass Meta');
  });
  it('optionalNulls', () => {
    expect(gen(NULLABLE, 'kotlin')).toContain('val n: Long?,');
    expect(gen(NULLABLE, 'kotlin', { optionalNulls: true })).toContain('val n: Long? = null');
  });
  it('top-level array and primitive', () => {
    has(gen(TOP_ARRAY, 'kotlin'), 'typealias RootList = List<Root>', 'val b: String? = null');
    expect(gen(json('"hello"'), 'kotlin')).toBe('typealias Root = String\n');
  });
});

describe('Swift', () => {
  it('codable variant', () => {
    const out = gen(SAMPLE, 'swift');
    has(out, 'import Foundation', 'struct Root: Codable {', 'let id: Int', 'let ratio: Double', 'let userName: String',
      'let `class`: String', 'let mixed: [JSONValue]', 'let empty: [JSONValue]', 'let shippingAddress: ShippingAddress',
      'let items: [Item]', 'let note: JSONValue?', 'enum CodingKeys: String, CodingKey {', 'case userName = "user-name"',
      'case shippingAddress = "shipping_address"', 'case `class`\n', 'enum JSONValue: Codable {');
  });
  it('omits CodingKeys and the JSONValue helper when not needed', () => {
    const out = gen(json('{"a": 1, "books": [{"c": "x"}]}'), 'swift');
    expect(out).not.toContain('CodingKeys');
    expect(out).not.toContain('JSONValue');
    has(out, 'let books: [Book]', 'struct Book: Codable {');
  });
  it('top-level array and primitive', () => {
    has(gen(TOP_ARRAY, 'swift'), 'typealias RootList = [Root]', 'let b: String?');
    expect(gen(json('"hello"'), 'swift')).toBe('import Foundation\n\ntypealias Root = String\n');
  });
});

describe('Rust', () => {
  it('serde variant', () => {
    const out = gen(SAMPLE, 'rust');
    has(out, 'use serde::{Deserialize, Serialize};', '#[derive(Debug, Clone, Serialize, Deserialize)]\npub struct Root {',
      'pub id: i64,', 'pub ratio: f64,', '#[serde(rename = "user-name")]\n    pub user_name: String,', 'pub r#type: String,',
      'pub mixed: Vec<serde_json::Value>,', 'pub empty: Vec<serde_json::Value>,', 'pub shipping_address: ShippingAddress,',
      'pub items: Vec<Item>,', '#[serde(default, skip_serializing_if = "Option::is_none")]\n    pub note: Option<serde_json::Value>,');
  });
  it('renames keywords that cannot be raw identifiers', () => {
    expect(gen(json('{"self": 1}'), 'rust')).toContain('#[serde(rename = "self")]\n    pub self_: i64,');
  });
  it('top-level array and primitive', () => {
    has(gen(TOP_ARRAY, 'rust'), 'pub type RootList = Vec<Root>;', 'pub b: Option<String>,');
    expect(gen(json('"hello"'), 'rust')).toBe('pub type Root = String;\n');
  });
});

describe('PHP', () => {
  it('class variant', () => {
    const out = gen(SAMPLE, 'php');
    has(out, '<?php\n\ndeclare(strict_types=1);', 'class Root\n{', 'public int $id,', 'public float $ratio,',
      'public string $userName,', 'public string $class,', 'public string $thisValue,', 'public array $mixed,', 'public array $empty,',
      'public ShippingAddress $shippingAddress,', '/** @var Item[] */', 'public mixed $note = null,',
      "userName: $data['user-name'],", "thisValue: $data['this'],", "shippingAddress: ShippingAddress::fromArray($data['shipping_address']),",
      "items: array_map(static fn ($item) => Item::fromArray($item), $data['items']),", "note: $data['note'] ?? null,");
  });
  it('converts nullable nested objects safely', () => {
    expect(gen(json('[{"a": {"x": 1}}, {"a": null}]'), 'php')).toContain("a: isset($data['a']) ? A::fromArray($data['a']) : null,");
  });
  it('top-level array and primitive', () => {
    has(gen(TOP_ARRAY, 'php'), 'The JSON root is an array', 'public ?string $b = null,');
    expect(gen(json('"hello"'), 'php')).toContain('The JSON root is a string, so there is no class to generate.');
  });
});
