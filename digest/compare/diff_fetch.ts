/**
 * diff_fetch.ts
 * Python 版と TS 版の取得結果（JSON）を比べる。
 *   - ソースの並び、件数、source / title / url / published は完全に一致すること
 *   - summary は HTML 込みの生テキストなので、後段（score / summarize）と同じく
 *     タグと実体参照を落とした先頭 800 文字が一致すればよいとする。生のままの一致数も出す
 * 一致しないものがあれば終了コード 1 で終わる。GitHub Actions では注釈と Step Summary に結果を出す。
 * 使い方: node compare/diff_fetch.ts <Python 版の JSON> <TS 版の JSON>
 */

import { appendFileSync, readFileSync } from "node:fs";
import { decodeHTML } from "entities";
import type { News } from "../src/fetch_news.ts";

const [pyFile, tsFile] = process.argv.slice(2);
if (!pyFile || !tsFile) throw new Error("比べる JSON を2つ指定してください");
const py = JSON.parse(readFileSync(pyFile, "utf-8")) as News;
const ts = JSON.parse(readFileSync(tsFile, "utf-8")) as News;

// summarize.py / score.py の _plain と同じ（タグを空白にし、実体参照を戻し、空白をまとめる）
function plain(text: string): string {
  return decodeHTML(text.replace(/<[^>]+>/g, " ")).split(/\s+/).filter(Boolean).join(" ");
}
/** 生の HTML で最初に食い違う位置の前後を返す */
function rawAround(a: string, b: string): { py: string; ts: string } {
  const ca = [...a];
  const cb = [...b];
  let at = 0;
  while (at < ca.length && at < cb.length && ca[at] === cb[at]) at++;
  const from = Math.max(0, at - 60);
  return { py: ca.slice(from, at + 120).join(""), ts: cb.slice(from, at + 120).join("") };
}

function head(s: string, n: number): string {
  return Array.from(s).slice(0, n).join("");
}

const problems: string[] = [];
const rows: string[] = ["| ソース | 件数 (Py / TS) | 項目の一致 | summary 生の一致 | summary 本文の一致 |", "|---|---|---|---|---|"];

const pySources = Object.keys(py);
const tsSources = Object.keys(ts);
if (pySources.join("\n") !== tsSources.join("\n")) {
  problems.push(`ソースの並びが違う: Python=[${pySources.join(", ")}] TS=[${tsSources.join(", ")}]`);
}

for (const source of [...new Set([...pySources, ...tsSources])]) {
  const a = py[source] ?? [];
  const b = ts[source] ?? [];
  if (a.length !== b.length) problems.push(`${source}: 件数が違う（Python ${a.length} / TS ${b.length}）`);
  let fieldsOk = 0;
  let rawOk = 0;
  let plainOk = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const x = a[i]!;
    const y = b[i]!;
    const bad = (["source", "title", "url", "published"] as const).filter((k) => x[k] !== y[k]);
    if (bad.length) {
      for (const k of bad) problems.push(`${source} #${i + 1} ${k}: Python=${JSON.stringify(x[k])} TS=${JSON.stringify(y[k])}`);
    } else {
      fieldsOk++;
    }
    if (x.summary === y.summary) rawOk++;
    const px = head(plain(x.summary), 800);
    const pt = head(plain(y.summary), 800);
    if (px === pt) {
      plainOk++;
    } else {
      // 違いが後ろのほうにあっても見えるように、最初に食い違う位置の前後を出す
      const cx = [...px];
      const ct = [...pt];
      let at = 0;
      while (at < cx.length && at < ct.length && cx[at] === ct[at]) at++;
      const from = Math.max(0, at - 40);
      const around = (cs: string[]) => cs.slice(from, at + 80).join("");
      problems.push(
        `${source} #${i + 1} summary（${at} 文字目から違う）: Python=${JSON.stringify(around(cx))} TS=${JSON.stringify(around(ct))}` +
          ` 生の HTML: Python=${JSON.stringify(rawAround(x.summary, y.summary).py)} TS=${JSON.stringify(rawAround(x.summary, y.summary).ts)}`,
      );
    }
  }
  rows.push(`| ${source} | ${a.length} / ${b.length} | ${fieldsOk} / ${n} | ${rawOk} / ${n} | ${plainOk} / ${n} |`);
}

const total = Object.values(py).reduce((s, v) => s + v.length, 0);
const summary = [
  "## 取得の比較（Python 版 / TS 版）",
  "",
  `${problems.length ? "❌" : "✅"} ${pySources.length} ソース / ${total} 記事、違い ${problems.length} 件`,
  "",
  ...rows,
  ...(problems.length ? ["", "### 違い", "", ...problems.map((p) => `- ${p}`)] : []),
].join("\n");

console.log(summary);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary + "\n");
if (process.env.GITHUB_ACTIONS) {
  // 結果を PR の画面（注釈）からも読めるようにする。1行目に総数、以降に違いを 1 件ずつ
  console.log(`::notice title=取得の比較::${rows.slice(2).join(" / ").replaceAll("|", " ")}`);
  for (const p of problems.slice(0, 40)) console.log(`::warning title=取得の違い::${p.replaceAll("\n", " ")}`);
}
process.exit(problems.length ? 1 : 0);
