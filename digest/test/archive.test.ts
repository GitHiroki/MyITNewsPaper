/**
 * archive.ts のテスト（過去分の記録の組み立てと、JSON の書き方）
 * fixtures/archive_record.json は、このテストと同じ入力を、これまで保存してきた過去分と同じ形式で書き出した JSON（期待値）
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildRecord, recordJson, sourceStatus, write } from "../src/archive.ts";
import type { ScoreReport, ScoredArticle } from "../src/score.ts";
import { type DigestItem, DigestReport } from "../src/summarize.ts";

function scoreReport(status: ScoreReport["status"]): ScoreReport {
  return { status, scored: 0, failed: 0, input_tokens: 0, output_tokens: 0, picks: {}, dropped: 0, below_min: 0, min_fallback: [], aborted: "" };
}

const report = Object.assign(new DigestReport(), {
  total_sources: 3,
  ok_sources: 1,
  source_order: ["Hacker News", "dev.to", "ITmedia"],
  failures: [["dev.to", "APIクレジット残高不足"]] as [string, string][],
  skipped: ["ITmedia"],
  fatal_reason: "APIクレジット残高不足",
});

const news: Record<string, ScoredArticle[]> = {
  "Hacker News": [
    { source: "Hacker News", title: "Story", url: "https://hn.example/1", summary: "s", published: "Fri, 11 Dec 2026", jev_score: 3 },
    { source: "Hacker News", title: "Other", url: "https://hn.example/2", summary: "", published: "", jev_score: null },
  ],
  "dev.to": [{ source: "dev.to", title: "Dev", url: "https://dev.to/1", summary: "", published: "", jev_score: 2.5 }],
  ITmedia: [{ source: "ITmedia", title: "国内", url: "https://it.example/1", summary: "", published: "" }],
};

const summarized: Record<string, DigestItem[]> = {
  "Hacker News": [
    { title_ja: "話", url: "https://hn.example/1", summary: '要約\n"引用"' },
    { title_ja: "別", url: "https://hn.example/x", summary: "" },
  ],
  "dev.to": [{ title_ja: "Dev", url: "https://dev.to/1", summary: "" }],
  ITmedia: [{ title_ja: "国内", url: "https://it.example/1", summary: "" }],
};

const NOW = new Date("2026-12-12T06:37:00+09:00");

describe("sourceStatus（ソースごとの要約の成否）", () => {
  it("正常系: 失敗・未処理・成功のソースのとき、それぞれ failed と失敗の理由、skipped と「致命的エラーのため未実行」、ok と空の理由が返ること", () => {
    assert.deepEqual(sourceStatus("dev.to", report), ["failed", "APIクレジット残高不足"]);
    assert.deepEqual(sourceStatus("ITmedia", report), ["skipped", "致命的エラーのため未実行"]);
    assert.deepEqual(sourceStatus("Hacker News", report), ["ok", ""]);
  });
});

describe("buildRecord（過去分の記録）", () => {
  const record = buildRecord(news, summarized, report, scoreReport("ok"), NOW);

  it("正常系: 要約の URL が元の記事にあるとき、元のタイトル・公開日・Jev のスコアが付くこと", () => {
    assert.deepEqual(record.sources[0]!.articles[0], {
      title: "Story",
      title_ja: "話",
      url: "https://hn.example/1",
      summary: '要約\n"引用"',
      published: "Fri, 11 Dec 2026",
      jev_score: 3,
    });
  });

  it("異常系: 要約の URL が元の記事に無いとき、タイトル・公開日・スコアが null になること", () => {
    assert.deepEqual(record.sources[0]!.articles[1], { title: null, title_ja: "別", url: "https://hn.example/x", summary: "", published: null, jev_score: null });
  });

  it("正常系: Jev を使ったとき、日付と生成日時が日本時間で入り、Jev のモデル名と閾値が入ること", () => {
    assert.equal(record.date, "2026-12-12");
    assert.equal(record.generated_at, "2026-12-12T06:37:00+09:00");
    assert.deepEqual(record.jev, { status: "ok", model: "jev-latest", min_score: 2 });
  });

  it("境界値: Jev を使わなかった（disabled）とき、モデル名と閾値が null になること", () => {
    const disabled = buildRecord(news, summarized, report, scoreReport("disabled"), NOW);
    assert.deepEqual(disabled.jev, { status: "disabled", model: null, min_score: null });
  });
});

describe("recordJson（過去分の JSON の書き方）", () => {
  it("正常系: これまでの形式で書き出した JSON（fixtures/archive_record.json）とバイト単位で一致し、スコアと閾値が 3.0・2.0 のように小数で書かれること", () => {
    const expected = readFileSync(new URL("./fixtures/archive_record.json", import.meta.url), "utf-8");
    const json = recordJson(buildRecord(news, summarized, report, scoreReport("ok"), NOW));
    assert.equal(json, expected);
    assert.match(json, /"jev_score": 3\.0,?\n/);
    assert.match(json, /"jev_score": 2\.5\n/);
    assert.match(json, /"min_score": 2\.0\n/);
  });
});

describe("write（archive/ への書き出し）", () => {
  it("正常系: 記録を書き出したとき、カレントディレクトリの archive/ に日付の名前で HTML と JSON が書かれ、その2つのパスが返ること", () => {
    const dir = mkdtempSync(join(tmpdir(), "archive-test-"));
    const cwd = process.cwd();
    process.chdir(dir);
    try {
      const record = buildRecord(news, summarized, report, scoreReport("disabled"), NOW);
      const paths = write("<html></html>", record);
      assert.deepEqual(paths, ["archive/2026-12-12.html", "archive/2026-12-12.json"]);
      assert.equal(readFileSync(join(dir, "archive/2026-12-12.html"), "utf-8"), "<html></html>");
      assert.equal(readFileSync(join(dir, "archive/2026-12-12.json"), "utf-8"), recordJson(record));
    } finally {
      process.chdir(cwd);
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
