/**
 * render.mts
 * サンプルデータで digest ページの HTML を描画する（Claude API は呼ばない）
 *
 * digest/src/render.ts の buildHtml をそのまま使い、Claude のクライアントだけを偽物に差し替える。
 * 要約の流れ（成功・失敗の判定、フォールバック、打ち切り）とテンプレートは本番と同一なので、
 * ここで見えた崩れは本番でも起きる。
 *
 * 使い方（リポジトリのどこからでも、先に `cd digest && npm ci` を済ませておく）:
 *   node .claude/skills/digest-preview/scripts/render.mts <出力先.html> [--state ok|degraded|fatal]
 */

import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { buildHtml } from "../../../../digest/src/render.ts";
import { type ClaudeClient, type DigestReport, GROUPS } from "../../../../digest/src/summarize.ts";
import type { ScoredArticle } from "../../../../digest/src/score.ts";
import { SAMPLE } from "./sample_data.mts";

export type PreviewState = "ok" | "degraded" | "fatal";

export const STATES: readonly PreviewState[] = ["ok", "degraded", "fatal"];

/** degraded のときに要約を失敗させるソース */
export const DEGRADED_SOURCES: ReadonlySet<string> = new Set(["Hacker News", "dev.to"]);

/**
 * サンプルデータと GROUPS のズレを検出する
 *
 * ソースを追加・改名したときに気付けないと、そのソースだけプレビューに出てこないので、先に突き合わせておく。
 */
export function checkSampleCoversGroups(): void {
  const known = new Set(GROUPS.flatMap(([, names]) => names));
  const missing = [...known].filter((name) => !Object.hasOwn(SAMPLE, name)).sort();
  const extra = Object.keys(SAMPLE).filter((name) => !known.has(name)).sort();
  const problems: string[] = [];
  if (missing.length) problems.push(`sample_data.mts に無いソース: ${missing.join(", ")}`);
  if (extra.length) problems.push(`GROUPS に無いソース: ${extra.join(", ")}`);
  if (problems.length) {
    throw new Error(
      `サンプルデータと digest/src/summarize.ts の GROUPS がずれています。\n  ${problems.join("\n  ")}\n` +
        "scripts/sample_data.mts を更新してください。",
    );
  }
}

/** 要約のプロンプトからソース名を読み取る（summarizeSource が作るプロンプトの書き出しに合わせる） */
function sourceOfPrompt(prompt: string): string {
  if (prompt.startsWith("以下のGitHub Trending")) return "GitHub Trending";
  const m = prompt.match(/^以下「(.+?)」の記事/);
  if (!m) throw new Error(`プロンプトからソース名を読み取れません: ${prompt.slice(0, 40)}`);
  return m[1]!;
}

/** 名前だけを付けたエラー。要約の失敗理由には、この名前が「API呼び出し失敗（名前）」の形で載る */
function namedError(name: string, message: string): Error {
  const e = new Error(message);
  e.name = name;
  return e;
}

/**
 * 状態に応じた応答を返す偽の Claude クライアントを作る
 *
 * - ok: どのソースにもサンプルデータを JSON で返す
 * - degraded: DEGRADED_SOURCES だけ、レート制限が続いたときと同じ理由で失敗させる
 * - fatal: 最初のソースでクレジット残高不足のエラーを返し、以降のソースは打ち切らせる
 */
export function fakeClient(state: PreviewState): ClaudeClient {
  return {
    messages: {
      async create(params) {
        const source = sourceOfPrompt(params.messages[0]!.content);
        if (state === "fatal") throw new Error("Your credit balance is too low to access the Anthropic API.");
        if (state === "degraded" && DEGRADED_SOURCES.has(source)) throw namedError("RateLimitError", "rate_limit_error");
        return { content: [{ type: "text", text: JSON.stringify(SAMPLE[source]) }] };
      },
    },
  };
}

/** サンプルデータから、取得したばかりのニュースと同じ形の入力を作る */
export function sampleNews(): Record<string, ScoredArticle[]> {
  const news: Record<string, ScoredArticle[]> = {};
  for (const [name, items] of Object.entries(SAMPLE)) {
    news[name] = items.map((item) => ({ source: name, title: item.title_ja, url: item.url, summary: "", published: "" }));
  }
  return news;
}

/** 指定した状態でページの HTML を作る */
export async function renderPreview(state: PreviewState, now: Date = new Date()): Promise<{ html: string; report: DigestReport }> {
  checkSampleCoversGroups();
  return buildHtml(sampleNews(), now, { getClient: () => fakeClient(state), sleep: async () => {} });
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { state: { type: "string", default: "ok" } },
  });
  const output = positionals[0];
  const state = values.state as PreviewState;
  if (positionals.length !== 1 || output === undefined || !STATES.includes(state)) {
    console.error("使い方: node render.mts <出力先.html> [--state ok|degraded|fatal]");
    process.exit(2);
  }
  const { html, report } = await renderPreview(state);
  writeFileSync(output, html, "utf-8");
  console.log(`${output} (status=${report.status})`);
}
