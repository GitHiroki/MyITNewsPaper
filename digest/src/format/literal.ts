/**
 * literal.ts
 * 値をリテラルの表記（'abc'、None、True、1.0、[1, 2]、{'a': 1}）で書く道具。
 *
 * 要約の失敗理由やエラーのメッセージには、値をこの表記（Python の repr() / str() と同じ形）で載せてきた。
 * Step Summary や過去分の理由の文字列を同じ形に保つため、この書き方に合わせている。
 */

import { JsonFloat, JsonInt, type ParsedJson } from "./json.ts";
import { formatFloat } from "./number_format.ts";

// 見えないものとしてエスケープする文字（制御文字・書式文字・サロゲート・私用・未割り当て・区切り文字・空白）
const NOT_PRINTABLE = /[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}\p{Zs}]/u;

function hex(code: number, width: number): string {
  return code.toString(16).padStart(width, "0");
}

/** 文字列を引用符で囲み、見えない文字をエスケープする（' を含み " を含まないときは " で囲む） */
export function formatStringLiteral(s: string): string {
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

/** 値をリテラルの表記で書く（文字列は引用符で囲む） */
export function formatLiteral(v: ParsedJson): string {
  if (typeof v === "string") return formatStringLiteral(v);
  if (v === null) return "None";
  if (v === true) return "True";
  if (v === false) return "False";
  if (v instanceof JsonInt) return v.digits;
  if (v instanceof JsonFloat) return formatFloat(v.value);
  if (Array.isArray(v)) return `[${v.map(formatLiteral).join(", ")}]`;
  return `{${[...v].map(([k, x]) => `${formatStringLiteral(k)}: ${formatLiteral(x)}`).join(", ")}}`;
}

/** 値を文字列にする（文字列はそのまま、それ以外は formatLiteral と同じ表記） */
export function toText(v: ParsedJson): string {
  return typeof v === "string" ? v : formatLiteral(v);
}
