/**
 * diff_summarize.ts
 * summarize_py.py と summarize_ts.ts が書き出したものを、ケースごと・ファイルごとにバイト単位で比べる。
 *   - HTML、style.css、過去分の JSON、GITHUB_OUTPUT、Step Summary、Claude に送った内容、待ち時間、
 *     書き出したファイルの一覧は完全に一致すること
 *   - 標準出力は、例外のメッセージ（SDK ごとに書き方が違う）の部分だけを伏せてから比べる
 * 一致しないものがあれば終了コード 1 で終わる。GitHub Actions では注釈と Step Summary に結果を出す。
 * 使い方: node compare/diff_summarize.ts <Python 版の出力ディレクトリ> <TS 版の出力ディレクトリ>
 */

import { appendFileSync, existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const [pyDir, tsDir] = process.argv.slice(2);
if (!pyDir || !tsDir) throw new Error("比べる出力ディレクトリを2つ指定してください");

const FILES = [
  "index.html",
  "style.css",
  "archive.html",
  "archive.json",
  "github_output.txt",
  "step_summary.md",
  "requests.json",
  "sleeps.json",
  "files.txt",
  "stdout.txt",
];

/** 例外のメッセージは Python の anthropic と TS の SDK で書き方が違うので伏せる */
function maskMessages(text: string): string {
  return text
    .split("\n")
    .map((line) => line.replace(/^(\[WARN\] .*?失敗: |  \[RETRY\] .*?再試行: |        詳細: ).*$/, "$1…"))
    .join("\n");
}

/** 行の中で最初に違う文字のあたりを切り出す（長い行でも注釈が読めるように） */
function around(line: string | undefined, at: number): string {
  if (line === undefined) return "（行なし）";
  const start = Math.max(0, at - 60);
  return `${start > 0 ? "…" : ""}${line.slice(start, at + 60)}${at + 60 < line.length ? "…" : ""}`;
}

/** 最初に違う行の番号と、その行の両方の中身（違う文字のあたり） */
function firstDifference(a: string, b: string): string {
  const x = a.split("\n");
  const y = b.split("\n");
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if (x[i] === y[i]) continue;
    const p = x[i] ?? "";
    const q = y[i] ?? "";
    let at = 0;
    while (at < p.length && at < q.length && p[at] === q[at]) at++;
    return `${i + 1} 行目 ${at + 1} 文字目: Python=${JSON.stringify(around(x[i], at))} TS=${JSON.stringify(around(y[i], at))}`;
  }
  return "行は同じで、末尾の改行などが違う";
}

const cases = readdirSync(pyDir).sort();
const tsCases = readdirSync(tsDir).sort();
const problems: string[] = [];
if (cases.join("\n") !== tsCases.join("\n")) problems.push(`ケースの並びが違う: Python=[${cases.join(", ")}] TS=[${tsCases.join(", ")}]`);

const rows = ["| ケース | 一致 | 違うファイル |", "|---|---|---|"];
for (const name of cases) {
  const bad: string[] = [];
  for (const file of FILES) {
    const pyPath = join(pyDir, name, file);
    const tsPath = join(tsDir, name, file);
    if (!existsSync(pyPath) || !existsSync(tsPath)) {
      bad.push(file);
      problems.push(`${name}/${file}: ${existsSync(pyPath) ? "TS" : "Python"} 版の出力が無い`);
      continue;
    }
    let a = readFileSync(pyPath);
    let b = readFileSync(tsPath);
    if (file === "stdout.txt") {
      a = Buffer.from(maskMessages(a.toString("utf-8")));
      b = Buffer.from(maskMessages(b.toString("utf-8")));
    }
    if (!a.equals(b)) {
      bad.push(file);
      problems.push(`${name}/${file}: ${firstDifference(a.toString("utf-8"), b.toString("utf-8"))}`);
    }
  }
  rows.push(`| ${name} | ${FILES.length - bad.length} / ${FILES.length} | ${bad.join(", ")} |`);
}

const summary = [
  "## 要約・HTML・過去分の比較（Python 版 / TS 版）",
  "",
  `${problems.length ? "❌" : "✅"} ${cases.length} ケース × ${FILES.length} ファイル、違い ${problems.length} 件`,
  "",
  ...rows,
  ...(problems.length ? ["", "### 違い", "", ...problems.map((p) => `- ${p}`)] : []),
].join("\n");

console.log(summary);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary + "\n");
if (process.env.GITHUB_ACTIONS) {
  // 結果を PR の画面（注釈）からも読めるようにする。1行目に総数、以降に違いを 1 件ずつ
  console.log(`::notice title=要約・HTML・過去分の比較::${rows.slice(2).join(" / ").replaceAll("|", " ")}`);
  for (const p of problems.slice(0, 40)) console.log(`::warning title=要約・HTML・過去分の違い::${p.replaceAll("\n", " ")}`);
}
process.exit(problems.length ? 1 : 0);
