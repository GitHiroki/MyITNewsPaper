/**
 * summarize.ts のテスト（応答の解析、フォールバック、再試行、致命的エラー、結果レポート）
 * ネットワークには出ず、決めた応答を返す偽のクライアントと、待たない sleep を使う
 */

import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import Anthropic from "@anthropic-ai/sdk";
import type { ScoredArticle } from "../src/score.ts";
import {
  DigestReport,
  ENGLISH_SYSTEM_PROMPT,
  FatalSummaryError,
  GITHUB_TRENDING_SYSTEM_PROMPT,
  MODEL,
  SYSTEM_PROMPT,
  errorTypeName,
  fallbackItems,
  parseResponse,
  summarizeAll,
  summarizeSource,
} from "../src/summarize.ts";
import { apiError, connectionError, fakeClient, fakeClientBySource, fakeSleep } from "./support/fake_claude.ts";

function article(source: string, title: string, url: string, summary = "", extra: Partial<ScoredArticle> = {}): ScoredArticle {
  return { source, title, url, summary, published: "", ...extra };
}

function reply(items: [title: string, url: string, summary: string][]): string {
  return JSON.stringify(items.map(([title_ja, url, summary]) => ({ title_ja, url, summary })));
}

// 警告などの出力でテストの表示が埋まらないようにする
mock.method(console, "log", () => {});

describe("parseResponse（Claude の応答の解析）", () => {
  it("正常系: JSON 配列を title_ja / url / summary の3キーだけの記事にする", () => {
    const items = parseResponse('[{"title_ja": "見出し", "url": "https://a.example/1", "summary": "要約です。", "extra": 1}]');
    assert.deepEqual(items, [{ title_ja: "見出し", url: "https://a.example/1", summary: "要約です。" }]);
  });

  it("正常系: 前後のコードブロックの行（```json と ```）を取り除いてから読む", () => {
    const raw = '```json\n[{"title_ja": "a", "url": "u", "summary": "s"}]\n```';
    assert.deepEqual(parseResponse(raw), [{ title_ja: "a", url: "u", summary: "s" }]);
  });

  it("正常系: 文字列でない値は Python の str() と同じ書き方の文字列にする", () => {
    const items = parseResponse('[{"title_ja": 123, "url": 1.0, "summary": null}, {"title_ja": true, "url": [1, 2.5], "summary": {"k": "v"}}]');
    assert.deepEqual(items, [
      { title_ja: "123", url: "1.0", summary: "None" },
      { title_ja: "True", url: "[1, 2.5]", summary: "{'k': 'v'}" },
    ]);
  });

  it("異常系: 必須キーが欠けていれば KeyError を投げ、欠けたキーを挙げる", () => {
    assert.throws(() => parseResponse('[{"title_ja": "a", "url": "u"}]'), { name: "KeyError", message: "'必須キー欠落: summary'" });
  });

  it("異常系: JSON として読めなければ JSONDecodeError を投げる", () => {
    assert.throws(() => parseResponse("申し訳ありません。"), { name: "JSONDecodeError" });
  });

  it("異常系: 配列でないときや要素がオブジェクトでないときは ValueError を投げる", () => {
    assert.throws(() => parseResponse('{"title_ja": "a"}'), { name: "ValueError" });
    assert.throws(() => parseResponse('["a"]'), { name: "ValueError" });
  });

  it("境界値: 空の配列は ValueError を投げる", () => {
    assert.throws(() => parseResponse("[]"), { name: "ValueError", message: "JSON配列ではないか、要素が空です" });
  });
});

describe("fallbackItems（要約なしのフォールバック）", () => {
  const articles = [article("GitHub Trending", "octo/repo", "https://github.com/octo/repo", "A repo")];

  it("正常系: 既定ではタイトルと URL だけにし、summary は空にする", () => {
    assert.deepEqual(fallbackItems(articles), [{ title_ja: "octo/repo", url: "https://github.com/octo/repo", summary: "" }]);
  });

  it("正常系: keepSummary を指定すると元の summary を残す", () => {
    assert.deepEqual(fallbackItems(articles, true)[0]!.summary, "A repo");
  });
});

describe("summarizeSource（日本語・英語ソースのプロンプト）", () => {
  it("正常系: 日本語ソースは HTML を除いた概要をコードポイントで 200 文字までにして送る", async () => {
    // 199 文字目と 200 文字目が絵文字（UTF-16 では2単位）でも、文字の途中で切らない
    const summary = `<p>${"あ".repeat(198)}😀&amp;い</p>`;
    const { client, calls } = fakeClient([reply([["見出し", "https://zenn.dev/1", "要約です。"]])]);
    const result = await summarizeSource("Zenn トレンド", [article("Zenn トレンド", "見出し", "https://zenn.dev/1", summary)], {
      getClient: () => client,
    });
    assert.equal(result.ok, true);
    assert.equal(calls.length, 1);
    const call = calls[0]!;
    assert.equal(call.model, MODEL);
    assert.equal(call.max_tokens, 1500);
    assert.equal(call.system, SYSTEM_PROMPT);
    assert.equal(
      call.messages[0]!.content,
      `以下「Zenn トレンド」の記事を要約してJSON配列で返してください。\n\n1. タイトル: 見出し\n   概要: ${"あ".repeat(198)}😀&\n   URL: https://zenn.dev/1\n\n`,
    );
  });

  it("正常系: 英語ソースは英語用のプロンプトと 3000 トークンを使い、概要を 800 文字まで送る", async () => {
    const { client, calls } = fakeClient([reply([["見出し", "https://hn.example/1", "要約です。"]])]);
    await summarizeSource("Hacker News", [article("Hacker News", "Title", "https://hn.example/1", "x".repeat(900))], {
      getClient: () => client,
    });
    const call = calls[0]!;
    assert.equal(call.system, ENGLISH_SYSTEM_PROMPT);
    assert.equal(call.max_tokens, 3000);
    assert.match(call.messages[0]!.content, new RegExp(`   概要: x{800}\n`));
  });

  it("境界値: 概要が空の記事は概要の行を出さない", async () => {
    const { client, calls } = fakeClient([reply([["a", "https://it.example/1", "s"]])]);
    await summarizeSource("ITmedia", [article("ITmedia", "a", "https://it.example/1", "<br>  ")], { getClient: () => client });
    assert.equal(calls[0]!.messages[0]!.content, "以下「ITmedia」の記事を要約してJSON配列で返してください。\n\n1. タイトル: a\n   URL: https://it.example/1\n\n");
  });

  it("境界値: 記事が無いソースは API を呼ばずに成功として返す", async () => {
    const { client, calls } = fakeClient([]);
    const result = await summarizeSource("gihyo.jp", [], { getClient: () => client });
    assert.deepEqual(result, { source: "gihyo.jp", items: [], ok: true, reason: "" });
    assert.equal(calls.length, 0);
  });

  it("正常系: 応答の前後の空白を除いてから読む", async () => {
    const { client } = fakeClient([`\n  ${reply([["a", "u", "s"]])}  \n`]);
    const result = await summarizeSource("ITmedia", [article("ITmedia", "a", "u")], { getClient: () => client });
    assert.deepEqual(result.items, [{ title_ja: "a", url: "u", summary: "s" }]);
  });
});

describe("summarizeSource（GitHub Trending の翻訳）", () => {
  const repos = [
    article("GitHub Trending", "octo/fast", "https://github.com/octo/fast", "A <fast> tool"),
    article("GitHub Trending", "someone/empty", "https://github.com/someone/empty", ""),
  ];

  it("正常系: リポジトリ名と説明（HTML を除かずそのまま）を翻訳用のプロンプトで送る", async () => {
    const { client, calls } = fakeClient([reply([["octo/fast", "https://github.com/octo/fast", "速い道具です。"]])]);
    await summarizeSource("GitHub Trending", repos, { getClient: () => client });
    const call = calls[0]!;
    assert.equal(call.system, GITHUB_TRENDING_SYSTEM_PROMPT);
    assert.equal(call.max_tokens, 1000);
    assert.equal(
      call.messages[0]!.content,
      "以下のGitHub Trendingリポジトリ情報を翻訳してJSON配列で返してください。\n\n" +
        "1. title: octo/fast\n   description: A <fast> tool\n   URL: https://github.com/octo/fast\n\n" +
        "2. title: someone/empty\n   description: \n   URL: https://github.com/someone/empty\n\n",
    );
  });

  it("異常系: 失敗したときは元の説明を残したフォールバックにする", async () => {
    const { client } = fakeClient(["not json"]);
    const result = await summarizeSource("GitHub Trending", repos, { getClient: () => client });
    assert.equal(result.ok, false);
    assert.equal(result.items[0]!.summary, "A <fast> tool");
  });
});

describe("summarizeSource（失敗時のフォールバックと再試行）", () => {
  const articles = [article("dev.to", "Title", "https://dev.to/1", "Summary")];

  it("異常系: API エラーのときは要約なしのフォールバックにし、理由に例外の型名を載せる", async () => {
    const { client, calls } = fakeClient([apiError(404, "model not found")]);
    const result = await summarizeSource("dev.to", articles, { getClient: () => client });
    assert.deepEqual(result, {
      source: "dev.to",
      items: [{ title_ja: "Title", url: "https://dev.to/1", summary: "" }],
      ok: false,
      reason: "API呼び出し失敗（NotFoundError）",
    });
    assert.equal(calls.length, 1);
  });

  it("異常系: 応答が読めないときはフォールバックにし、理由にパースの失敗を載せる", async () => {
    const { client } = fakeClient(["申し訳ありません。"]);
    const result = await summarizeSource("dev.to", articles, { getClient: () => client });
    assert.equal(result.ok, false);
    assert.equal(result.reason, "応答のパース失敗（JSONDecodeError）");
    assert.equal(result.items[0]!.summary, "");
  });

  it("異常系: 応答に本文のブロックが無いときは IndexError としてフォールバックにする", async () => {
    const { client } = fakeClient([{ content: [] }]);
    const result = await summarizeSource("dev.to", articles, { getClient: () => client });
    assert.equal(result.reason, "API呼び出し失敗（IndexError）");
  });

  it("正常系: 一時的なエラー（429 と 500）は 2 秒・4 秒待って再試行し、3 回目の成功を使う", async () => {
    const { client, calls } = fakeClient([apiError(429, "rate limited"), apiError(500, "oops"), reply([["見出し", "https://dev.to/1", "要約"]])]);
    const { sleep, waits } = fakeSleep();
    const result = await summarizeSource("dev.to", articles, { getClient: () => client, sleep });
    assert.equal(result.ok, true);
    assert.equal(calls.length, 3);
    assert.deepEqual(waits, [2, 4]);
  });

  it("異常系: 接続エラーが 3 回続いたら諦めてフォールバックにする", async () => {
    const { client, calls } = fakeClient([connectionError(), connectionError(), connectionError()]);
    const { sleep, waits } = fakeSleep();
    const result = await summarizeSource("dev.to", articles, { getClient: () => client, sleep });
    assert.equal(result.reason, "API呼び出し失敗（APIConnectionError）");
    assert.equal(calls.length, 3);
    assert.deepEqual(waits, [2, 4]);
  });

  it("異常系: 一時的でないエラー（404）は再試行しない", async () => {
    const { client, calls } = fakeClient([apiError(404, "nope")]);
    const { sleep, waits } = fakeSleep();
    await summarizeSource("dev.to", articles, { getClient: () => client, sleep });
    assert.equal(calls.length, 1);
    assert.deepEqual(waits, []);
  });
});

describe("summarizeSource（回復不能なエラー）", () => {
  const articles = [article("ITmedia", "a", "https://it.example/1")];
  const cases: [string, Error, string][] = [
    ["クレジット残高の不足（メッセージに credit balance）", apiError(400, "Your credit balance is too low"), "APIクレジット残高不足"],
    ["種類を問わず credit balance を含むエラー", apiError(500, "credit balance exhausted"), "APIクレジット残高不足"],
    ["400 で billing を含むエラー", apiError(400, "billing issue"), "APIクレジット残高不足"],
    ["認証エラー（401）", apiError(401, "invalid x-api-key"), "API認証エラー（APIキーが無効）"],
    ["権限エラー（403）", apiError(403, "forbidden"), "APIアクセス権限エラー"],
  ];
  for (const [label, error, reason] of cases) {
    it(`異常系: ${label}は FatalSummaryError「${reason}」にして投げる`, async () => {
      const { client } = fakeClient([error]);
      await assert.rejects(summarizeSource("ITmedia", articles, { getClient: () => client }), (e: unknown) => {
        assert.ok(e instanceof FatalSummaryError);
        assert.equal(e.reason, reason);
        assert.equal(e.detail, error.message);
        return true;
      });
    });
  }

  it("異常系: billing を含まない 400 は回復不能とせずフォールバックにする", async () => {
    const { client } = fakeClient([apiError(400, "invalid request")]);
    const result = await summarizeSource("ITmedia", articles, { getClient: () => client });
    assert.equal(result.reason, "API呼び出し失敗（BadRequestError）");
  });
});

describe("errorTypeName（理由に載せる例外の型名）", () => {
  it("正常系: API のエラーは Python 版の anthropic と同じ名前にする", () => {
    assert.equal(errorTypeName(apiError(529, "overloaded")), "OverloadedError");
    assert.equal(errorTypeName(apiError(503, "unavailable")), "ServiceUnavailableError");
    assert.equal(errorTypeName(apiError(504, "timeout")), "DeadlineExceededError");
    assert.equal(errorTypeName(apiError(502, "bad gateway")), "InternalServerError");
    assert.equal(errorTypeName(apiError(418, "teapot")), "APIStatusError");
    assert.equal(errorTypeName(new Anthropic.APIConnectionTimeoutError()), "APITimeoutError");
  });

  it("正常系: API 以外のエラーはエラーの名前をそのまま使う", () => {
    assert.equal(errorTypeName(new TypeError("x")), "TypeError");
  });
});

describe("summarizeAll（全ソースの要約と結果レポート）", () => {
  const news: Record<string, ScoredArticle[]> = {
    ITmedia: [article("ITmedia", "記事1", "https://it.example/1")],
    "Zenn トレンド": [article("Zenn トレンド", "記事2", "https://zenn.dev/2")],
    "Hacker News": [article("Hacker News", "Story", "https://hn.example/3")],
    "Unlisted Feed": [article("Unlisted Feed", "x", "https://x.example/")],
  };

  it("正常系: GROUPS の順に処理し、GROUPS に無いソースは扱わず、すべて成功なら status は ok", async () => {
    const { client, calls } = fakeClientBySource({
      ITmedia: [reply([["記事1", "https://it.example/1", "要約1"]])],
      "Zenn トレンド": [reply([["記事2", "https://zenn.dev/2", "要約2"]])],
      "Hacker News": [reply([["話", "https://hn.example/3", "要約3"]])],
    });
    const { summarized, report } = await summarizeAll(news, { getClient: () => client });
    assert.deepEqual(report.source_order, ["Zenn トレンド", "Hacker News", "ITmedia"]);
    assert.equal(calls.length, 3);
    assert.deepEqual(Object.keys(summarized), ["Zenn トレンド", "Hacker News", "ITmedia"]);
    assert.equal(report.status, "ok");
    assert.equal(report.reason, "");
    assert.equal(report.ok_sources, 3);
    assert.equal(report.total_sources, 3);
  });

  it("異常系: 致命的なエラーのあとのソースは API を呼ばずにフォールバックにし、未処理として記録する", async () => {
    const { client, calls } = fakeClientBySource({
      "Zenn トレンド": [reply([["記事2", "https://zenn.dev/2", "要約2"]])],
      "Hacker News": [apiError(401, "invalid x-api-key")],
    });
    const { summarized, report } = await summarizeAll(news, { getClient: () => client });
    assert.equal(calls.length, 2);
    assert.equal(report.status, "fatal");
    assert.equal(report.reason, "API認証エラー（APIキーが無効）");
    assert.deepEqual(report.failures, [["Hacker News", "API認証エラー（APIキーが無効）"]]);
    assert.deepEqual(report.skipped, ["ITmedia"]);
    assert.equal(report.ok_sources, 1);
    assert.deepEqual(summarized.ITmedia, [{ title_ja: "記事1", url: "https://it.example/1", summary: "" }]);
    assert.deepEqual(summarized["Hacker News"], [{ title_ja: "Story", url: "https://hn.example/3", summary: "" }]);
  });

  it("異常系: ANTHROPIC_API_KEY が無いときは最初のソースで致命的エラーにする", async () => {
    const saved = process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    try {
      const { report } = await summarizeAll(news);
      assert.equal(report.status, "fatal");
      assert.equal(report.reason, "ANTHROPIC_API_KEY が未設定");
      assert.deepEqual(report.failures, [["Zenn トレンド", "ANTHROPIC_API_KEY が未設定"]]);
      assert.deepEqual(report.skipped, ["Hacker News", "ITmedia"]);
    } finally {
      if (saved !== undefined) process.env.ANTHROPIC_API_KEY = saved;
    }
  });

  it("異常系: 一部が失敗したときは degraded にし、理由は重複を除いて / でつなぐ", async () => {
    const { client } = fakeClientBySource({
      "Zenn トレンド": ["bad"],
      "Hacker News": ["also bad"],
      ITmedia: [apiError(404, "x")],
    });
    const { report } = await summarizeAll(news, { getClient: () => client });
    assert.equal(report.status, "degraded");
    assert.equal(report.reason, "応答のパース失敗（JSONDecodeError） / API呼び出し失敗（NotFoundError）");
  });
});

describe("DigestReport（status と reason）", () => {
  it("境界値: 失敗が無く未処理だけがあるときも degraded にし、reason は空にする", () => {
    const report = new DigestReport();
    report.skipped.push("ITmedia");
    assert.equal(report.status, "degraded");
    assert.equal(report.reason, "");
  });

  it("正常系: fatal_reason があれば失敗の理由より優先する", () => {
    const report = new DigestReport();
    report.failures.push(["a", "応答のパース失敗（KeyError）"]);
    report.fatal_reason = "APIクレジット残高不足";
    assert.equal(report.status, "fatal");
    assert.equal(report.reason, "APIクレジット残高不足");
  });
});
