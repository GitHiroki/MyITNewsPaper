/**
 * number_parse.ts
 * 文字列（環境変数や Jev の応答）を数値に読む道具。
 *
 * 受け付ける書き方は Python の float() と int() と同じ（前後の空白、区切りの _、inf や nan）。
 * 読めないときは ValueError という名前のエラーを投げ、その名前とメッセージが失敗理由に載る。
 */

import { NamedError } from "./named_error.ts";

/** 前後から除く空白（text.ts の空白と違い、ASCII の \x1c〜\x1f は除かない） */
const NUM_SPACE_CHARS = "\\t\\n\\v\\f\\r \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
const NUM_EDGE_SPACES = new RegExp(`^[${NUM_SPACE_CHARS}]+|[${NUM_SPACE_CHARS}]+$`, "g");
const DIGITS = "\\d(?:_?\\d)*";
const FLOAT_RE = new RegExp(`^[+-]?(?:${DIGITS}(?:\\.(?:${DIGITS})?)?|\\.${DIGITS})(?:[eE][+-]?${DIGITS})?$`);
const SPECIAL_FLOAT_RE = /^([+-]?)(inf|infinity|nan)$/i;
const INT_RE = new RegExp(`^[+-]?${DIGITS}$`);

/** 小数として読む。読めなければ ValueError という名前のエラーを投げる */
export function parseFloatText(text: string): number {
  const s = text.replace(NUM_EDGE_SPACES, "");
  if (FLOAT_RE.test(s)) return Number(s.replaceAll("_", ""));
  const special = s.match(SPECIAL_FLOAT_RE);
  if (special) {
    if (special[2]!.toLowerCase() === "nan") return NaN;
    return special[1] === "-" ? -Infinity : Infinity;
  }
  throw new NamedError("ValueError", `could not convert string to float: '${text}'`);
}

/** 10 進の整数として読む。読めなければ ValueError という名前のエラーを投げる */
export function parseIntText(text: string): number {
  const s = text.replace(NUM_EDGE_SPACES, "");
  if (!INT_RE.test(s)) throw new NamedError("ValueError", `invalid literal for int() with base 10: '${text}'`);
  return parseInt(s.replaceAll("_", ""), 10);
}
