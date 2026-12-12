/**
 * pyformat.ts のテスト（Python と同じ書式の小数・空白・文字参照・JSON）
 * 期待値はどれも Python 3.12 で同じ入力を処理した結果
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  escapeHtml,
  headChars,
  plainText,
  pyFloatRepr,
  pyJsonDumps,
  pyJsonLoads,
  pyRepr,
  pyStr,
  pyStrip,
  squeezeSpaces,
  unescapeHtml,
} from "../src/pyformat.ts";

describe("pyFloatRepr（Python の repr(float) と同じ書き方）", () => {
  it("正常系: 値が整数のとき 2.0 や -4.0 のように .0 が付き、小数はそのまま書かれること", () => {
    assert.equal(pyFloatRepr(2), "2.0");
    assert.equal(pyFloatRepr(3.5), "3.5");
    assert.equal(pyFloatRepr(-4), "-4.0");
  });

  it("境界値: 値が 1e16 以上または 1e-4 未満のとき、指数で書かれ、指数が2桁以上になること", () => {
    assert.equal(pyFloatRepr(1e16), "1e+16");
    assert.equal(pyFloatRepr(1e15), "1000000000000000.0");
    assert.equal(pyFloatRepr(0.0001), "0.0001");
    assert.equal(pyFloatRepr(0.00001), "1e-05");
    assert.equal(pyFloatRepr(1.5e-7), "1.5e-07");
    assert.equal(pyFloatRepr(1.7976931348623157e308), "1.7976931348623157e+308");
  });

  it("境界値: 値が 0、-0、無限大、NaN のとき、Python と同じく 0.0・-0.0・inf・-inf・nan と書かれること", () => {
    assert.equal(pyFloatRepr(0), "0.0");
    assert.equal(pyFloatRepr(-0), "-0.0");
    assert.equal(pyFloatRepr(Infinity), "inf");
    assert.equal(pyFloatRepr(-Infinity), "-inf");
    assert.equal(pyFloatRepr(NaN), "nan");
  });

  it("正常系: 0.1 + 0.2 や 1 / 3 のとき、値を一意に表せる最短の桁で書かれること", () => {
    assert.equal(pyFloatRepr(0.1 + 0.2), "0.30000000000000004");
    assert.equal(pyFloatRepr(1 / 3), "0.3333333333333333");
  });
});

describe("squeezeSpaces / pyStrip（Python と同じ空白の扱い）", () => {
  it("正常系: 全角空白・改行・タブが並ぶとき、1つの空白にまとめられ、前後の空白が除かれること", () => {
    assert.equal(squeezeSpaces(" a　　b\n\tc  "), "a b c");
  });

  it("境界値: \\x1c〜\\x1f と \\x85 を含むとき、Python と同じく空白として扱われ、BOM（\\ufeff）は空白として扱われないこと", () => {
    assert.equal(squeezeSpaces("a\x1cb\x85c﻿d"), "a b c﻿d");
    assert.equal(pyStrip("\x1f﻿ x  "), "﻿ x");
  });
});

describe("headChars（先頭 n 文字）", () => {
  it("境界値: n 文字目が絵文字のとき、絵文字が1文字として数えられ、途中で切れないこと", () => {
    assert.equal(headChars("ab😀cd", 3), "ab😀");
  });
});

describe("escapeHtml / unescapeHtml / plainText（文字参照）", () => {
  it("正常系: escapeHtml に & < > \" ' を渡したとき、Python の html.escape と同じ文字参照になること", () => {
    assert.equal(escapeHtml(`<a href="x">&'</a>`), "&lt;a href=&quot;x&quot;&gt;&amp;&#x27;&lt;/a&gt;");
  });

  it("正常系: unescapeHtml に名前つき・数値の文字参照や、セミコロンの無い古い名前を渡したとき、元の文字に戻ること", () => {
    assert.equal(unescapeHtml("&amp;&lt;&#65;&#x42;&nbsp;&copy2 &notit;"), "&<AB ©2 ¬it;");
  });

  it("境界値: unescapeHtml に特殊な番号を渡したとき、0x80〜0x9f は Windows-1252 の文字に、0・範囲外・サロゲートは置換文字（�）になり、制御文字と非文字は捨てられること", () => {
    assert.equal(unescapeHtml("&#128;&#0;&#x110000;&#xD800;&#1;&#x7f;&#xfffe;&#11;"), "€���");
  });

  it("正常系: plainText にタグと文字参照を含む HTML を渡したとき、タグが空白になり、文字参照が戻り、1行にまとめられること", () => {
    assert.equal(plainText("<p>型を  使って</p>\n<b>&lt;T&gt;</b>&hellip;"), "型を 使って <T> …");
  });
});

describe("pyJsonLoads / pyStr（Python の json.loads と str()）", () => {
  it("正常系: 整数・小数・大きな整数・1e400・null・真偽値のとき、整数と小数が区別され、Python の str() と同じ書き方（1.0、inf、None、True など）になること", () => {
    const v = pyJsonLoads('[1, 1.0, 2.5e3, -0, 12345678901234567890123, 1e400, null, true, false]');
    assert.deepEqual((v as never[]).map(pyStr), ["1", "1.0", "2500.0", "0", "12345678901234567890123", "inf", "None", "True", "False"]);
  });

  it("正常系: NaN と -Infinity を含むとき、エラーにならず nan と -inf として読まれること", () => {
    assert.equal(pyRepr(pyJsonLoads("[NaN, -Infinity]")), "[nan, -inf]");
  });

  it("正常系: 辞書に同じキーが2回出てくるとき、キーの順は最初の位置のまま、値が後のもので上書きされること", () => {
    assert.equal(pyRepr(pyJsonLoads('{"b": 1, "1": 2, "b": 3}')), "{'b': 3, '1': 2}");
  });

  it("正常系: 引用符・制御文字・特殊な空白・絵文字を含む文字列のとき、repr が Python と同じ引用符とエスケープになること", () => {
    assert.equal(pyRepr(pyJsonLoads(String.raw`["it's", "a\"b'c", "\u0007\n​ 😀"]`)), `["it's", 'a"b\\'c', '\\x07\\n\\u200b\\xa0😀']`);
  });

  it("異常系: 空・後ろに余分なデータ・文字列の中のタブ・末尾のカンマのとき、JSONDecodeError が投げられ、位置が Python と同じ書き方で示されること", () => {
    assert.throws(() => pyJsonLoads(""), { name: "JSONDecodeError", message: "Expecting value: line 1 column 1 (char 0)" });
    assert.throws(() => pyJsonLoads("[1]\nx"), { name: "JSONDecodeError", message: "Extra data: line 2 column 1 (char 4)" });
    assert.throws(() => pyJsonLoads('["a\tb"]'), { name: "JSONDecodeError" });
    assert.throws(() => pyJsonLoads("[1,]"), { name: "JSONDecodeError" });
  });
});

describe("pyJsonDumps（Python の json.dumps(ensure_ascii=False, indent=2)）", () => {
  it("正常系: 入れ子の値のとき、2 字下げで書かれ、空の配列と辞書は1行で書かれること", () => {
    assert.equal(pyJsonDumps({ a: [1, "x"], b: {}, c: [], d: null }), '{\n  "a": [\n    1,\n    "x"\n  ],\n  "b": {},\n  "c": [],\n  "d": null\n}');
  });

  it("正常系: floatKeys に挙げたキーのとき数値が 2.0 のように小数で書かれ、ほかのキーの整数は整数のまま書かれること", () => {
    assert.equal(pyJsonDumps({ jev_score: 2, n: 2, list: [3], x: 2.5 }, new Set(["jev_score", "list"])), '{\n  "jev_score": 2.0,\n  "n": 2,\n  "list": [\n    3.0\n  ],\n  "x": 2.5\n}');
  });

  it("正常系: 日本語・絵文字・改行などの制御文字・\" \\ を含む文字列のとき、日本語と絵文字はそのまま書かれ、改行など 0x20 未満の制御文字と \" \\ だけがエスケープされること", () => {
    assert.equal(pyJsonDumps("日本😀\"\\\n\u0001\u007f"), '"日本😀\\"\\\\\\n\\u0001\u007f"');
  });
});
