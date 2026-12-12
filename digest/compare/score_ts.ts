/**
 * score_ts.ts
 * score_fixture.json の入力を TS 版の選別（src/score.ts）に通し、結果を JSON で書き出す。
 * Jev への POST は記事タイトルごとに決まった応答を返す関数に、待ち時間は何もしない関数に差し替える。
 * score.ts は読み込んだときに環境変数を読むので、ケースごとに環境変数を設定してから別のモジュールとして読み込む。
 * 使い方: node compare/score_ts.ts <score_fixture.json> <出力 JSON>
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Article } from "../src/fetch_news.ts";
import type { JevPoster } from "../src/score.ts";

interface MockEntry {
  status?: number;
  content_type?: string;
  body?: string;
  error?: "connection" | "timeout";
}

interface Fixture {
  inputs: Record<string, Record<string, Article[]>>;
  mock: Record<string, MockEntry[]>;
  cases: { name: string; input: string; env: Record<string, string> }[];
}

const [fixtureFile, out] = process.argv.slice(2);
if (!fixtureFile || !out) throw new Error("score_fixture.json と出力ファイルを指定してください");
const fixture = JSON.parse(readFileSync(fixtureFile, "utf-8")) as Fixture;

// 比較に関わる環境変数。ケースごとに一度消してから設定する
const ENV_KEYS = [
  "TYPESAFE_API_KEY",
  "JEV_API_KEY",
  "JEV_BASE_URL",
  "JEV_MODEL",
  "KEEP_PER_SOURCE",
  "JEV_MIN_SCORE",
  "JEV_BUDGET_SEC",
  "GITHUB_STEP_SUMMARY",
];

function namedError(name: string): Error {
  const e = new Error("mock");
  e.name = name;
  return e;
}

const tmp = mkdtempSync(join(tmpdir(), "score-ts-"));
const result: Record<string, unknown> = {};

for (const [n, c] of fixture.cases.entries()) {
  for (const k of ENV_KEYS) delete process.env[k];
  Object.assign(process.env, c.env);
  const summaryPath = join(tmp, `${n}.md`);
  writeFileSync(summaryPath, "");
  process.env.GITHUB_STEP_SUMMARY = summaryPath;

  // クエリを変えると別のモジュールとして読み込まれ、その時点の環境変数で定数が決まる
  const score = (await import(`../src/score.ts?case=${n}`)) as typeof import("../src/score.ts");

  const logs: string[] = [];
  const calls = new Map<string, number>();
  const requests: unknown[] = [];
  const sleeps: number[] = [];

  const post: JevPoster = async (url, headers, body, timeoutMs) => {
    const json = JSON.parse(body) as { state: { title: string } };
    const title = json.state.title;
    const count = calls.get(title) ?? 0;
    calls.set(title, count + 1);
    requests.push({ title, attempt: count + 1, url, headers, timeout: timeoutMs / 1000, body: json });
    const seq = fixture.mock[title];
    if (!seq) throw new Error(`mock にない記事: ${title}`);
    const entry = seq[Math.min(count, seq.length - 1)]!;
    if (entry.error === "connection") throw new TypeError("fetch failed");
    if (entry.error === "timeout") throw namedError("TimeoutError");
    return {
      status: entry.status!,
      contentType: entry.content_type ?? "application/json",
      body: new TextEncoder().encode(entry.body ?? ""),
    };
  };

  const realLog = console.log;
  console.log = (...args: unknown[]) => {
    logs.push(args.map(String).join(" "));
  };
  let ranked: Awaited<ReturnType<typeof score.rankAndTrim>>;
  try {
    ranked = await score.rankAndTrim(fixture.inputs[c.input]!, {
      post,
      sleep: async (ms) => {
        sleeps.push(ms / 1000);
      },
    });
  } finally {
    console.log = realLog;
  }
  score.writeStepSummary(ranked.report);

  result[c.name] = {
    news: ranked.news,
    report: ranked.report,
    step_summary: readFileSync(summaryPath, "utf-8"),
    logs,
    requests,
    sleeps,
  };
}

rmSync(tmp, { recursive: true, force: true });
writeFileSync(out, JSON.stringify(result, null, 2));
