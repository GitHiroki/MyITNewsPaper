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
  it("正常系: 整数の値にも .0 を付ける", () => {
    assert.equal(pyFloatRepr(2), "2.0");
    assert.equal(pyFloatRepr(3.5), "3.5");
    assert.equal(pyFloatRepr(-4), "-4.0");
  });

  it("境界値: 1e16 以上と 1e-4 未満は指数で書き、指数は2桁以上にする", () => {
    assert.equal(pyFloatRepr(1e16), "1e+16");
    assert.equal(pyFloatRepr(1e15), "1000000000000000.0");
    assert.equal(pyFloatRepr(0.0001), "0.0001");
    assert.equal(pyFloatRepr(0.00001), "1e-05");
    assert.equal(pyFloatRepr(1.5e-7), "1.5e-07");
    assert.equal(pyFloatRepr(1.7976931348623157e308), "1.7976931348623157e+308");
  });

  it("境界値: 0、-0、無限大、NaN を Python と同じ名前で書く", () => {
    assert.equal(pyFloatRepr(0), "0.0");
    assert.equal(pyFloatRepr(-0), "-0.0");
    assert.equal(pyFloatRepr(Infinity), "inf");
    assert.equal(pyFloatRepr(-Infinity), "-inf");
    assert.equal(pyFloatRepr(NaN), "nan");
  });

  it("正常系: 値を一意に表せる最短の桁で書く", () => {
    assert.equal(pyFloatRepr(0.1 + 0.2), "0.30000000000000004");
    assert.equal(pyFloatRepr(1 / 3), "0.3333333333333333");
  });
});

describe("squeezeSpaces / pyStrip（Python と同じ空白の扱い）", () => {
  it("正常系: 全角空白や改行の並びを1つの空白にまとめ、前後を除く", () => {
    assert.equal(squeezeSpaces(" a　　b\n\tc  "), "a b c");
  });

  it("境界値: Python が空白とみなす \\x1c〜\\x1f と \\x85 は区切りにし、BOM（\\ufeff）は区切りにしない", () => {
    assert.equal(squeezeSpaces("a\x1cb\x85c﻿d"), "a b c﻿d");
    assert.equal(pyStrip("\x1f﻿ x  "), "﻿ x");
  });
});

describe("headChars（先頭 n 文字）", () => {
  it("境界値: 絵文字を1文字として数え、途中で切らない", () => {
    assert.equal(headChars("ab😀cd", 3), "ab😀");
  });
});

describe("escapeHtml / unescapeHtml / plainText（文字参照）", () => {
  it("正常系: escapeHtml は & < > \" ' を html.escape と同じ文字参照にする", () => {
    assert.equal(escapeHtml(`<a href="x">&'</a>`), "&lt;a href=&quot;x&quot;&gt;&amp;&#x27;&lt;/a&gt;");
  });

  it("正常系: unescapeHtml は名前つき・数値の文字参照を戻し、セミコロンの無い古い名前も読む", () => {
    assert.equal(unescapeHtml("&amp;&lt;&#65;&#x42;&nbsp;&copy2 &notit;"), "&<AB ©2 ¬it;");
  });

  it("境界値: unescapeHtml は 0x80〜0x9f を Windows-1252 として読み、制御文字や非文字の番号は捨てる", () => {
    assert.equal(unescapeHtml("&#128;&#0;&#x110000;&#xD800;&#1;&#x7f;&#xfffe;&#11;"), "€���");
  });

  it("正常系: plainText はタグを空白にしてから文字参照を戻し、1行にまとめる", () => {
    assert.equal(plainText("<p>型を  使って</p>\n<b>&lt;T&gt;</b>&hellip;"), "型を 使って <T> …");
  });
});

describe("pyJsonLoads / pyStr（Python の json.loads と str()）", () => {
  it("正常系: 整数と小数を区別して、Python の str() と同じ書き方にする", () => {
    const v = pyJsonLoads('[1, 1.0, 2.5e3, -0, 12345678901234567890123, 1e400, null, true, false]');
    assert.deepEqual((v as never[]).map(pyStr), ["1", "1.0", "2500.0", "0", "12345678901234567890123", "inf", "None", "True", "False"]);
  });

  it("正常系: NaN と Infinity を受け付ける", () => {
    assert.equal(pyRepr(pyJsonLoads("[NaN, -Infinity]")), "[nan, -inf]");
  });

  it("正常系: 辞書はキーの順を保ち、同じキーは最初の位置のまま後の値で上書きする", () => {
    assert.equal(pyRepr(pyJsonLoads('{"b": 1, "1": 2, "b": 3}')), "{'b': 3, '1': 2}");
  });

  it("正常系: 文字列の repr は Python と同じ引用符とエスケープにする", () => {
    assert.equal(pyRepr(pyJsonLoads(String.raw`["it's", "a\"b'c", "\u0007\n​ 😀"]`)), `["it's", 'a"b\\'c', '\\x07\\n\\u200b\\xa0😀']`);
  });

  it("異常系: 壊れた JSON は JSONDecodeError を投げ、位置を Python と同じ書き方で示す", () => {
    assert.throws(() => pyJsonLoads(""), { name: "JSONDecodeError", message: "Expecting value: line 1 column 1 (char 0)" });
    assert.throws(() => pyJsonLoads("[1]\nx"), { name: "JSONDecodeError", message: "Extra data: line 2 column 1 (char 4)" });
    assert.throws(() => pyJsonLoads('["a\tb"]'), { name: "JSONDecodeError" });
    assert.throws(() => pyJsonLoads("[1,]"), { name: "JSONDecodeError" });
  });
});

describe("pyJsonDumps（Python の json.dumps(ensure_ascii=False, indent=2)）", () => {
  it("正常系: 2 字下げで書き、空の配列と辞書は1行にする", () => {
    assert.equal(pyJsonDumps({ a: [1, "x"], b: {}, c: [], d: null }), '{\n  "a": [\n    1,\n    "x"\n  ],\n  "b": {},\n  "c": [],\n  "d": null\n}');
  });

  it("正常系: floatKeys に挙げたキーの数値は小数として書き、ほかの整数は整数のまま書く", () => {
    assert.equal(pyJsonDumps({ jev_score: 2, n: 2, list: [3], x: 2.5 }, new Set(["jev_score", "list"])), '{\n  "jev_score": 2.0,\n  "n": 2,\n  "list": [\n    3.0\n  ],\n  "x": 2.5\n}');
  });

  it("正常系: 日本語や絵文字はそのまま書き、制御文字と \" \\ だけをエスケープする", () => {
    assert.equal(pyJsonDumps("日本😀\"\\\n\u0001\u007f"), '"日本😀\\"\\\\\\n\\u0001\u007f"');
  });
});
