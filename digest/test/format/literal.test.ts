/**
 * format/literal.ts のテスト（値のリテラル表記）
 * 期待値はどれも、これまで過去分やページに書き出してきた形（Python 3.12 で同じ入力を処理した結果）
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseJson } from "../../src/format/json.ts";
import { formatLiteral, toText } from "../../src/format/literal.ts";

describe("formatLiteral（値のリテラル表記）", () => {
  it("正常系: 文字列の配列のとき、各要素が ' で囲まれ、[ ] の中にカンマと空白で区切って並ぶこと", () => {
    assert.equal(formatLiteral(["a", "b"]), "['a', 'b']");
    assert.equal(formatLiteral([]), "[]");
  });

  it("正常系: null・真偽値・整数・小数のとき、None・True・False・1・2.0 と書かれること", () => {
    assert.equal(formatLiteral(parseJson("[null, true, false, 1, 2.0]")), "[None, True, False, 1, 2.0]");
  });

  it("正常系: 引用符・制御文字・特殊な空白・絵文字を含む文字列のとき、' を含み \" を含まない文字列は \" で囲まれ、見えない文字は \\x07・\\n・\\u200b・\\xa0 とエスケープされ、絵文字はそのまま書かれること", () => {
    assert.equal(formatLiteral(parseJson(String.raw`["it's", "a\"b'c", "\u0007\n​ 😀"]`)), `["it's", 'a"b\\'c', '\\x07\\n\\u200b\\xa0😀']`);
  });
});

describe("toText（値を文字列にする）", () => {
  it("正常系: 文字列のとき引用符を付けずそのまま返され、文字列以外のときは formatLiteral と同じ表記になること", () => {
    assert.equal(toText("it's"), "it's");
    assert.equal(toText(parseJson("null")), "None");
    assert.equal(toText(parseJson("1.0")), "1.0");
  });
});
