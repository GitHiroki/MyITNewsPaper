/**
 * json.ts
 * 整数と小数を区別して読み書きする JSON。
 *
 * JavaScript の JSON.parse / JSON.stringify は整数と小数を区別しない（2.0 が 2 になる）。
 * 読むほう（parseJson）は Claude の要約の応答を読むのに使い、受け付ける書き方とエラーの文言は Python の json.loads と同じ。
 * 書くほう（stringifyJson）は過去分（archive/*.json）を書くのに使い、これまでと同じ字下げ・エスケープ
 * （Python の json.dumps(ensure_ascii=False, indent=2) と同じ形）で書く。
 */

import { NamedError } from "./named_error.ts";
import { formatFloat } from "./number_format.ts";

// ===== 読む =====

/** 整数。桁数に上限を設けず、元の数字の並びのまま持つ */
export class JsonInt {
  readonly digits: string;
  constructor(digits: string) {
    this.digits = digits;
  }
}

/** 小数。倍精度で持つ */
export class JsonFloat {
  readonly value: number;
  constructor(value: number) {
    this.value = value;
  }
}

/** parseJson の結果。オブジェクトはキーの並びを保つため Map にする */
export type ParsedJson = string | boolean | null | JsonInt | JsonFloat | ParsedJson[] | Map<string, ParsedJson>;

// 4300 桁を超える整数は読まない（Python 3.11 以降の json.loads と同じ）
const INT_MAX_DIGITS = 4300;
const JSON_SPACE = /[ \t\n\r]*/y;
const JSON_NUMBER = /(-?(?:0|[1-9]\d*))(\.\d+)?([eE][-+]?\d+)?/y;

function decodeError(msg: string, text: string, pos: number): NamedError {
  const before = text.slice(0, pos);
  const line = before.split("\n").length;
  const column = pos - before.lastIndexOf("\n");
  return new NamedError("JSONDecodeError", `${msg}: line ${line} column ${column} (char ${pos})`);
}

/** JSON を読む（NaN / Infinity を受け付け、整数と小数を区別する）。読めなければ JSONDecodeError という名前のエラーを投げる */
export function parseJson(text: string): ParsedJson {
  if (text.startsWith("\ufeff")) throw decodeError("Unexpected UTF-8 BOM (decode using utf-8-sig)", text, 0);
  let pos = 0;

  const skipSpace = (): void => {
    JSON_SPACE.lastIndex = pos;
    JSON_SPACE.exec(text);
    pos = JSON_SPACE.lastIndex;
  };

  const parseString = (): string => {
    // 呼ばれたときは pos が開きの " の次を指している
    const begin = pos - 1;
    let out = "";
    for (;;) {
      if (pos >= text.length) throw decodeError("Unterminated string starting at", text, begin);
      const ch = text[pos]!;
      if (ch === '"') {
        pos++;
        return out;
      }
      if (ch === "\\") {
        const esc = text[pos + 1];
        if (esc === undefined) throw decodeError("Unterminated string starting at", text, begin);
        const simple: Record<string, string> = { '"': '"', "\\": "\\", "/": "/", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" };
        if (esc in simple) {
          out += simple[esc];
          pos += 2;
          continue;
        }
        if (esc !== "u") throw decodeError("Invalid \\escape", text, pos);
        const hex = text.slice(pos + 2, pos + 6);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) throw decodeError("Invalid \\uXXXX escape", text, pos + 1);
        let code = parseInt(hex, 16);
        pos += 6;
        // 上位サロゲートの直後に下位サロゲートが続くときだけ1文字にまとめる
        if (code >= 0xd800 && code <= 0xdbff && text.startsWith("\\u", pos)) {
          const hex2 = text.slice(pos + 2, pos + 6);
          if (/^[0-9a-fA-F]{4}$/.test(hex2)) {
            const low = parseInt(hex2, 16);
            if (low >= 0xdc00 && low <= 0xdfff) {
              code = 0x10000 + ((code - 0xd800) << 10) + (low - 0xdc00);
              pos += 6;
            }
          }
        }
        out += String.fromCodePoint(code);
        continue;
      }
      if (ch < " ") throw decodeError("Invalid control character at", text, pos);
      out += ch;
      pos++;
    }
  };

  const parseValue = (): ParsedJson => {
    const ch = text[pos];
    if (ch === '"') {
      pos++;
      return parseString();
    }
    if (ch === "{") return parseObject();
    if (ch === "[") return parseArray();
    for (const [word, value] of [
      ["null", null],
      ["true", true],
      ["false", false],
      ["NaN", new JsonFloat(NaN)],
      ["Infinity", new JsonFloat(Infinity)],
      ["-Infinity", new JsonFloat(-Infinity)],
    ] as const) {
      if (text.startsWith(word, pos)) {
        pos += word.length;
        return value;
      }
    }
    JSON_NUMBER.lastIndex = pos;
    const m = JSON_NUMBER.exec(text);
    if (m) {
      pos = JSON_NUMBER.lastIndex;
      const [all, intPart, frac, exp] = m;
      if (frac !== undefined || exp !== undefined) return new JsonFloat(Number(all));
      const digits = intPart === "-0" ? "0" : intPart!;
      if (digits.replace("-", "").length > INT_MAX_DIGITS) {
        throw new NamedError("ValueError", `Exceeds the limit (${INT_MAX_DIGITS} digits) for integer string conversion`);
      }
      return new JsonInt(digits);
    }
    throw decodeError("Expecting value", text, pos);
  };

  const parseArray = (): ParsedJson[] => {
    pos++;
    const items: ParsedJson[] = [];
    skipSpace();
    if (text[pos] === "]") {
      pos++;
      return items;
    }
    for (;;) {
      skipSpace();
      items.push(parseValue());
      skipSpace();
      if (text[pos] === "]") {
        pos++;
        return items;
      }
      if (text[pos] !== ",") throw decodeError("Expecting ',' delimiter", text, pos);
      pos++;
      skipSpace();
      if (text[pos] === "]") throw decodeError("Illegal trailing comma before end of array", text, pos);
    }
  };

  const parseObject = (): Map<string, ParsedJson> => {
    pos++;
    const obj = new Map<string, ParsedJson>();
    skipSpace();
    if (text[pos] === "}") {
      pos++;
      return obj;
    }
    for (;;) {
      skipSpace();
      if (text[pos] !== '"') throw decodeError("Expecting property name enclosed in double quotes", text, pos);
      pos++;
      const key = parseString();
      skipSpace();
      if (text[pos] !== ":") throw decodeError("Expecting ':' delimiter", text, pos);
      pos++;
      skipSpace();
      // 同じキーが2回出たら、キーの位置は最初のまま、値を後のもので上書きする
      obj.set(key, parseValue());
      skipSpace();
      if (text[pos] === "}") {
        pos++;
        return obj;
      }
      if (text[pos] !== ",") throw decodeError("Expecting ',' delimiter", text, pos);
      pos++;
      skipSpace();
      if (text[pos] === "}") throw decodeError("Illegal trailing comma before end of object", text, pos);
    }
  };

  skipSpace();
  const value = parseValue();
  skipSpace();
  if (pos !== text.length) throw decodeError("Extra data", text, pos);
  return value;
}

// ===== 書く =====

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

/** 制御文字と " \ だけをエスケープする（日本語や絵文字はそのまま書く） */
function jsonString(s: string): string {
  const named: Record<string, string> = { '"': '\\"', "\\": "\\\\", "\b": "\\b", "\f": "\\f", "\n": "\\n", "\r": "\\r", "\t": "\\t" };
  return `"${s.replace(/[\x00-\x1f"\\]/g, (ch) => named[ch] ?? `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`)}"`;
}

function jsonFloat(x: number): string {
  if (Number.isNaN(x)) return "NaN";
  if (x === Infinity) return "Infinity";
  if (x === -Infinity) return "-Infinity";
  return formatFloat(x);
}

/**
 * 2 字下げの JSON を書く。
 * JavaScript の数値には整数と小数の区別が無いので、floatKeys に挙げたキーの数値は
 * 小数として（2 → 2.0）、それ以外の整数は整数として書く。
 */
export function stringifyJson(value: JsonValue, floatKeys: ReadonlySet<string> = new Set()): string {
  const write = (v: JsonValue, level: number, asFloat: boolean): string => {
    if (v === null) return "null";
    if (v === true) return "true";
    if (v === false) return "false";
    if (typeof v === "string") return jsonString(v);
    if (typeof v === "number") return asFloat || !Number.isInteger(v) ? jsonFloat(v) : String(v);
    const inner = "  ".repeat(level + 1);
    const outer = "  ".repeat(level);
    if (Array.isArray(v)) {
      if (!v.length) return "[]";
      return `[\n${v.map((x) => inner + write(x, level + 1, asFloat)).join(",\n")}\n${outer}]`;
    }
    const entries = Object.entries(v);
    if (!entries.length) return "{}";
    const lines = entries.map(([k, x]) => `${inner}${jsonString(k)}: ${write(x, level + 1, floatKeys.has(k))}`);
    return `{\n${lines.join(",\n")}\n${outer}}`;
  };
  return write(value, 0, false);
}
