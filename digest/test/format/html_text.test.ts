/**
 * format/html_text.ts のテスト（HTML の文字参照と1行の文字列への変換）
 * 期待値はどれも、これまで過去分やページに書き出してきた形（Python 3.12 で同じ入力を処理した結果）
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { escapeHtml, plainText, unescapeHtml } from "../../src/format/html_text.ts";

describe("escapeHtml / unescapeHtml / plainText（HTML の文字参照）", () => {
  it("正常系: escapeHtml に & < > \" ' を渡したとき、Python の html.escape と同じ文字参照になること", () => {
    assert.equal(escapeHtml(`<a href="x">&'</a>`), "&lt;a href=&quot;x&quot;&gt;&amp;&#x27;&lt;/a&gt;");
  });

  it("正常系: unescapeHtml に名前つき・数値の文字参照や、セミコロンの無い古い名前を渡したとき、元の文字に戻ること", () => {
    assert.equal(unescapeHtml("&amp;&lt;&#65;&#x42;&nbsp;&copy2 &notit;"), "&<AB ©2 ¬it;");
  });

  it("境界値: unescapeHtml に特殊な番号を渡したとき、0x80〜0x9f は Windows-1252 の文字に、0・範囲外・サロゲートは置換文字（�）になり、制御文字と非文字は捨てられること", () => {
    assert.equal(unescapeHtml("&#128;&#0;&#x110000;&#xD800;&#1;&#x7f;&#xfffe;&#11;"), "€���");
    assert.equal(unescapeHtml("a&#1;b&#x80;c&#xFFFE;d&#xD800;e"), "ab€cd�e");
  });

  it("正常系: plainText にタグと文字参照を含む HTML を渡したとき、タグが空白になり、文字参照が戻り、1行にまとめられること", () => {
    assert.equal(plainText("<p>型を  使って</p>\n<b>&lt;T&gt;</b>&hellip;"), "型を 使って <T> …");
    assert.equal(plainText("<p>Hello<br/>world</p>\n\n&amp;&nbsp;more &lt;b&gt;"), "Hello world & more <b>");
  });
});
