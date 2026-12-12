/**
 * archive.ts
 * 1日分のダイジェストを、過去分として残すための HTML と記事データ JSON に書き出す
 *
 * 書き出した archive/ の中身は、GitHub Actions の archive ジョブが R2 に保存する。
 * JSON の形はリポジトリの README の「過去分の保存」に書いてある。
 * これまでに保存した分と同じバイト列になるよう、JSON は stringifyJson で書く。
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stringifyJson } from "./format/json.ts";
import { jstDate, jstIsoSeconds } from "./render.ts";
import { JEV_MODEL, MIN_SCORE, type ScoreReport, type ScoredArticle } from "./score.ts";
import { type DigestItem, DigestReport, GROUPS } from "./summarize.ts";

export const ARCHIVE_DIR = "archive";
export const SCHEMA_VERSION = 1;

/** 小数として書くキー（これまでの記録と同じく、2 も 2.0 と書く） */
const FLOAT_KEYS: ReadonlySet<string> = new Set(["jev_score", "min_score"]);

export interface ArchiveArticle {
  title: string | null;
  title_ja: string;
  url: string;
  summary: string;
  published: string | null;
  jev_score: number | null;
}

export interface ArchiveSource {
  name: string;
  group: string;
  summary_status: "ok" | "failed" | "skipped";
  reason: string;
  articles: ArchiveArticle[];
}

export interface ArchiveRecord {
  version: number;
  date: string;
  generated_at: string;
  status: DigestReport["status"];
  reason: string;
  jev: { status: ScoreReport["status"]; model: string | null; min_score: number | null };
  sources: ArchiveSource[];
}

/** ソースごとの要約の成否（ok | failed | skipped）と理由 */
export function sourceStatus(name: string, report: DigestReport): [ArchiveSource["summary_status"], string] {
  const reasons = new Map(report.failures);
  if (reasons.has(name)) return ["failed", reasons.get(name)!];
  if (report.skipped.includes(name)) return ["skipped", "致命的エラーのため未実行"];
  return ["ok", ""];
}

/** ページに載せた記事を、元の記事情報と Jev のスコアつきでまとめる */
export function buildRecord(
  allNews: Readonly<Record<string, readonly ScoredArticle[]>>,
  summarized: Readonly<Record<string, readonly DigestItem[]>>,
  report: DigestReport,
  scoreReport: ScoreReport,
  now: Date,
): ArchiveRecord {
  const groupOf = new Map(GROUPS.flatMap(([group, names]) => names.map((name) => [name, group] as const)));

  const sources = report.source_order.map((name): ArchiveSource => {
    const originals = new Map((Object.hasOwn(allNews, name) ? allNews[name]! : []).map((a) => [a.url ?? "", a]));
    const items = Object.hasOwn(summarized, name) ? summarized[name]! : [];
    const articles = items.map((item): ArchiveArticle => {
      // 要約側の url は入力の url をそのまま返させているので、それで元の記事に戻す
      const original = originals.get(item.url);
      return {
        title: original?.title ?? null,
        title_ja: item.title_ja,
        url: item.url,
        summary: item.summary,
        published: original?.published || null,
        jev_score: original?.jev_score ?? null,
      };
    });
    const [status, reason] = sourceStatus(name, report);
    return { name, group: groupOf.get(name) ?? "", summary_status: status, reason, articles };
  });

  const jevOn = scoreReport.status !== "disabled";
  return {
    version: SCHEMA_VERSION,
    date: jstDate(now),
    generated_at: jstIsoSeconds(now),
    status: report.status,
    reason: report.reason,
    jev: {
      status: scoreReport.status,
      model: jevOn ? JEV_MODEL : null,
      min_score: jevOn ? MIN_SCORE : null,
    },
    sources,
  };
}

/** 記録を JSON の文字列にする（Python の json.dump(..., ensure_ascii=False, indent=2) に改行を足したものと同じ） */
export function recordJson(record: ArchiveRecord): string {
  return stringifyJson(record as unknown as Parameters<typeof stringifyJson>[0], FLOAT_KEYS) + "\n";
}

/** archive/YYYY-MM-DD.html と .json を書き出して、そのパスを返す */
export function write(html: string, record: ArchiveRecord): string[] {
  mkdirSync(ARCHIVE_DIR, { recursive: true });
  const htmlPath = join(ARCHIVE_DIR, `${record.date}.html`);
  const jsonPath = join(ARCHIVE_DIR, `${record.date}.json`);
  writeFileSync(htmlPath, html, "utf-8");
  writeFileSync(jsonPath, recordJson(record), "utf-8");
  return [htmlPath, jsonPath];
}
