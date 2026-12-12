/**
 * html_text.ts
 * HTML の文字参照の書き出しと読み戻し、HTML から1行の文字列への変換。
 *
 * 文字参照の規則は HTML の仕様（Python の html.escape / html.unescape と同じ）に合わせ、
 * ページの HTML や過去分に書き出してきた文字列と同じ結果を保つ。
 */

import { decodeHTML } from "entities";
import { squeezeSpaces } from "./text.ts";

/** & < > " ' を文字参照にする（' は &#x27;） */
export function escapeHtml(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#x27;");
}

// 数値文字参照で Windows-1252 の文字として読み替える番号（HTML の仕様と同じ）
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

/** 名前つき・数値の文字参照を文字に戻す（セミコロンの無い古い名前も読む） */
export function unescapeHtml(s: string): string {
  if (!s.includes("&")) return s;
  return s.replace(CHARREF, (_, ref: string) => {
    if (ref[0] !== "#") return decodeHTML(`&${ref}`);
    const body = ref.endsWith(";") ? ref.slice(0, -1) : ref;
    const num = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
    if (num in CHARREF_REPLACEMENTS) return String.fromCodePoint(CHARREF_REPLACEMENTS[num]!);
    if ((num >= 0xd800 && num <= 0xdfff) || num > 0x10ffff) return "�";
    if (isDroppedCodePoint(num)) return "";
    return String.fromCodePoint(num);
  });
}

/** RSS の summary に混ざる HTML タグ・実体参照を落として1行にする */
export function plainText(text: string): string {
  return squeezeSpaces(unescapeHtml(text.replace(/<[^>]+>/g, " ")));
}
