/**
 * pyformat.ts
 * 文字列・数値・JSON を Python の組み込み関数と同じ決まりで扱うための、各モジュールで共有する小さな道具。
 *
 * 保存済みの過去分（archive/*.json）やページの HTML、Step Summary の書式は、これまでに書き出してきた形を
 * そのまま引き継ぐ。そのため書式の細部（小数の書き方、空白の扱い、文字参照、JSON の字下げ）は
 * ここで Python と同じ結果になるようにそろえている。
 */

import { decodeHTML } from "entities";

// ===== 空白と文字列 =====

// Python の str.split() / str.strip() が空白として扱う文字（str.isspace() が真になる文字）
const PY_SPACE = "\\t\\n\\v\\f\\r\\x1c-\\x1f \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
const PY_SPACE_RUN = new RegExp(`[${PY_SPACE}]+`);
const PY_STRIP = new RegExp(`^[${PY_SPACE}]+|[${PY_SPACE}]+$`, "g");

/** Python の str.split()（引数なし）と同じく、空白で区切って空の要素を捨てる */
export function pySplit(text: string): string[] {
  return text.split(PY_SPACE_RUN).filter(Boolean);
}

/** Python の " ".join(text.split()) と同じく、空白の並びを1つの空白にまとめて前後の空白を除く */
export function squeezeSpaces(text: string): string {
  return pySplit(text).join(" ");
}

/** Python の str.strip() と同じく、前後の空白を除く */
export function pyStrip(text: string): string {
  return text.replace(PY_STRIP, "");
}

/** Python のスライス s[:n] と同じく、コードポイント単位で先頭 n 文字を取る */
export function headChars(s: string, n: number): string {
  const chars = Array.from(s);
  return chars.length <= n ? s : chars.slice(0, n).join("");
}

// ===== HTML の文字参照 =====

/** Python の html.escape(s, quote=True) と同じく、& < > " ' を文字参照にする */
export function escapeHtml(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#x27;");
}

// 数値文字参照で Windows-1252 の文字として読み替える番号（HTML の仕様と Python の html.unescape と同じ）
const CHARREF_REPLACEMENTS: Record<number, number> = {
  0x00: 0xfffd, 0x0d: 0x0d, 0x80: 0x20ac, 0x81: 0x81, 0x82: 0x201a, 0x83: 0x0192, 0x84: 0x201e, 0x85: 0x2026,
  0x86: 0x2020, 0x87: 0x2021, 0x88: 0x02c6, 0x89: 0x2030, 0x8a: 0x0160, 0x8b: 0x2039, 0x8c: 0x0152, 0x8d: 0x8d,
  0x8e: 0x017d, 0x8f: 0x8f, 0x90: 0x90, 0x91: 0x2018, 0x92: 0x2019, 0x93: 0x201c, 0x94: 0x201d, 0x95: 0x2022,
  0x96: 0x2013, 0x97: 0x2014, 0x98: 0x02dc, 0x99: 0x2122, 0x9a: 0x0161, 0x9b: 0x203a, 0x9c: 0x0153, 0x9d: 0x9d,
  0x9e: 0x017e, 0x9f: 0x0178,
};

/** 数値文字参照で書かれていても文字にせず捨てる番号（制御文字と非文字） */
function isDroppedCodePoint(n: number): boolean {
  return (
    (n >= 0x01 && n <= 0x08) ||
    n === 0x0b ||
    (n >= 0x0e && n <= 0x1f) ||
    (n >= 0x7f && n <= 0x9f) ||
    (n >= 0xfdd0 && n <= 0xfdef) ||
    (n & 0xfffe) === 0xfffe
  );
}

const CHARREF = /&(#[0-9]+;?|#[xX][0-9a-fA-F]+;?|[^\t\n\f <&#;]{1,32};?)/g;

/** Python の html.unescape と同じ規則で文字参照を文字に戻す */
export function unescapeHtml(s: string): string {
  if (!s.includes("&")) return s;
  return s.replace(CHARREF, (_, ref: string) => {
    if (ref[0] !== "#") return decodeHTML(`&${ref}`);
    const body = ref.endsWith(";") ? ref.slice(0, -1) : ref;
    const num = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
    if (num in CHARREF_REPLACEMENTS) return String.fromCodePoint(CHARREF_REPLACEMENTS[num]!);
    if ((num >= 0xd800 && num <= 0xdfff) || num > 0x10ffff) return "\ufffd";
    if (isDroppedCodePoint(num)) return "";
    return String.fromCodePoint(num);
  });
}

/** RSS の summary に混ざる HTML タグ・実体参照を落として1行にする */
export function plainText(text: string): string {
  return squeezeSpaces(unescapeHtml(text.replace(/<[^>]+>/g, " ")));
}

// ===== 数値の書式と読み取り =====

/** Python の repr(float) と同じ書き方で小数を文字列にする（2 → "2.0"、0.00001 → "1e-05"） */
export function pyFloatRepr(x: number): string {
  if (Number.isNaN(x)) return "nan";
  if (x === Infinity) return "inf";
  if (x === -Infinity) return "-inf";
  if (x === 0) return Object.is(x, -0) ? "-0.0" : "0.0";
  const sign = x < 0 ? "-" : "";
  // toExponential() は値を一意に表せる最短の桁を返す。Python の repr も同じ桁を使う
  const [mantissa = "", expText = "0"] = Math.abs(x).toExponential().split("e");
  const digits = mantissa.replace(".", "");
  const exp = Number(expText);
  if (exp < -4 || exp >= 16) {
    const m = digits.length > 1 ? `${digits[0]}.${digits.slice(1)}` : digits;
    return `${sign}${m}e${exp < 0 ? "-" : "+"}${String(Math.abs(exp)).padStart(2, "0")}`;
  }
  if (exp < 0) return `${sign}0.${"0".repeat(-exp - 1)}${digits}`;
  if (digits.length <= exp + 1) return `${sign}${digits}${"0".repeat(exp + 1 - digits.length)}.0`;
  return `${sign}${digits.slice(0, exp + 1)}.${digits.slice(exp + 1)}`;
}

/** double の値を「整数の仮数 × 2 の指数」に分ける（丸めを正確に計算するため） */
function decompose(x: number): { mant: bigint; exp: number } {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, Math.abs(x));
  const bits = view.getBigUint64(0);
  const expBits = Number((bits >> 52n) & 0x7ffn);
  const frac = bits & ((1n << 52n) - 1n);
  return expBits === 0 ? { mant: frac, exp: -1074 } : { mant: frac | (1n << 52n), exp: expBits - 1075 };
}

/**
 * Python の f"{x:.Nf}" と同じ文字列にする。
 * toFixed は真ん中ちょうどの値を大きいほうへ丸め、1e21 以上では指数表記になるため、
 * 二進の値をそのまま 10 進に直して偶数丸めする。
 */
export function formatFixed(x: number, digits: number): string {
  if (Number.isNaN(x)) return "nan";
  if (!Number.isFinite(x)) return x < 0 ? "-inf" : "inf";
  const negative = x < 0 || Object.is(x, -0);
  const { mant, exp } = decompose(x);
  const scaled = mant * 10n ** BigInt(digits);
  let q: bigint;
  if (exp >= 0) {
    q = scaled << BigInt(exp);
  } else {
    const denom = 1n << BigInt(-exp);
    q = scaled / denom;
    const twice = (scaled % denom) * 2n;
    if (twice > denom || (twice === denom && q % 2n === 1n)) q += 1n;
  }
  let s = q.toString();
  if (digits > 0) {
    s = s.padStart(digits + 1, "0");
    s = `${s.slice(0, -digits)}.${s.slice(-digits)}`;
  }
  return (negative ? "-" : "") + s;
}

/** Python の f"{n:,}" と同じく、整数部に 3 桁ごとのカンマを入れる */
export function formatThousands(n: number): string {
  const [intPart, rest] = Number.isInteger(n) ? [BigInt(n).toString(), ""] : splitNumber(String(n));
  const sign = intPart.startsWith("-") ? "-" : "";
  const digits = sign ? intPart.slice(1) : intPart;
  return sign + digits.replace(/\B(?=(\d{3})+$)/g, ",") + rest;
}

function splitNumber(s: string): [string, string] {
  const m = s.match(/^(-?\d+)(.*)$/);
  return m ? [m[1]!, m[2]!] : [s, ""];
}

/** Python の例外と同じ名前を持つエラー（ログや理由の文字列に型名を載せるため） */
export class PyError extends Error {
  constructor(name: string, message = "") {
    super(message);
    this.name = name;
  }
}

/** float() と int() が前後から除く空白（str.split() と違い、ASCII の \x1c〜\x1f は除かない） */
const PY_NUM_SPACE = "\\t\\n\\v\\f\\r \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
const PY_NUM_STRIP = new RegExp(`^[${PY_NUM_SPACE}]+|[${PY_NUM_SPACE}]+$`, "g");
const PY_DIGITS = "\\d(?:_?\\d)*";
const PY_FLOAT_RE = new RegExp(`^[+-]?(?:${PY_DIGITS}(?:\\.(?:${PY_DIGITS})?)?|\\.${PY_DIGITS})(?:[eE][+-]?${PY_DIGITS})?$`);
const PY_SPECIAL_FLOAT_RE = /^([+-]?)(inf|infinity|nan)$/i;
const PY_INT_RE = new RegExp(`^[+-]?${PY_DIGITS}$`);

/** Python の float(文字列) と同じく数値に直す。直せなければ ValueError という名前の例外を投げる */
export function parsePyFloat(text: string): number {
  const s = text.replace(PY_NUM_STRIP, "");
  if (PY_FLOAT_RE.test(s)) return Number(s.replaceAll("_", ""));
  const special = s.match(PY_SPECIAL_FLOAT_RE);
  if (special) {
    if (special[2]!.toLowerCase() === "nan") return NaN;
    return special[1] === "-" ? -Infinity : Infinity;
  }
  throw new PyError("ValueError", `could not convert string to float: '${text}'`);
}

/** Python の int(文字列) と同じく整数に直す。直せなければ ValueError という名前の例外を投げる */
export function parsePyInt(text: string): number {
  const s = text.replace(PY_NUM_STRIP, "");
  if (!PY_INT_RE.test(s)) throw new PyError("ValueError", `invalid literal for int() with base 10: '${text}'`);
  return parseInt(s.replaceAll("_", ""), 10);
}

// ===== Python の json.loads と同じ規則で読む JSON =====

/** 整数。Python の int は桁数に上限が無いので、元の数字の並びのまま持つ */
export class PyInt {
  readonly digits: string;
  constructor(digits: string) {
    this.digits = digits;
  }
}

/** 小数。Python の float と同じく倍精度で持つ */
export class PyFloat {
  readonly value: number;
  constructor(value: number) {
    this.value = value;
  }
}

/** json.loads の結果。辞書は Python と同じくキーの並びを保つため Map にする */
export type PyValue = string | boolean | null | PyInt | PyFloat | PyValue[] | Map<string, PyValue>;

// Python 3.11 以降は 4300 桁を超える整数の文字列変換を拒む
const PY_INT_MAX_DIGITS = 4300;
const JSON_SPACE = /[ \t\n\r]*/y;
const JSON_NUMBER = /(-?(?:0|[1-9]\d*))(\.\d+)?([eE][-+]?\d+)?/y;

function decodeError(msg: string, text: string, pos: number): PyError {
  const before = text.slice(0, pos);
  const line = before.split("\n").length;
  const column = pos - before.lastIndexOf("\n");
  return new PyError("JSONDecodeError", `${msg}: line ${line} column ${column} (char ${pos})`);
}

/** Python の json.loads と同じ規則で JSON を読む（NaN / Infinity を受け付け、整数と小数を区別する） */
export function pyJsonLoads(text: string): PyValue {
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
        // 上位サロゲートの直後に下位サロゲートが続くときだけ1文字にまとめる（Python と同じ）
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

  const parseValue = (): PyValue => {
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
      ["NaN", new PyFloat(NaN)],
      ["Infinity", new PyFloat(Infinity)],
      ["-Infinity", new PyFloat(-Infinity)],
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
      if (frac !== undefined || exp !== undefined) return new PyFloat(Number(all));
      const digits = intPart === "-0" ? "0" : intPart!;
      if (digits.replace("-", "").length > PY_INT_MAX_DIGITS) {
        throw new PyError("ValueError", `Exceeds the limit (${PY_INT_MAX_DIGITS} digits) for integer string conversion`);
      }
      return new PyInt(digits);
    }
    throw decodeError("Expecting value", text, pos);
  };

  const parseArray = (): PyValue[] => {
    pos++;
    const items: PyValue[] = [];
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

  const parseObject = (): Map<string, PyValue> => {
    pos++;
    const obj = new Map<string, PyValue>();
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
      // 同じキーが2回出たら、Python の dict と同じく最初の位置のまま後の値で上書きする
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

// ===== Python の str() / repr() =====

// str.isprintable() が偽になる文字（制御文字・書式文字・サロゲート・私用・未割り当て・区切り文字・空白）
const NOT_PRINTABLE = /[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}\p{Zs}]/u;

function hex(code: number, width: number): string {
  return code.toString(16).padStart(width, "0");
}

/** Python の repr(str) と同じく、引用符で囲んで見えない文字をエスケープする */
export function pyReprString(s: string): string {
  const quote = s.includes("'") && !s.includes('"') ? '"' : "'";
  let out = quote;
  for (const ch of s) {
    const code = ch.codePointAt(0)!;
    if (ch === quote || ch === "\\") out += `\\${ch}`;
    else if (ch === "\t") out += "\\t";
    else if (ch === "\n") out += "\\n";
    else if (ch === "\r") out += "\\r";
    else if (code < 0x20 || code === 0x7f) out += `\\x${hex(code, 2)}`;
    else if (code < 0x7f || ch === " " || !NOT_PRINTABLE.test(ch)) out += ch;
    else if (code <= 0xff) out += `\\x${hex(code, 2)}`;
    else if (code <= 0xffff) out += `\\u${hex(code, 4)}`;
    else out += `\\U${hex(code, 8)}`;
  }
  return out + quote;
}

/** Python の repr() と同じ書き方にする */
export function pyRepr(v: PyValue): string {
  if (typeof v === "string") return pyReprString(v);
  if (v === null) return "None";
  if (v === true) return "True";
  if (v === false) return "False";
  if (v instanceof PyInt) return v.digits;
  if (v instanceof PyFloat) return pyFloatRepr(v.value);
  if (Array.isArray(v)) return `[${v.map(pyRepr).join(", ")}]`;
  return `{${[...v].map(([k, x]) => `${pyReprString(k)}: ${pyRepr(x)}`).join(", ")}}`;
}

/** Python の str() と同じ書き方にする（文字列はそのまま、それ以外は repr と同じ） */
export function pyStr(v: PyValue): string {
  return typeof v === "string" ? v : pyRepr(v);
}

// ===== Python の json.dump(..., ensure_ascii=False, indent=2) =====

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

/** Python の json.dumps(ensure_ascii=False) と同じく、制御文字と " \ だけをエスケープする */
function jsonString(s: string): string {
  const named: Record<string, string> = { '"': '\\"', "\\": "\\\\", "\b": "\\b", "\f": "\\f", "\n": "\\n", "\r": "\\r", "\t": "\\t" };
  return `"${s.replace(/[\x00-\x1f"\\]/g, (ch) => named[ch] ?? `\\u${hex(ch.charCodeAt(0), 4)}`)}"`;
}

function jsonFloat(x: number): string {
  if (Number.isNaN(x)) return "NaN";
  if (x === Infinity) return "Infinity";
  if (x === -Infinity) return "-Infinity";
  return pyFloatRepr(x);
}

/**
 * Python の json.dumps(value, ensure_ascii=False, indent=2) と同じ文字列を作る。
 * JavaScript の数値には整数と小数の区別が無いので、floatKeys に挙げたキーの数値は
 * Python の float として（2 → 2.0）、それ以外の整数は int として書く。
 */
export function pyJsonDumps(value: JsonValue, floatKeys: ReadonlySet<string> = new Set()): string {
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
