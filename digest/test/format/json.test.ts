/**
 * format/json.ts のテスト（整数と小数を区別する JSON の読み書き）
 * 期待値はどれも、これまで過去分やページに書き出してきた形（Python 3.12 で同じ入力を処理した結果）
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseJson, stringifyJson } from "../../src/format/json.ts";
import { formatLiteral, toText } from "../../src/format/literal.ts";

describe("parseJson（整数と小数を区別する JSON の読み取り）", () => {
  it("正常系: 整数・小数・大きな整数・1e400・null・真偽値のとき、整数と小数が区別され、toText で 1・1.0・inf・None・True などと書かれること", () => {
    const v = parseJson('[1, 1.0, 2.5e3, -0, 12345678901234567890123, 1e400, null, true, false]');
    assert.deepEqual((v as never[]).map(toText), ["1", "1.0", "2500.0", "0", "12345678901234567890123", "inf", "None", "True", "False"]);
  });

  it("正常系: NaN と -Infinity を含むとき、エラーにならず nan と -inf として読まれること", () => {
    assert.equal(formatLiteral(parseJson("[NaN, -Infinity]")), "[nan, -inf]");
  });

  it("正常系: 辞書に同じキーが2回出てくるとき、キーの順は最初の位置のまま、値が後のもので上書きされること", () => {
    assert.equal(formatLiteral(parseJson('{"b": 1, "1": 2, "b": 3}')), "{'b': 3, '1': 2}");
  });

  it("異常系: 空・後ろに余分なデータ・文字列の中のタブ・末尾のカンマのとき、JSONDecodeError が投げられ、位置が Python と同じ書き方で示されること", () => {
    assert.throws(() => parseJson(""), { name: "JSONDecodeError", message: "Expecting value: line 1 column 1 (char 0)" });
    assert.throws(() => parseJson("[1]\nx"), { name: "JSONDecodeError", message: "Extra data: line 2 column 1 (char 4)" });
    assert.throws(() => parseJson('["a\tb"]'), { name: "JSONDecodeError" });
    assert.throws(() => parseJson("[1,]"), { name: "JSONDecodeError" });
  });
});

describe("stringifyJson（過去分と同じ形の JSON の書き出し）", () => {
  it("正常系: 入れ子の値のとき、2 字下げで書かれ、空の配列と辞書は1行で書かれること", () => {
    assert.equal(stringifyJson({ a: [1, "x"], b: {}, c: [], d: null }), '{\n  "a": [\n    1,\n    "x"\n  ],\n  "b": {},\n  "c": [],\n  "d": null\n}');
  });

  it("正常系: floatKeys に挙げたキーのとき数値が 2.0 のように小数で書かれ、ほかのキーの整数は整数のまま書かれること", () => {
    assert.equal(stringifyJson({ jev_score: 2, n: 2, list: [3], x: 2.5 }, new Set(["jev_score", "list"])), '{\n  "jev_score": 2.0,\n  "n": 2,\n  "list": [\n    3.0\n  ],\n  "x": 2.5\n}');
  });

  it("正常系: 日本語・絵文字・改行などの制御文字・\" \\ を含む文字列のとき、日本語と絵文字はそのまま書かれ、改行など 0x20 未満の制御文字と \" \\ だけがエスケープされること", () => {
    assert.equal(stringifyJson("日本😀\"\\\n\u0001\u007f"), '"日本😀\\"\\\\\\n\\u0001\u007f"');
  });
});
