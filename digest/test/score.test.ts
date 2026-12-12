/**
 * score.ts のテスト（Jev による記事の選別と Step Summary）
 * ネットワークには出ず、記事タイトルごとに決まった応答を返す偽の POST 関数を使う。
 * 待ち時間と時計も偽物に差し替えるので、再試行や時間切れのテストもすぐに終わる。
 */

import { describe, it, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Article } from "../src/fetch_news.ts";
import {
  LEVELS,
  apiKey,
  buildRequest,
  enabled,
  formatFixed,
  formatThousands,
  loadProfile,
  mdLink,
  parseJevResponse,
  plain,
  rankAndTrim,
  responseText,
  settingsFromEnv,
  stepSummaryMarkdown,
  writeStepSummary,
  type JevPoster,
  type JevResponse,
  type RankOptions,
  type ScoreReport,
  type ScoreSettings,
} from "../src/score.ts";

const SETTINGS: ScoreSettings = {
  url: "https://jev.test/v1/systemone",
  model: "jev-test",
  keepPerSource: 5,
  minScore: 2,
  budgetSec: 240,
};

function article(source: string, title: string, summary = ""): Article {
  return { source, title, url: `https://example.com/${encodeURIComponent(title)}`, summary, published: "" };
}

/** ソース名とタイトルの一覧から入力のニュースを作る */
function newsOf(sources: Record<string, string[]>): Record<string, Article[]> {
  const news: Record<string, Article[]> = {};
  for (const [name, titles] of Object.entries(sources)) news[name] = titles.map((t) => article(name, t));
  return news;
}

function encode(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

/** スコアを返す 200 の応答 */
function scored(score: unknown, usage: Record<string, unknown> | null = { input_tokens: 100, output_tokens: 5 }): JevResponse {
  const data: Record<string, unknown> = { answers: { value: { score } } };
  if (usage) data.usage = usage;
  return { status: 200, contentType: "application/json", body: encode(JSON.stringify(data)) };
}

/** 決まった状態コードと本文の応答 */
function status(code: number, text = "", contentType = "application/json"): JevResponse {
  return { status: code, contentType, body: encode(text) };
}

type Step = JevResponse | "connection" | "timeout";

interface Call {
  url: string;
  headers: Record<string, string>;
  body: Record<string, any>;
  timeoutMs: number;
  title: string;
}

/** 記事タイトルごとに、呼ばれた順の応答を決めた偽の POST 関数（使い切ったら最後の応答を繰り返す） */
function fakePost(table: Record<string, Step[] | Step>): { post: JevPoster; calls: Call[] } {
  const calls: Call[] = [];
  const counts = new Map<string, number>();
  const post: JevPoster = async (url, headers, body, timeoutMs) => {
    const parsed = JSON.parse(body) as Record<string, any>;
    const title = parsed.state.title as string;
    calls.push({ url, headers, body: parsed, timeoutMs, title });
    const steps = table[title];
    if (steps === undefined) throw new Error(`unexpected title in test: ${title}`);
    const list = Array.isArray(steps) ? steps : [steps];
    const n = counts.get(title) ?? 0;
    counts.set(title, n + 1);
    const step = list[Math.min(n, list.length - 1)]!;
    if (step === "connection") throw new TypeError("fetch failed");
    if (step === "timeout") {
      const e = new Error("timed out");
      e.name = "TimeoutError";
      throw e;
    }
    return step;
  };
  return { post, calls };
}

/** テスト用の既定の設定（キーあり・偽の待ち時間・止まった時計） */
function options(post: JevPoster, extra: Partial<RankOptions> = {}): RankOptions & { sleeps: number[] } {
  const sleeps: number[] = [];
  return {
    post,
    env: { TYPESAFE_API_KEY: "test-key" },
    profile: "テスト用の読者",
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    clock: () => 0,
    ...extra,
    settings: { ...SETTINGS, ...extra.settings },
    sleeps,
  };
}

let logs: string[] = [];

beforeEach(() => {
  logs = [];
  mock.method(console, "log", (...args: unknown[]) => {
    logs.push(args.map(String).join(" "));
  });
});
afterEach(() => {
  mock.restoreAll();
});

describe("apiKey・enabled（API キーの読み取り）", () => {
  it("正常系: 両方のキーがあるときは TYPESAFE_API_KEY が使われ、JEV_API_KEY だけのときはそれが使われて有効と判定されること", () => {
    assert.equal(apiKey({ TYPESAFE_API_KEY: "a", JEV_API_KEY: "b" }), "a");
    assert.equal(apiKey({ JEV_API_KEY: "b" }), "b");
    assert.equal(enabled({ JEV_API_KEY: "b" }), true);
  });

  it("境界値: キーが空文字のとき、設定されていないものとして扱われ、もう一方のキーが使われるか、どちらも無ければ無効と判定されること", () => {
    assert.equal(apiKey({ TYPESAFE_API_KEY: "", JEV_API_KEY: "" }), undefined);
    assert.equal(apiKey({ TYPESAFE_API_KEY: "", JEV_API_KEY: "b" }), "b");
    assert.equal(enabled({}), false);
  });
});

describe("settingsFromEnv（環境変数からの設定）", () => {
  it("正常系: 環境変数が何も無いとき、URL・モデル・残す件数・閾値・予算が score.py と同じ既定値になること", () => {
    assert.deepEqual(settingsFromEnv({}), {
      url: "https://api.typesafe.ai/v1/systemone",
      model: "jev-latest",
      keepPerSource: 5,
      minScore: 2,
      budgetSec: 240,
    });
  });

  it("正常系: 数値の環境変数に前後の空白、区切りの _、指数表記、inf が書かれているとき、Python の int() と float() と同じく数として読めること", () => {
    const s = settingsFromEnv({ KEEP_PER_SOURCE: " 1_0 ", JEV_MIN_SCORE: "2.5e0", JEV_BUDGET_SEC: "inf", JEV_MODEL: "jev-1.13.0" });
    assert.equal(s.keepPerSource, 10);
    assert.equal(s.minScore, 2.5);
    assert.equal(s.budgetSec, Infinity);
    assert.equal(s.model, "jev-1.13.0");
  });

  it("異常系: KEEP_PER_SOURCE が整数でない（小数や空文字）か、JEV_MIN_SCORE が数でないとき、ValueError になること", () => {
    assert.throws(() => settingsFromEnv({ KEEP_PER_SOURCE: "5.0" }), { name: "ValueError" });
    assert.throws(() => settingsFromEnv({ KEEP_PER_SOURCE: "" }), { name: "ValueError" });
    assert.throws(() => settingsFromEnv({ JEV_MIN_SCORE: "two" }), { name: "ValueError" });
  });
});

describe("rankAndTrim（キーが無いときの扱い）", () => {
  it("正常系: Jev のキーが無いとき、Jev を呼ばずに各ソースの先頭5件だけが残り、jev_score が付かず、あふれた件数が除外として数えられること", async () => {
    const { post, calls } = fakePost({});
    const news = newsOf({ A: ["a1", "a2", "a3", "a4", "a5", "a6", "a7"], B: ["b1", "b2"] });
    const { news: out, report } = await rankAndTrim(news, options(post, { env: {} }));
    assert.equal(calls.length, 0);
    assert.deepEqual(out.A!.map((a) => a.title), ["a1", "a2", "a3", "a4", "a5"]);
    assert.deepEqual(out.B!.map((a) => a.title), ["b1", "b2"]);
    assert.ok(out.A!.every((a) => !("jev_score" in a)));
    assert.deepEqual(report, {
      status: "disabled",
      scored: 0,
      failed: 0,
      input_tokens: 0,
      output_tokens: 0,
      picks: {},
      dropped: 2,
      below_min: 0,
      min_fallback: [],
      aborted: "",
    });
  });

  it("境界値: キーが無く KEEP が 0 のとき、記事が1件も残らず、全件が除外として数えられること", async () => {
    const { post } = fakePost({});
    const { news: out, report } = await rankAndTrim(newsOf({ A: ["a1", "a2"] }), options(post, { env: {}, settings: { keepPerSource: 0 } }));
    assert.deepEqual(out, { A: [] });
    assert.equal(report.dropped, 2);
  });
});

describe("rankAndTrim（スコア順の並べ替え）", () => {
  it("正常系: スコアと判定失敗が混ざっているとき、スコアの高い順に並び、同点は元の並び順のまま、判定失敗の記事は最後に回って KEEP からあふれ、status が degraded になること", async () => {
    const { post } = fakePost({
      a1: scored(2.5),
      a2: status(422, "bad"),
      a3: scored(4),
      a4: scored(2.5),
      a5: scored(3),
      a6: scored(2.5),
    });
    const { news: out, report } = await rankAndTrim(newsOf({ A: ["a1", "a2", "a3", "a4", "a5", "a6"] }), options(post));
    assert.deepEqual(
      out.A!.map((a) => [a.title, a.jev_score]),
      [
        ["a3", 4],
        ["a5", 3],
        ["a1", 2.5],
        ["a4", 2.5],
        ["a6", 2.5],
      ],
    );
    assert.equal(report.status, "degraded");
    assert.equal(report.dropped, 1);
    assert.deepEqual(report.picks.A![0], [4, "a3", "https://example.com/a3"]);
  });

  it("正常系: 判定失敗の記事があっても KEEP に空きがあるとき、その記事がスコアの付いた記事の後ろに jev_score が null のまま残ること", async () => {
    const { post } = fakePost({ a1: status(422), a2: scored(3) });
    const { news: out, report } = await rankAndTrim(newsOf({ A: ["a1", "a2"] }), options(post));
    assert.deepEqual(
      out.A!.map((a) => [a.title, a.jev_score]),
      [
        ["a2", 3],
        ["a1", null],
      ],
    );
    assert.deepEqual(report.picks.A![1], [null, "a1", "https://example.com/a1"]);
  });

  it("正常系: すべての記事を判定できたとき、status が ok になり、元の記事の項目に jev_score が足されるだけで、ソースの順も変わらないこと", async () => {
    const { post } = fakePost({ a1: scored(3), b1: scored(2) });
    const news = newsOf({ A: ["a1"], B: ["b1"] });
    const { news: out, report } = await rankAndTrim(news, options(post));
    assert.equal(report.status, "ok");
    assert.deepEqual(out.A![0], { ...news.A![0], jev_score: 3 });
    assert.deepEqual(Object.keys(out), ["A", "B"]);
  });

  it("境界値: 記事が1件も無いソースのとき、落ちずに空のまま返り、status が ok になること", async () => {
    const { post } = fakePost({});
    const { news: out, report } = await rankAndTrim({ A: [] }, options(post));
    assert.deepEqual(out, { A: [] });
    assert.equal(report.status, "ok");
    assert.deepEqual(report.picks, { A: [] });
  });
});

describe("rankAndTrim（MIN_SCORE による除外）", () => {
  it("正常系: 閾値未満の記事があるとき、それらが除外され、below_min には閾値がなければ上位 KEEP 件に入っていた記事だけが数えられること", async () => {
    const { post } = fakePost({ a1: scored(3), a2: scored(1.5), a3: scored(1), a4: scored(0.5), a5: scored(2) });
    const { news: out, report } = await rankAndTrim(
      newsOf({ A: ["a1", "a2", "a3", "a4", "a5"] }),
      options(post, { settings: { keepPerSource: 3 } }),
    );
    assert.deepEqual(out.A!.map((a) => a.title), ["a1", "a5"]);
    // 上位 3 件は a1, a5, a2。閾値未満で落ちたのは a2 だけを数え、a3 と a4 は数えない
    assert.equal(report.below_min, 1);
    assert.equal(report.dropped, 3);
    assert.deepEqual(report.min_fallback, []);
  });

  it("境界値: スコアが閾値ちょうど（2）のときは残り、わずかに下回る（1.999）ときは除外されること", async () => {
    const { post } = fakePost({ a1: scored(2), a2: scored(1.999) });
    const { news: out, report } = await rankAndTrim(newsOf({ A: ["a1", "a2"] }), options(post));
    assert.deepEqual(out.A!.map((a) => a.title), ["a1"]);
    assert.equal(report.below_min, 1);
  });

  it("正常系: 判定できた記事がすべて閾値未満のソースのとき、そのソースが min_fallback に入り、閾値なしでスコアの高い順に KEEP 件まで残ること", async () => {
    const { post } = fakePost({ a1: scored(0.5), a2: scored(1.5), a3: status(422), a4: scored(1) });
    const { news: out, report } = await rankAndTrim(
      newsOf({ A: ["a1", "a2", "a3", "a4"] }),
      options(post, { settings: { keepPerSource: 3 } }),
    );
    assert.deepEqual(out.A!.map((a) => a.title), ["a2", "a4", "a1"]);
    assert.deepEqual(report.min_fallback, ["A"]);
    assert.equal(report.below_min, 0);
  });

  it("正常系: あるソースの記事がすべて判定失敗のとき、元の並び順のまま KEEP 件まで残り、jev_score が null になり、min_fallback には入らないこと", async () => {
    const { post } = fakePost({ a1: status(422), a2: status(400), a3: status(404), b1: scored(3) });
    const { news: out, report } = await rankAndTrim(
      newsOf({ A: ["a1", "a2", "a3"], B: ["b1"] }),
      options(post, { settings: { keepPerSource: 2 } }),
    );
    assert.deepEqual(
      out.A!.map((a) => [a.title, a.jev_score]),
      [
        ["a1", null],
        ["a2", null],
      ],
    );
    assert.deepEqual(report.min_fallback, []);
    assert.equal(report.failed, 3);
    assert.equal(report.scored, 1);
    assert.equal(report.status, "degraded");
  });
});

describe("rankAndTrim（Jev の呼び出しと再試行）", () => {
  it("正常系: 記事を1件判定するとき、設定の URL に Bearer 認証のヘッダーと、記事の抜粋と読者プロフィールを含む score の質問が送られ、タイムアウトが30秒になること", async () => {
    const { post, calls } = fakePost({ "記事": scored(3) });
    const news = { S: [article("S", "記事", "<p>本文 &amp; 説明</p>")] };
    await rankAndTrim(news, options(post));
    assert.equal(calls.length, 1);
    const call = calls[0]!;
    assert.equal(call.url, SETTINGS.url);
    assert.equal(call.timeoutMs, 30_000);
    assert.deepEqual(call.headers, { Authorization: "Bearer test-key", "Content-Type": "application/json" });
    assert.deepEqual(call.body, {
      model: "jev-test",
      state: { source: "S", title: "記事", excerpt: "本文 & 説明" },
      questions: {
        value: {
          type: "score",
          instructions: {
            reader_profile: "テスト用の読者",
            question: "`reader_profile` の読者にとって、この記事を朝のダイジェストで読む価値はどのくらいか？",
          },
          criteria: LEVELS,
        },
      },
    });
  });

  it("正常系: Jev が 500 を返したあと 200 を返したとき、2秒待って再試行し、そのスコアで判定成功になり、警告が出ないこと", async () => {
    const { post, calls } = fakePost({ a1: [status(500, "busy"), scored(3)] });
    const opts = options(post);
    const { report } = await rankAndTrim(newsOf({ A: ["a1"] }), opts);
    assert.equal(calls.length, 2);
    assert.deepEqual(opts.sleeps, [2000]);
    assert.equal(report.scored, 1);
    assert.equal(report.status, "ok");
    assert.deepEqual(logs, []);
  });

  it("正常系: Jev が 429、529 と続けて返したとき、2秒、4秒と待ち時間を倍にして再試行し、3回目のスコアで判定成功になること", async () => {
    const { post, calls } = fakePost({ a1: [status(429), status(529), scored(2)] });
    const opts = options(post);
    const { report } = await rankAndTrim(newsOf({ A: ["a1"] }), opts);
    assert.equal(calls.length, 3);
    assert.deepEqual(opts.sleeps, [2000, 4000]);
    assert.equal(report.scored, 1);
  });

  it("異常系: Jev が 503 を3回続けて返したとき、2秒と4秒待って3回で諦めて判定失敗になり、警告に状態コードと本文の先頭200文字が出ること", async () => {
    const longBody = "停".repeat(250);
    const { post, calls } = fakePost({ a1: status(503, longBody) });
    const opts = options(post);
    const { report } = await rankAndTrim(newsOf({ A: ["a1"] }), opts);
    assert.equal(calls.length, 3);
    assert.deepEqual(opts.sleeps, [2000, 4000]);
    assert.equal(report.failed, 1);
    assert.deepEqual(logs, [`  [WARN] Jev 判定失敗: a1 — HTTP 503: ${"停".repeat(200)}`]);
  });

  it("異常系: 接続の失敗または時間切れが3回続いたとき、判定失敗になり、警告に接続の失敗は ConnectionError、時間切れは ReadTimeout と出ること", async () => {
    const { post, calls } = fakePost({ a1: "connection", a2: ["timeout", "timeout", "timeout"] });
    const opts = options(post);
    const { report } = await rankAndTrim(newsOf({ A: ["a1", "a2"] }), opts);
    assert.equal(calls.length, 6);
    assert.equal(report.failed, 2);
    assert.deepEqual(logs.sort(), ["  [WARN] Jev 通信失敗: a1 — ConnectionError", "  [WARN] Jev 通信失敗: a2 — ReadTimeout"]);
  });

  it("正常系: 接続に1回失敗したあと成功したとき、2秒待って再試行し、そのスコアで判定成功になること", async () => {
    const { post } = fakePost({ a1: ["connection", scored(3)] });
    const opts = options(post);
    const { report } = await rankAndTrim(newsOf({ A: ["a1"] }), opts);
    assert.equal(report.scored, 1);
    assert.deepEqual(opts.sleeps, [2000]);
  });

  it("異常系: Jev が 422 を返したとき、再試行せずに判定失敗になり、打ち切りにはならず、警告のタイトルが先頭40文字に切られること", async () => {
    const title = "あ".repeat(45);
    const { post, calls } = fakePost({ [title]: status(422, "invalid") });
    const opts = options(post);
    const { report } = await rankAndTrim({ A: [article("A", title)] }, opts);
    assert.equal(calls.length, 1);
    assert.deepEqual(opts.sleeps, []);
    assert.equal(report.failed, 1);
    assert.equal(report.aborted, "");
    assert.deepEqual(logs, [`  [WARN] Jev 判定失敗: ${"あ".repeat(40)} — HTTP 422: invalid`]);
  });

  it("異常系: Jev が 401 を返したとき、まだ呼んでいない記事は呼ばずに残りの採点を打ち切り、理由が『認証エラー（HTTP 401）』になること", async () => {
    const titles = ["a1", "a2", "a3", "a4", "a5", "a6"];
    const table: Record<string, Step> = Object.fromEntries(titles.map((t) => [t, scored(3)]));
    table.a1 = status(401, "unauthorized");
    const { post, calls } = fakePost(table);
    const { news: out, report } = await rankAndTrim(newsOf({ A: titles }), options(post));
    // 最初の 4 件は同時に投げ済み。a5 と a6 は打ち切られて呼ばれない
    assert.deepEqual(calls.map((c) => c.title), ["a1", "a2", "a3", "a4"]);
    assert.equal(report.aborted, "認証エラー（HTTP 401）");
    assert.equal(report.failed, 3);
    assert.equal(report.scored, 3);
    assert.deepEqual(out.A!.map((a) => a.title), ["a2", "a3", "a4", "a1", "a5"]);
    assert.ok(logs.includes("  [WARN] Jev の判定を打ち切りました: 認証エラー（HTTP 401）"));
  });

  it("異常系: 判定中に予算の240秒を過ぎたとき、残りの記事を呼ばずに打ち切り、理由が『時間切れ（240秒）』になり、残りが判定失敗として数えられること", async () => {
    let now = 0;
    const { post: inner, calls } = fakePost({ a1: scored(3), a2: scored(3), a3: scored(3) });
    const post: JevPoster = async (...args) => {
      now = 241; // 最初の呼び出しで予算の 240 秒を使い切ったことにする
      return inner(...args);
    };
    const { report } = await rankAndTrim(newsOf({ A: ["a1", "a2", "a3"] }), options(post, { clock: () => now }));
    assert.equal(calls.length, 1);
    assert.equal(report.aborted, "時間切れ（240秒）");
    assert.equal(report.scored, 1);
    assert.equal(report.failed, 2);
    assert.deepEqual(logs, ["  [WARN] Jev の判定を打ち切りました: 時間切れ（240秒）"]);
  });

  it("境界値: 予算が負（-2.5秒）のとき、1件も呼ばずに打ち切り、理由の秒数が Python と同じく偶数丸めで『時間切れ（-2秒）』になること", async () => {
    const { post, calls } = fakePost({});
    const { report } = await rankAndTrim(newsOf({ A: ["a1"] }), options(post, { settings: { budgetSec: -2.5 } }));
    assert.equal(calls.length, 0);
    assert.equal(report.aborted, "時間切れ（-2秒）");
    assert.equal(report.failed, 1);
  });

  it("正常系: 10件の記事を判定するとき、同時に投げるリクエストが最大4件になること", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const post: JevPoster = async () => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setImmediate(resolve));
      inFlight--;
      return scored(3);
    };
    const titles = Array.from({ length: 10 }, (_, i) => `a${i}`);
    const { report } = await rankAndTrim(newsOf({ A: titles }), options(post));
    assert.equal(maxInFlight, 4);
    assert.equal(report.scored, 10);
  });

  it("正常系: usage の有る応答と無い応答が混ざっているとき、判定できた記事のトークン数が合計され、無い分は0として数えられること", async () => {
    const { post } = fakePost({
      a1: scored(3, { input_tokens: 1000, output_tokens: 10 }),
      a2: scored(3, null),
      a3: scored(3, { input_tokens: 234 }),
      a4: status(422),
    });
    const { report } = await rankAndTrim(newsOf({ A: ["a1", "a2", "a3", "a4"] }), options(post));
    assert.equal(report.input_tokens, 1234);
    assert.equal(report.output_tokens, 10);
  });

  it("異常系: 200 でもスコアが読めない応答（HTML、score が無い、score が NaN）のとき、判定失敗になり、警告にエラーの種類と本文が出ること", async () => {
    const { post } = fakePost({
      a1: status(200, "<html>Bad Gateway</html>", "text/html"),
      a2: status(200, '{"answers":{}}'),
      a3: status(200, '{"answers":{"value":{"score":"NaN"}}}'),
    });
    const { report } = await rankAndTrim(newsOf({ A: ["a1", "a2", "a3"] }), options(post));
    assert.equal(report.failed, 3);
    assert.deepEqual(logs.sort(), [
      "  [WARN] Jev 応答のパース失敗: a1 — JSONDecodeError: <html>Bad Gateway</html>",
      '  [WARN] Jev 応答のパース失敗: a2 — KeyError: {"answers":{}}',
      '  [WARN] Jev 応答のパース失敗: a3 — ValueError: {"answers":{"value":{"score":"NaN"}}}',
    ]);
  });
});

describe("parseJevResponse（Jev の応答の読み取り）", () => {
  it("正常系: score が数値、前後に空白のある数の文字列、_ や指数を含む文字列、真偽値のとき、Python の float() と同じ数として読めること", () => {
    assert.equal(parseJevResponse('{"answers":{"value":{"score":3}}}')[0], 3);
    assert.equal(parseJevResponse('{"answers":{"value":{"score":" 2.75\\n"}}}')[0], 2.75);
    assert.equal(parseJevResponse('{"answers":{"value":{"score":"1_0e-1"}}}')[0], 1);
    assert.equal(parseJevResponse('{"answers":{"value":{"score":true}}}')[0], 1);
  });

  it("正常系: usage に一部のトークン数しか無いか usage が null のとき、無い項目が0になること", () => {
    assert.deepEqual(parseJevResponse('{"answers":{"value":{"score":3}},"usage":{"input_tokens":12}}')[1], {
      input_tokens: 12,
      output_tokens: 0,
    });
    assert.deepEqual(parseJevResponse('{"answers":{"value":{"score":3}},"usage":null}')[1], { input_tokens: 0, output_tokens: 0 });
  });

  it("異常系: score が NaN、無限大、数でない文字列、空文字、16進数、範囲外の大きな数のとき、ValueError になること", () => {
    for (const score of ['"nan"', '"inf"', '"-Infinity"', '"abc"', '""', '"0x10"', "1e999"]) {
      assert.throws(() => parseJevResponse(`{"answers":{"value":{"score":${score}}}}`), { name: "ValueError" }, score);
    }
  });

  it("異常系: 応答が JSON でないとき JSONDecodeError、score のキーが無いとき KeyError、辞書でないか score が数でも文字列でもないとき TypeError になること", () => {
    assert.throws(() => parseJevResponse("not json"), { name: "JSONDecodeError" });
    assert.throws(() => parseJevResponse('{"answers":{"value":{}}}'), { name: "KeyError" });
    assert.throws(() => parseJevResponse("[1, 2]"), { name: "TypeError" });
    assert.throws(() => parseJevResponse('{"answers":{"value":{"score":null}}}'), { name: "TypeError" });
    assert.throws(() => parseJevResponse('{"answers":{"value":{"score":[3]}}}'), { name: "TypeError" });
  });
});

describe("responseText（応答本文の文字コード）", () => {
  it("正常系: application/json の応答は UTF-8 として、charset の指定がある応答はその文字コードとして読まれること", () => {
    assert.equal(responseText(status(200, "日本語")), "日本語");
    const sjis = new Uint8Array([0x93, 0xfa, 0x96, 0x7b]);
    assert.equal(responseText({ status: 200, contentType: 'text/plain; charset="Shift_JIS"', body: sjis }), "日本");
  });

  it("正常系: charset の無い text/* の応答のとき、requests と同じく ISO-8859-1 として1バイトずつ文字にされること", () => {
    const text = responseText(status(422, "入", "text/plain"));
    assert.equal(text, "å\u0085¥");
  });

  it("境界値: 応答の本文が空のとき、空文字が返ること", () => {
    assert.equal(responseText(status(500, "")), "");
  });
});

describe("plain・buildRequest（概要の抜粋）", () => {
  it("正常系: 概要に HTML のタグ、実体参照、連続した空白があるとき、タグは空白に、実体参照は文字に戻り、空白が1つにまとまること", () => {
    assert.equal(plain("<p>Hello<br/>world</p>\n\n&amp;&nbsp;more &lt;b&gt;"), "Hello world & more <b>");
  });

  it("正常系: 制御文字や文字でない番号の数値参照があるとき、Python の html.unescape と同じく消えるか置き換わり、0x80 台は Windows-1252 の文字として読まれること", () => {
    assert.equal(plain("a&#1;b&#x80;c&#xFFFE;d&#xD800;e"), "ab€cd�e");
  });

  it("正常系: \\x1c や全角空白があるとき、Python の str.split() と同じく区切りとして扱われ、ゼロ幅スペースは区切りにならないこと", () => {
    assert.equal(plain("a\x1cb　c​d"), "a b c​d");
  });

  it("境界値: 概要が500文字を超えるとき、絵文字も1文字と数えて500文字で切られること", () => {
    const body = buildRequest(article("S", "t", "😀".repeat(600)), "p", "m") as { state: { excerpt: string } };
    assert.equal(Array.from(body.state.excerpt).length, 500);
    assert.equal(body.state.excerpt, "😀".repeat(500));
  });
});

describe("formatFixed・formatThousands（Python の書式と同じ数値の文字列）", () => {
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

describe("mdLink（表のセルに入れるリンク）", () => {
  it("正常系: タイトルに縦棒や角括弧、URL に空白や丸括弧や縦棒があるとき、表が壊れない文字に置き換わり、URL がエスケープされたリンクになること", () => {
    assert.equal(mdLink("a | [b]", "https://x.test/a b(c)|d"), "[a / ［b］](https://x.test/a%20b%28c%29%7Cd)");
  });

  it("異常系: URL が http でも https でもない（相対パスや空）とき、リンクにならずタイトルの文字だけになること", () => {
    assert.equal(mdLink("相対", "/path"), "相対");
    assert.equal(mdLink("空", ""), "空");
  });
});

function reportOf(extra: Partial<ScoreReport>): ScoreReport {
  return {
    status: "ok",
    scored: 0,
    failed: 0,
    input_tokens: 0,
    output_tokens: 0,
    picks: {},
    dropped: 0,
    below_min: 0,
    min_fallback: [],
    aborted: "",
    ...extra,
  };
}

describe("stepSummaryMarkdown・writeStepSummary（Step Summary の出力）", () => {
  it("正常系: キーが無かったとき、スコアリングせず先頭から採用したことだけが書かれること", () => {
    assert.equal(
      stepSummaryMarkdown(reportOf({ status: "disabled", dropped: 3 }), SETTINGS),
      "\n## 🧭 Jev 記事選別\n\nTYPESAFE_API_KEY が未設定のため、スコアリングせず先頭から採用しました。\n",
    );
  });

  it("正常系: すべて判定できたとき、成功の印、件数、カンマ区切りのトークン数、閾値で除外した件数、採用した記事の表が書かれること", () => {
    const report = reportOf({
      scored: 3,
      dropped: 1,
      input_tokens: 123456,
      output_tokens: 78,
      below_min: 1,
      picks: { "ソースA": [[3.375, "記事 | 1", "https://a.test/1"], [2.125, "記事2", "/rel"]] },
    });
    assert.equal(
      stepSummaryMarkdown(report, SETTINGS),
      [
        "",
        "## 🧭 Jev 記事選別",
        "",
        "✅ 判定 3 件 / 失敗 0 件 / 除外 1 件（tokens: in 123,456 / out 78）",
        "",
        "閾値 2.00 未満で除外：1 件（閾値がなければ上位 KEEP 件に入っていた記事）",
        "",
        "| ソース | スコア | 採用した記事 |",
        "|---|---|---|",
        "| ソースA | 3.38 | [記事 / 1](https://a.test/1) |",
        "| ソースA | 2.12 | 記事2 |",
        "",
      ].join("\n"),
    );
  });

  it("正常系: 失敗や打ち切りがあったとき、警告の印になり、閾値で全部切れたソースと打ち切りの理由が書かれ、スコアの無い記事は表で『—』になること", () => {
    const report = reportOf({
      status: "degraded",
      scored: 1,
      failed: 2,
      min_fallback: ["低", "全"],
      aborted: "時間切れ（240秒）",
      picks: { "低": [[1.5, "x", "https://x.test"], [null, "y", "https://y.test"]] },
    });
    assert.equal(
      stepSummaryMarkdown(report, { ...SETTINGS, keepPerSource: 3, minScore: 2.5 }),
      [
        "",
        "## 🧭 Jev 記事選別",
        "",
        "⚠️ 判定 1 件 / 失敗 2 件 / 除外 0 件（tokens: in 0 / out 0）",
        "",
        "閾値 2.50 未満で除外：0 件（閾値がなければ上位 KEEP 件に入っていた記事）",
        "閾値で全部切れたため、スコア上位 3 件を残したソース：低、全",
        "",
        "途中で打ち切り：時間切れ（240秒）。未判定の記事は元の並び順で扱いました。",
        "",
        "| ソース | スコア | 採用した記事 |",
        "|---|---|---|",
        "| 低 | 1.50 | [x](https://x.test) |",
        "| 低 | — | [y](https://y.test) |",
        "",
      ].join("\n"),
    );
  });

  it("正常系: GITHUB_STEP_SUMMARY が設定されているときはそのファイルの末尾に追記され、設定されていないときはファイルが変わらないこと", () => {
    const dir = mkdtempSync(join(tmpdir(), "score-test-"));
    try {
      const path = join(dir, "summary.md");
      writeFileSync(path, "前の内容\n");
      const report = reportOf({ status: "disabled" });
      writeStepSummary(report, { env: { GITHUB_STEP_SUMMARY: path } });
      assert.equal(readFileSync(path, "utf-8"), "前の内容\n" + stepSummaryMarkdown(report));
      writeStepSummary(report, { env: {} });
      assert.equal(readFileSync(path, "utf-8"), "前の内容\n" + stepSummaryMarkdown(report));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("loadProfile（読者プロフィールの読み込み）", () => {
  it("正常系: パスを指定しないとき、リポジトリのルートの interests.md が読まれること", () => {
    assert.match(loadProfile(), /^# 読者プロフィール/);
  });

  it("異常系: ファイルが読めないとき、既定の読者像の文章が返ること", () => {
    assert.equal(
      loadProfile(join(tmpdir(), "no-such-interests.md")),
      "Web系のバックエンドエンジニア。AIエージェントの実践的な活用、開発ツール、設計に関心がある。",
    );
  });

  it("正常系: ファイルの改行が \\r\\n や \\r のとき、Python のテキストモードと同じく \\n にそろえて返ること", () => {
    const dir = mkdtempSync(join(tmpdir(), "score-test-"));
    try {
      const path = join(dir, "interests.md");
      writeFileSync(path, "a\r\nb\rc\n");
      assert.equal(loadProfile(path), "a\nb\nc\n");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
