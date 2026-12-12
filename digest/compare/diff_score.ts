/**
 * diff_score.ts
 * Python 版と TS 版の選別結果（score_py.py / score_ts.ts の JSON）を比べる。
 *   - news（ソースと記事の並び、jev_score の有無と値）、report の全項目、Step Summary の文面は完全に一致すること
 *   - ログ、Jev へのリクエスト（再試行を含む）、再試行の待ち時間も一致すること。
 *     Python 版は並列に呼ぶため順番は決まらないので、並べ替えてから比べる
 *   - 数値は文字列ではなく数として比べる（Python の 3.0 と JS の 3 は同じとみなす）
 * 一致しないものがあれば終了コード 1 で終わる。GitHub Actions では注釈と Step Summary に結果を出す。
 * 使い方: node compare/diff_score.ts <Python 版の JSON> <TS 版の JSON>
 */

import { appendFileSync, readFileSync } from "node:fs";

interface CaseResult {
  news: Record<string, unknown[]>;
  report: { status: string; scored: number; failed: number; dropped: number };
  step_summary: string;
  logs: string[];
  requests: { title: string; attempt: number }[];
  sleeps: number[];
}

const [pyFile, tsFile] = process.argv.slice(2);
if (!pyFile || !tsFile) throw new Error("比べる JSON を2つ指定してください");
const py = JSON.parse(readFileSync(pyFile, "utf-8")) as Record<string, CaseResult>;
const ts = JSON.parse(readFileSync(tsFile, "utf-8")) as Record<string, CaseResult>;

/** 値の違いを「場所: Python=… TS=…」の形で集める。オブジェクトはキーの並びも比べる */
function diff(a: unknown, b: unknown, path: string, out: string[]): void {
  if (out.length >= 20) return;
  const show = (v: unknown) => (v === undefined ? "（無し）" : JSON.stringify(v));
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) out.push(`${path}: 長さが違う（Python ${a.length} / TS ${b.length}）`);
    for (let i = 0; i < Math.min(a.length, b.length); i++) diff(a[i], b[i], `${path}[${i}]`, out);
    return;
  }
  if (a && b && typeof a === "object" && typeof b === "object" && !Array.isArray(a) && !Array.isArray(b)) {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    if (ka.join("\n") !== kb.join("\n")) out.push(`${path}: キーが違う（Python [${ka.join(", ")}] / TS [${kb.join(", ")}]）`);
    for (const k of ka) if (Object.hasOwn(b, k)) diff((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${path}.${k}`, out);
    return;
  }
  if (a !== b) out.push(`${path}: Python=${show(a)} TS=${show(b)}`);
}

/** Python の sorted() と同じく、コードポイントの順で比べる */
function compareCodePoints(x: string, y: string): number {
  const a = Array.from(x, (c) => c.codePointAt(0)!);
  const b = Array.from(y, (c) => c.codePointAt(0)!);
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return a.length - b.length;
}

function sortedRequests(list: CaseResult["requests"]): CaseResult["requests"] {
  return [...list].sort((x, y) => compareCodePoints(x.title, y.title) || x.attempt - y.attempt);
}

/** 文面の最初に違う行を示す */
function textDiff(a: string, b: string, path: string, out: string[]): void {
  if (a === b) return;
  const la = a.split("\n");
  const lb = b.split("\n");
  const i = la.findIndex((line, n) => line !== lb[n]);
  const at = i === -1 ? la.length : i;
  out.push(`${path} ${at + 1} 行目: Python=${JSON.stringify(la[at])} TS=${JSON.stringify(lb[at])}`);
}

const problems: string[] = [];
const rows: string[] = [
  "| ケース | 記事（入力 → 残した） | status | news | report | Step Summary | ログ | リクエスト |",
  "|---|---|---|---|---|---|---|---|",
];
const mark = (list: string[]) => (list.length ? `❌ ${list.length}` : "✅");

const pyCases = Object.keys(py);
const tsCases = Object.keys(ts);
if (pyCases.join("\n") !== tsCases.join("\n")) {
  problems.push(`ケースの並びが違う: Python=[${pyCases.join(", ")}] TS=[${tsCases.join(", ")}]`);
}

for (const name of pyCases) {
  const a = py[name]!;
  const b = ts[name];
  if (!b) continue;
  const news: string[] = [];
  const report: string[] = [];
  const summary: string[] = [];
  const logs: string[] = [];
  const reqs: string[] = [];
  diff(a.news, b.news, "news", news);
  diff(a.report, b.report, "report", report);
  textDiff(a.step_summary, b.step_summary, "Step Summary", summary);
  diff([...a.logs].sort(compareCodePoints), [...b.logs].sort(compareCodePoints), "logs", logs);
  diff(sortedRequests(a.requests), sortedRequests(b.requests), "requests", reqs);
  diff([...a.sleeps].sort((x, y) => x - y), [...b.sleeps].sort((x, y) => x - y), "sleeps", reqs);
  for (const p of [...news, ...report, ...summary, ...logs, ...reqs]) problems.push(`${name}: ${p}`);

  const kept = Object.values(a.news).reduce((s, v) => s + v.length, 0);
  const input = kept + a.report.dropped;
  rows.push(
    `| ${name} | ${input} → ${kept} | ${a.report.status} | ${mark(news)} | ${mark(report)} | ${mark(summary)} | ${mark(logs)} | ${mark(reqs)} |`,
  );
}

const summaryText = [
  "## 選別の比較（Python 版 / TS 版）",
  "",
  `${problems.length ? "❌" : "✅"} ${pyCases.length} ケース、違い ${problems.length} 件`,
  "",
  ...rows,
  ...(problems.length ? ["", "### 違い", "", ...problems.map((p) => `- ${p}`)] : []),
].join("\n");

console.log(summaryText);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summaryText + "\n");
if (process.env.GITHUB_ACTIONS) {
  // 結果を PR の画面（注釈）からも読めるようにする。1行目にケースごとの結果、以降に違いを 1 件ずつ
  console.log(`::notice title=選別の比較::${rows.slice(2).join(" / ").replaceAll("|", " ")}`);
  for (const p of problems.slice(0, 40)) console.log(`::warning title=選別の違い::${p.replaceAll("\n", " ")}`);
}
process.exit(problems.length ? 1 : 0);
