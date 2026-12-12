/**
 * format/text.ts のテスト（空白の扱いと先頭 n 文字）
 * 期待値はどれも、これまで過去分やページに書き出してきた形（Python 3.12 で同じ入力を処理した結果）
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { headChars, splitWords, squeezeSpaces, trimSpaces } from "../../src/format/text.ts";

describe("splitWords / squeezeSpaces / trimSpaces（空白の扱い）", () => {
  it("正常系: splitWords に \\x1c や全角空白を含む文字列を渡したとき、Python の str.split() と同じく区切りとして扱われ、ゼロ幅スペース（\\u200b）は区切りにならないこと", () => {
    assert.deepEqual(splitWords("a\x1cb\u3000c\u200bd"), ["a", "b", "c\u200bd"]);
    assert.deepEqual(splitWords(" \t\n "), []);
  });

  it("正常系: 全角空白・改行・タブが並ぶとき、1つの空白にまとめられ、前後の空白が除かれること", () => {
    assert.equal(squeezeSpaces(" a　　b\n\tc  "), "a b c");
  });

  it("境界値: \\x1c〜\\x1f と \\x85 を含むとき、Python と同じく空白として扱われ、BOM（\\ufeff）は空白として扱われないこと", () => {
    assert.equal(squeezeSpaces("a\x1cb\x85c﻿d"), "a b c﻿d");
    assert.equal(trimSpaces("\x1f﻿ x  "), "﻿ x");
  });
});

describe("headChars（先頭 n 文字）", () => {
  it("境界値: n 文字目が絵文字のとき、絵文字が1文字として数えられ、途中で切れないこと", () => {
    assert.equal(headChars("ab😀cd", 3), "ab😀");
  });
});
