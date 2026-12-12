/**
 * format/number_format.ts のテスト（数値の書き方）
 * 期待値はどれも、これまで過去分やページに書き出してきた形（Python 3.12 で同じ入力を処理した結果）
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { formatFixed, formatFloat, formatThousands } from "../../src/format/number_format.ts";

describe("formatFloat（小数の最短表記）", () => {
  it("正常系: 値が整数のとき 2.0 や -4.0 のように .0 が付き、小数はそのまま書かれること", () => {
    assert.equal(formatFloat(2), "2.0");
    assert.equal(formatFloat(3.5), "3.5");
    assert.equal(formatFloat(-4), "-4.0");
  });

  it("境界値: 値が 1e16 以上または 1e-4 未満のとき、指数で書かれ、指数が2桁以上になること", () => {
    assert.equal(formatFloat(1e16), "1e+16");
    assert.equal(formatFloat(1e15), "1000000000000000.0");
    assert.equal(formatFloat(0.0001), "0.0001");
    assert.equal(formatFloat(0.00001), "1e-05");
    assert.equal(formatFloat(1.5e-7), "1.5e-07");
    assert.equal(formatFloat(1.7976931348623157e308), "1.7976931348623157e+308");
  });

  it("境界値: 値が 0、-0、無限大、NaN のとき、Python と同じく 0.0・-0.0・inf・-inf・nan と書かれること", () => {
    assert.equal(formatFloat(0), "0.0");
    assert.equal(formatFloat(-0), "-0.0");
    assert.equal(formatFloat(Infinity), "inf");
    assert.equal(formatFloat(-Infinity), "-inf");
    assert.equal(formatFloat(NaN), "nan");
  });

  it("正常系: 0.1 + 0.2 や 1 / 3 のとき、値を一意に表せる最短の桁で書かれること", () => {
    assert.equal(formatFloat(0.1 + 0.2), "0.30000000000000004");
    assert.equal(formatFloat(1 / 3), "0.3333333333333333");
  });
});

describe("formatFixed / formatThousands（桁を決めた小数と3桁ごとのカンマ）", () => {
  it("正常系: 丸める桁のちょうど真ん中の値のとき、Python と同じく偶数のほうへ丸められ（2.125 は 2.12）、二進で真ん中より小さい 2.675 は切り下げられること", () => {
    assert.equal(formatFixed(2.125, 2), "2.12");
    assert.equal(formatFixed(3.375, 2), "3.38");
    assert.equal(formatFixed(2.5, 0), "2");
    assert.equal(formatFixed(240, 0), "240");
    // 2.675 は二進では 2.67499… なので切り下がる
    assert.equal(formatFixed(2.675, 2), "2.67");
  });

  it("境界値: 負のゼロ、ごく小さな負の数、大きな数、無限大、NaN のとき、Python と同じく『-0.00』『inf』『nan』などの形になること", () => {
    assert.equal(formatFixed(-0, 2), "-0.00");
    assert.equal(formatFixed(-0.001, 2), "-0.00");
    assert.equal(formatFixed(1e21, 2), "1000000000000000000000.00");
    assert.equal(formatFixed(Infinity, 2), "inf");
    assert.equal(formatFixed(NaN, 2), "nan");
  });

  it("正常系: 整数を渡したとき、3桁ごとにカンマが入り、3桁以下の数や負の数も正しく表示されること", () => {
    assert.equal(formatThousands(0), "0");
    assert.equal(formatThousands(999), "999");
    assert.equal(formatThousands(1234567), "1,234,567");
    assert.equal(formatThousands(-1000), "-1,000");
  });
});
