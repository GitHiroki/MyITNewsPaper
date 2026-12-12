/**
 * summarize_ts.ts
 * 決まった入力（fixtures/summarize_input.json）を TS 版の runDigest に通し、書き出したものをケースごとに保存する。
 * Claude API は呼ばない。ケースに書いた応答を返す偽のクライアントを渡す。
 * ニュースの取得・Jev の選別・現在時刻・待ち時間も差し替える。出力の形は summarize_py.py と同じ。
 * 使い方: node compare/summarize_ts.ts <入力 JSON> <出力ディレクトリ>
 */

import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { format } from "node:util";
import Anthropic from "@anthropic-ai/sdk";
import type { News } from "../src/fetch_news.ts";
import type { ScoreReport } from "../src/score.ts";
import type { ClaudeClient, ClaudeRequest } from "../src/summarize.ts";

const [fixturePath, outRoot] = process.argv.slice(2);
if (!fixturePath || !outRoot) throw new Error("入力 JSON と出力ディレクトリを指定してください");

// 実行環境の設定で結果が変わらないように、読み込む前に消しておく（Python 側も同じ）
for (const name of ["ANTHROPIC_API_KEY", "CLAUDE_MODEL", "JEV_MODEL", "JEV_MIN_SCORE", "TYPESAFE_API_KEY", "JEV_API_KEY", "GITHUB_OUTPUT", "GITHUB_STEP_SUMMARY"]) {
  delete process.env[name];
}
const { runDigest } = await import("../src/main.ts");
const { pyJsonDumps } = await import("../src/pyformat.ts");
const { jstDate } = await import("../src/render.ts");

type Entry = { text: string } | { error: string; message: string } | { content: [] };

interface Case {
  name: string;
  now?: string;
  no_api_key?: boolean;
  score_enabled: boolean;
  score_report: ScoreReport;
  responses?: Record<string, Entry[]>;
}

const fixture = JSON.parse(readFileSync(fixturePath, "utf-8")) as { now: string; news: News; cases: Case[] };

const ERROR_STATUS: Record<string, number> = { bad_request: 400, auth: 401, permission: 403, not_found: 404, rate_limit: 429, server: 500 };

/** ケースに書いたエラーを、Anthropic SDK が投げるのと同じ型の例外にする */
function makeError(kind: string, message: string): Error {
  if (kind === "connection") return new Anthropic.APIConnectionError({ message });
  const status = ERROR_STATUS[kind];
  if (status === undefined) throw new Error(`知らないエラーの種類: ${kind}`);
  return Anthropic.APIError.generate(status, { type: "error", error: { type: "api_error", message } }, undefined, new Headers());
}

/** プロンプトからどのソースの呼び出しかを読み取る */
function sourceOf(prompt: string): string {
  if (prompt.startsWith("以下のGitHub Trendingリポジトリ情報")) return "GitHub Trending";
  return prompt.split("「")[1]!.split("」")[0]!;
}

function fakeClient(responses: Record<string, Entry[]>, log: ClaudeRequest[]): ClaudeClient {
  const queues = new Map(Object.entries(responses).map(([k, v]) => [k, [...v]]));
  return {
    messages: {
      async create(params) {
        log.push({ model: params.model, max_tokens: params.max_tokens, system: params.system, messages: params.messages });
        const source = sourceOf(params.messages[0]!.content);
        const entry = queues.get(source)?.shift();
        if (!entry) throw new Error(`応答が用意されていません: ${source}`);
        if ("error" in entry) throw makeError(entry.error, entry.message);
        if ("content" in entry) return { content: entry.content };
        return { content: [{ type: "text", text: entry.text }] };
      },
    },
  };
}

function listFiles(dir: string): string[] {
  return (readdirSync(dir, { recursive: true, withFileTypes: true }) as import("node:fs").Dirent[])
    .filter((d) => d.isFile())
    .map((d) => join(d.parentPath, d.name).slice(dir.length + 1))
    .sort();
}

const realCwd = process.cwd();
const realLog = console.log;

for (const c of fixture.cases) {
  const outDir = join(outRoot, c.name);
  mkdirSync(outDir, { recursive: true });
  const work = mkdtempSync(join(tmpdir(), `ts-${c.name}-`));
  const requests: ClaudeRequest[] = [];
  const sleeps: number[] = [];
  const now = new Date(c.now ?? fixture.now);
  const client = fakeClient(c.responses ?? {}, requests);

  process.env.GITHUB_OUTPUT = join(work, "github_output.txt");
  process.env.GITHUB_STEP_SUMMARY = join(work, "step_summary.md");
  process.chdir(work);
  let stdout = "";
  console.log = (...args: unknown[]) => {
    stdout += format(...args) + "\n";
  };
  try {
    await runDigest({
      now,
      fetchNews: async () => structuredClone(fixture.news),
      rankAndTrim: async (news) => ({ news, report: c.score_report }),
      scoreEnabled: () => c.score_enabled,
      writeScoreSummary: () => {},
      // API キーが無いケースは、本番と同じ getClient（環境変数から作る）を使う
      getClient: c.no_api_key ? undefined : () => client,
      sleep: async (seconds) => {
        sleeps.push(seconds);
      },
    });
  } finally {
    console.log = realLog;
    process.chdir(realCwd);
  }

  const files = listFiles(work);
  const date = jstDate(now);
  const copies: Record<string, string> = {
    "index.html": "public/index.html",
    "style.css": "public/style.css",
    "archive.html": `archive/${date}.html`,
    "archive.json": `archive/${date}.json`,
    "github_output.txt": "github_output.txt",
    "step_summary.md": "step_summary.md",
  };
  for (const [dest, src] of Object.entries(copies)) copyFileSync(join(work, src), join(outDir, dest));
  rmSync(work, { recursive: true, force: true });

  const outputs: Record<string, string> = {
    "files.txt": files.join("\n") + "\n",
    "requests.json": pyJsonDumps(requests as unknown as Parameters<typeof pyJsonDumps>[0]) + "\n",
    "sleeps.json": pyJsonDumps({ sleeps }, new Set(["sleeps"])) + "\n",
    "stdout.txt": stdout,
  };
  for (const [dest, text] of Object.entries(outputs)) writeFileSync(join(outDir, dest), text, "utf-8");
  console.log(`${c.name}: ${requests.length} 回呼び出し`);
}
