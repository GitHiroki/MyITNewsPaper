/**
 * main.ts のテスト（GITHUB_OUTPUT と Step Summary の中身、1日分の生成の流れ）
 * ニュースの取得・Jev の選別・Claude はすべて偽物に差し替え、一時ディレクトリで動かす
 */

import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runDigest, writeGithubOutput, writeStepSummary } from "../src/main.ts";
import { STYLE } from "../src/render.ts";
import type { ScoreReport } from "../src/score.ts";
import { DigestReport } from "../src/summarize.ts";
import { apiError, fakeClientBySource, fakeSleep } from "./support/fake_claude.ts";

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "main-test-"));
}

function degradedReport(): DigestReport {
  return Object.assign(new DigestReport(), {
    total_sources: 4,
    ok_sources: 1,
    source_order: ["Zenn トレンド", "dev.to", "OpenAI Blog", "ITmedia"],
    failures: [
      ["dev.to", "応答のパース失敗（KeyError）"],
      ["OpenAI Blog", "APIクレジット残高不足"],
    ] as [string, string][],
    skipped: ["ITmedia"],
    fatal_reason: "APIクレジット残高不足",
  });
}

describe("writeGithubOutput（deploy ジョブへ渡す値）", () => {
  it("正常系: 失敗と未処理のソースがあるとき、結果が key=value の行で書かれ、未処理のソースが失敗のあとに括弧で添えられること", () => {
    const dir = tempDir();
    const path = join(dir, "out.txt");
    try {
      writeGithubOutput(degradedReport(), "2026-12-12", path);
      assert.equal(
        readFileSync(path, "utf-8"),
        [
          "date=2026-12-12",
          "status=fatal",
          "reason=APIクレジット残高不足",
          "ok_sources=1",
          "total_sources=4",
          "failed_sources=dev.to, OpenAI Blog, (未処理: ITmedia)",
          "",
        ].join("\n"),
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("境界値: 失敗が無く未処理だけのとき failed_sources が括弧の部分だけになり、理由に改行があるとき空白1つにまとめられること", () => {
    const dir = tempDir();
    const path = join(dir, "out.txt");
    try {
      const report = Object.assign(new DigestReport(), { skipped: ["a", "b"], failures: [] });
      writeGithubOutput(report, "2026-12-12", path);
      assert.match(readFileSync(path, "utf-8"), /\nfailed_sources=\(未処理: a, b\)\n$/);
      const multiline = Object.assign(new DigestReport(), { fatal_reason: "一行目\n  二行目" });
      writeGithubOutput(multiline, "2026-12-12", path);
      assert.match(readFileSync(path, "utf-8"), /\nreason=一行目 二行目\n/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("境界値: 書き出し先が指定されていないとき、エラーにならず何もしないこと", () => {
    assert.doesNotThrow(() => writeGithubOutput(new DigestReport(), "2026-12-12", undefined));
  });
});

describe("writeStepSummary（Actions の画面の OK/NG 表）", () => {
  it("正常系: 失敗と未処理のソースがあるとき、状態のアイコン・理由・ソースごとの OK／NG／SKIP の表が書かれること", () => {
    const dir = tempDir();
    const path = join(dir, "summary.md");
    try {
      writeStepSummary(degradedReport(), path);
      assert.equal(
        readFileSync(path, "utf-8"),
        [
          "## 📰 Morning News Digest",
          "",
          "❌ **status: `fatal`** — サマリ生成成功 1 / 4 ソース",
          "",
          "**理由**: APIクレジット残高不足",
          "",
          "| ソース | 結果 | 理由 |",
          "|---|---|---|",
          "| Zenn トレンド | ✅ OK | |",
          "| dev.to | ❌ NG | 応答のパース失敗（KeyError） |",
          "| OpenAI Blog | ❌ NG | APIクレジット残高不足 |",
          "| ITmedia | ⏭ SKIP | 致命的エラーのため未実行 |",
          "",
        ].join("\n"),
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("正常系: すべてのソースが成功したとき、理由の行が出ず、2 回書くと既存の中身のあとに追記されること", () => {
    const dir = tempDir();
    const path = join(dir, "summary.md");
    try {
      writeStepSummary(Object.assign(new DigestReport(), { total_sources: 1, ok_sources: 1, source_order: ["ITmedia"] }), path);
      writeStepSummary(Object.assign(new DigestReport(), { total_sources: 1, ok_sources: 1, source_order: ["ITmedia"] }), path);
      const text = readFileSync(path, "utf-8");
      assert.equal(text.split("## 📰 Morning News Digest").length, 3);
      assert.match(text, /✅ \*\*status: `ok`\*\* — サマリ生成成功 1 \/ 1 ソース\n\n\| ソース/);
      assert.doesNotMatch(text, /理由\*\*/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("runDigest（1日分の生成）", () => {
  it("正常系: 一部のソースが失敗したとき、status が degraded になり、ページ・スタイル・過去分・Actions への出力が書かれ、Jev の Step Summary が呼ばれ、進み具合のログが出ること", async () => {
    const dir = tempDir();
    const cwd = process.cwd();
    const logs: string[] = [];
    const log = mock.method(console, "log", (line: string) => logs.push(line));
    const scoreReport: ScoreReport = {
      status: "ok",
      scored: 3,
      failed: 0,
      input_tokens: 0,
      output_tokens: 0,
      picks: {},
      dropped: 1,
      below_min: 1,
      min_fallback: [],
      aborted: "",
    };
    const scoreSummaries: ScoreReport[] = [];
    const { client } = fakeClientBySource({
      "Zenn トレンド": ['[{"title_ja": "記事", "url": "https://zenn.dev/1", "summary": "要約"}]'],
      ITmedia: [apiError(404, "nope")],
    });
    const { sleep } = fakeSleep();
    process.env.GITHUB_OUTPUT = join(dir, "github_output.txt");
    process.env.GITHUB_STEP_SUMMARY = join(dir, "step_summary.md");
    process.chdir(dir);
    try {
      const { report, record } = await runDigest({
        now: new Date("2026-12-12T06:37:00+09:00"),
        fetchNews: async () => ({
          "Zenn トレンド": [{ source: "Zenn トレンド", title: "記事", url: "https://zenn.dev/1", summary: "", published: "" }],
          ITmedia: [{ source: "ITmedia", title: "国内", url: "https://it.example/1", summary: "", published: "" }],
        }),
        rankAndTrim: async (news) => ({ news, report: scoreReport }),
        scoreEnabled: () => true,
        writeScoreSummary: (r) => scoreSummaries.push(r),
        getClient: () => client,
        sleep,
      });
      assert.equal(report.status, "degraded");
      assert.equal(record.date, "2026-12-12");
      assert.ok(readFileSync(join(dir, "public/index.html"), "utf-8").includes("2026年12月12日"));
      assert.equal(readFileSync(join(dir, "public/style.css"), "utf-8"), STYLE);
      assert.ok(existsSync(join(dir, "archive/2026-12-12.html")));
      assert.ok(existsSync(join(dir, "archive/2026-12-12.json")));
      assert.match(readFileSync(join(dir, "github_output.txt"), "utf-8"), /^date=2026-12-12\nstatus=degraded\n/);
      assert.match(readFileSync(join(dir, "step_summary.md"), "utf-8"), /\| ITmedia \| ❌ NG \| API呼び出し失敗（NotFoundError） \|/);
      assert.deepEqual(scoreSummaries, [scoreReport]);
      assert.deepEqual(logs.slice(0, 5), [
        "📡 ニュース取得中...",
        "✅ 2ソース / 2記事 取得完了\n",
        "🧭 Jev で記事を選別中（jev-latest）...",
        "✅ 判定 3 件 / 失敗 0 件 / 除外 1 件（うち閾値 2.00 未満 1 件）\n",
        "🤖 Claude APIでサマリ生成・HTML構築中...",
      ]);
      assert.deepEqual(logs.slice(-2), ["📊 サマリ生成結果: status=degraded (1/2 ソース成功)", "   - ITmedia: API呼び出し失敗（NotFoundError）"]);
    } finally {
      log.mock.restore();
      process.chdir(cwd);
      delete process.env.GITHUB_OUTPUT;
      delete process.env.GITHUB_STEP_SUMMARY;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
