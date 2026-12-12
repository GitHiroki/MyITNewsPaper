/**
 * text.ts
 * 文字列の空白の扱いと、先頭 n 文字の切り出し。
 *
 * 空白として扱う文字は Python の str.split() / str.strip() と同じ（str.isspace() が真になる文字）。
 * 過去分の JSON やページに書き出してきた文字列と同じ結果を保つため、この範囲に合わせている。
 */

// 空白として扱う文字。ASCII の \x1c〜\x1f と \x85 を含み、ゼロ幅スペース（​）と BOM（﻿）は含まない
const SPACE_CHARS = "\\t\\n\\v\\f\\r\\x1c-\\x1f \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
const SPACE_RUN = new RegExp(`[${SPACE_CHARS}]+`);
const EDGE_SPACES = new RegExp(`^[${SPACE_CHARS}]+|[${SPACE_CHARS}]+$`, "g");

/** 空白で区切って、空の要素を捨てる */
export function splitWords(text: string): string[] {
  return text.split(SPACE_RUN).filter(Boolean);
}

/** 空白の並びを1つの空白にまとめ、前後の空白を除く */
export function squeezeSpaces(text: string): string {
  return splitWords(text).join(" ");
}

/** 前後の空白を除く */
export function trimSpaces(text: string): string {
  return text.replace(EDGE_SPACES, "");
}

/** コードポイント単位で先頭 n 文字を取る（絵文字などを途中で切らない） */
export function headChars(s: string, n: number): string {
  const chars = Array.from(s);
  return chars.length <= n ? s : chars.slice(0, n).join("");
}
