/**
 * format/number_parse.ts のテスト（文字列から数値への読み取り）
 * 期待値はどれも、これまで過去分やページに書き出してきた形（Python 3.12 で同じ入力を処理した結果）
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseFloatText, parseIntText } from "../../src/format/number_parse.ts";

describe("parseFloatText / parseIntText（文字列から数値への読み取り）", () => {
  it("正常系: 前後の空白、区切りの _、指数表記、inf や nan が書かれているとき、Python の float() と int() と同じ数として読めること", () => {
    assert.equal(parseFloatText(" 1_000.5e1\n"), 10005);
    assert.equal(parseFloatText("\u3000.5"), 0.5);
    assert.equal(parseFloatText("-Infinity"), -Infinity);
    assert.ok(Number.isNaN(parseFloatText("NaN")));
    assert.equal(parseIntText(" +4_2\t"), 42);
  });

  it("異常系: 空文字、16進数、前後の \\x1c、整数でない小数のとき、ValueError という名前の例外が投げられること", () => {
    assert.throws(() => parseFloatText(""), { name: "ValueError", message: "could not convert string to float: ''" });
    assert.throws(() => parseFloatText("0x1"), { name: "ValueError" });
    assert.throws(() => parseFloatText("\x1c1"), { name: "ValueError" });
    assert.throws(() => parseIntText("1.0"), { name: "ValueError", message: "invalid literal for int() with base 10: '1.0'" });
  });
});
