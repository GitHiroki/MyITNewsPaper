/**
 * main.ts
 * 朝のニュースダイジェスト - エントリーポイント
 *
 * 使い方（リポジトリのルートで）:
 *   node digest/src/main.ts  # HTML生成（Slack通知はGitHub Actionsが行う）
 *
 * サマリ生成に失敗してもページは必ず出力し、終了コード 0 で終わる。
 * そのかわり生成結果を GITHUB_OUTPUT / GITHUB_STEP_SUMMARY に書き出し、
 * ワークフロー側が劣化を検知して通知できるようにする。
 * 出力先のパスはどれもカレントディレクトリからの相対パスとする。
 */

import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as archive from "./archive.ts";
import { type News, fetchAllNews } from "./fetch_news.ts";
import { STYLE, renderHtml } from "./render.ts";
import * as score from "./score.ts";
import { formatFixed } from "./format/number_format.ts";
import { squeezeSpaces } from "./format/text.ts";
import { type ClaudeClient, type DigestReport, type Sleep, summarizeAll } from "./summarize.ts";

// Cloudflare にはこのディレクトリだけを公開する（ソース一式を配信しないため）
export const OUTPUT_DIR = "public";
export const OUTPUT_FILE = join(OUTPUT_DIR, "index.html");
// 過去分の一覧ページ（Worker が作る）が読み込むスタイル。今日のページと同じもの
export const STYLE_FILE = join(OUTPUT_DIR, "style.css");

/** build ジョブの outputs 経由で deploy ジョブへ結果を渡す */
export function writeGithubOutput(report: DigestReport, date: string, path = process.env.GITHUB_OUTPUT): void {
  if (!path) return;

  let failed = report.failures.map(([name]) => name).join(", ");
  if (report.skipped.length) {
    failed = [failed, `(未処理: ${report.skipped.join(", ")})`].filter(Boolean).join(", ");
  }

  const values: Record<string, string> = {
    date,
    status: report.status,
    reason: squeezeSpaces(report.reason),
    ok_sources: String(report.ok_sources),
    total_sources: String(report.total_sources),
    failed_sources: squeezeSpaces(failed),
  };
  appendFileSync(path, Object.entries(values).map(([key, value]) => `${key}=${value}\n`).join(""), "utf-8");
}

/** Actions の画面にソース別の OK/NG 表を出す */
export function writeStepSummary(report: DigestReport, path = process.env.GITHUB_STEP_SUMMARY): void {
  if (!path) return;

  const icon = { ok: "✅", degraded: "⚠️", fatal: "❌" }[report.status];
  const reasons = new Map(report.failures);

  const lines = [
    "## 📰 Morning News Digest",
    "",
    `${icon} **status: \`${report.status}\`** — サマリ生成成功 ${report.ok_sources} / ${report.total_sources} ソース`,
    "",
  ];
  if (report.reason) lines.push(`**理由**: ${report.reason}`, "");

  lines.push("| ソース | 結果 | 理由 |", "|---|---|---|");
  for (const name of report.source_order) {
    if (reasons.has(name)) lines.push(`| ${name} | ❌ NG | ${reasons.get(name)} |`);
    else if (report.skipped.includes(name)) lines.push(`| ${name} | ⏭ SKIP | 致命的エラーのため未実行 |`);
    else lines.push(`| ${name} | ✅ OK | |`);
  }

  appendFileSync(path, lines.join("\n") + "\n", "utf-8");
}

/** ダイジェスト生成に外から差し込めるもの（テストで使う） */
export interface DigestDeps {
  now?: Date;
  fetchNews?: () => Promise<News>;
  rankAndTrim?: typeof score.rankAndTrim;
  scoreEnabled?: () => boolean;
  writeScoreSummary?: (report: score.ScoreReport) => void;
  getClient?: () => ClaudeClient;
  sleep?: Sleep;
}

/** ニュースの取得から HTML・過去分・Actions への出力までを1回分行う */
export async function runDigest(deps: DigestDeps = {}): Promise<{ html: string; report: DigestReport; record: archive.ArchiveRecord }> {
  const now = deps.now ?? new Date();
  console.log("📡 ニュース取得中...");
  const fetched = await (deps.fetchNews ?? (() => fetchAllNews()))();
  const total = Object.values(fetched).reduce((sum, v) => sum + v.length, 0);
  console.log(`✅ ${Object.keys(fetched).length}ソース / ${total}記事 取得完了\n`);

  if ((deps.scoreEnabled ?? score.enabled)()) {
    console.log(`🧭 Jev で記事を選別中（${score.JEV_MODEL}）...`);
  }
  const { news: allNews, report: scoreReport } = await (deps.rankAndTrim ?? score.rankAndTrim)(fetched);
  if (scoreReport.status !== "disabled") {
    console.log(
      `✅ 判定 ${scoreReport.scored} 件 / 失敗 ${scoreReport.failed} 件 / ` +
        `除外 ${scoreReport.dropped} 件（うち閾値 ${formatFixed(score.MIN_SCORE, 2)} 未満 ${scoreReport.below_min} 件）\n`,
    );
  }

  console.log("🤖 Claude APIでサマリ生成・HTML構築中...");
  const { summarized, report } = await summarizeAll(allNews, { getClient: deps.getClient, sleep: deps.sleep });
  const html = renderHtml(summarized, report, now);

  mkdirSync(OUTPUT_DIR, { recursive: true });
  writeFileSync(OUTPUT_FILE, html, "utf-8");
  writeFileSync(STYLE_FILE, STYLE, "utf-8");
  console.log(`📄 ${OUTPUT_FILE} を生成しました`);

  const record = archive.buildRecord(allNews, summarized, report, scoreReport, now);
  for (const path of archive.write(html, record)) console.log(`🗄 ${path} を生成しました`);

  console.log(`📊 サマリ生成結果: status=${report.status} (${report.ok_sources}/${report.total_sources} ソース成功)`);
  for (const [name, reason] of report.failures) console.log(`   - ${name}: ${reason}`);
  for (const name of report.skipped) console.log(`   - ${name}: 致命的エラーのため未実行`);

  writeGithubOutput(report, record.date);
  writeStepSummary(report);
  (deps.writeScoreSummary ?? score.writeStepSummary)(scoreReport);
  return { html, report, record };
}

// node digest/src/main.ts で直接動かしたときは、1日分を生成する
if (import.meta.main) {
  await runDigest();
}
