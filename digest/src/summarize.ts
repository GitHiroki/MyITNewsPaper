/**
 * summarize.ts
 * Claude API を使って記事を日本語サマリ化する
 *
 * サマリ生成に失敗してもページ自体は必ず生成する方針。
 * そのかわり失敗の内容を DigestReport にまとめて呼び出し側へ返し、
 * HTML の警告バナー / Slack 通知 / Step Summary で可視化できるようにする。
 * ページの HTML は render.ts が作る。
 */

import Anthropic from "@anthropic-ai/sdk";
import { plainText } from "./format/html_text.ts";
import { parseJson } from "./format/json.ts";
import { formatLiteral, toText } from "./format/literal.ts";
import { NamedError } from "./format/named_error.ts";
import { headChars, trimSpaces } from "./format/text.ts";
import type { ScoredArticle } from "./score.ts";

export const MAX_ATTEMPTS = 3; // 一時的なエラー時の最大試行回数（初回 + リトライ2回）
export const RETRY_BASE_WAIT = 2.0; // 指数バックオフの基準秒数

// サマリ生成はニュース見出しの要約・翻訳という定型タスクなので Haiku で足りる。
// Sonnet に戻したいときは CLAUDE_MODEL で上書きする。
export const MODEL = process.env.CLAUDE_MODEL ?? "claude-haiku-4-5";

export const REQUIRED_KEYS = ["title_ja", "url", "summary"] as const;

/** 掲載する1記事（要約の結果、またはフォールバック） */
export interface DigestItem {
  title_ja: string;
  url: string;
  summary: string;
}

/** 回復不能な API エラー。以降のソースを処理しても無駄なので打ち切る。 */
export class FatalSummaryError extends Error {
  reason: string;
  detail: string;

  constructor(reason: string, detail = "") {
    super(reason);
    this.name = "FatalSummaryError";
    this.reason = reason;
    this.detail = detail;
  }
}

/** Claude API に送る内容（Anthropic SDK の messages.create に渡す引数） */
export interface ClaudeRequest {
  model: string;
  max_tokens: number;
  messages: { role: "user"; content: string }[];
  system: string;
}

/**
 * Claude API を呼ぶクライアント。本番では Anthropic SDK のクライアントを使い、
 * テストやデザインプレビューのスクリプトでは決まった応答を返す偽物に差し替える。
 */
export interface ClaudeClient {
  messages: {
    create(params: ClaudeRequest): PromiseLike<{ content: ReadonlyArray<{ type: string; text?: string }> }>;
  };
}

/** 待ち時間（秒）だけ待つ関数。テストでは待たずに記録だけするものに差し替える */
export type Sleep = (seconds: number) => Promise<void>;

export const realSleep: Sleep = (seconds) => new Promise((resolve) => setTimeout(resolve, seconds * 1000));

/** 要約の処理に外から差し込めるもの */
export interface SummarizeDeps {
  /** Claude のクライアントを返す関数（省略時は ANTHROPIC_API_KEY から作る） */
  getClient?: () => ClaudeClient;
  sleep?: Sleep;
}

let client: ClaudeClient | null = null;

/** Anthropic クライアントを遅延初期化して返す */
export function getClient(): ClaudeClient {
  if (client === null) {
    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey) throw new FatalSummaryError("ANTHROPIC_API_KEY が未設定");
    // SDK 既定の再試行（2回）は残し、その外側で callClaude が最大3回呼ぶ
    client = new Anthropic({ apiKey });
  }
  return client;
}

export const SYSTEM_PROMPT = `あなたは技術ニュースのキュレーターです。
記事タイトルとサマリを受け取り、JSON形式で返してください。

ルール:
- 1記事につき summary を1〜2文で日本語要約
- 英語タイトルは title_ja に日本語意訳
- 専門用語はそのまま使ってOK
- 「〜です」「〜ます」調で統一
- 重要度が低い記事は省いてよい
- 各要素には必ず title_ja / url / summary の3キーをすべて含めること（省略・キー名の変更は不可）
- url は入力で与えられた URL をそのまま使うこと

必ずJSON配列のみを返してください（前置き・コードブロック不要）:
[{"title_ja": "...", "url": "...", "summary": "..."}, ...]`;

// 英語ソースの記事は原文を開くと読むのがしんどいので、要約を厚くして
// 「開かずに済む記事」を増やす（本文はブラウザ翻訳で読む前提。全文翻訳はしない）。
export const ENGLISH_SOURCES: ReadonlySet<string> = new Set([
  "Hacker News",
  "dev.to",
  "The Hacker News",
  "OpenAI Blog",
  "Google Research Blog",
]);

export const ENGLISH_SYSTEM_PROMPT = `あなたは技術ニュースのキュレーターです。
英語の記事タイトルと概要を受け取り、日本語の読者が原文を開かなくても中身をつかめるよう、JSON形式で返してください。

ルール:
- 英語タイトルは title_ja に日本語意訳
- summary は3〜4文の日本語で書く。次の順に含める
  1. 何についての記事か（発表・事件・主張など）
  2. 要点や新しさ（具体的な数値・製品名・手法があれば入れる）
  3. 誰に関係するか・何をすればよいか（影響範囲や対応が分かる場合のみ）
- 書いてよいのは入力のタイトルと概要から読み取れることだけ。推測で話を足さない
- 概要がほとんど無い記事（リンクやポイント数だけなど）は、タイトルから分かる範囲で1〜2文に留める
- 専門用語はそのまま使ってOK
- 「〜です」「〜ます」調で統一
- 重要度が低い記事は省いてよい
- 各要素には必ず title_ja / url / summary の3キーをすべて含めること（省略・キー名の変更は不可）
- url は入力で与えられた URL をそのまま使うこと

必ずJSON配列のみを返してください（前置き・コードブロック不要）:
[{"title_ja": "...", "url": "...", "summary": "..."}, ...]`;

// モデルに渡す概要の上限文字数（HTML を除いたあと。コードポイントで数える）
export const SUMMARY_INPUT_CHARS = 200;
export const ENGLISH_SUMMARY_INPUT_CHARS = 800;

export const GITHUB_TRENDING_SYSTEM_PROMPT = `あなたは技術ニュースのキュレーターです。
GitHub Trendingのリポジトリ情報を受け取り、JSON形式で返してください。

ルール:
- 入力の title（リポジトリ名）は翻訳せず、そのまま title_ja に入れる
- description を自然な日本語に翻訳して summary に入れる
- description が空の場合は summary も空文字にする
- 各要素には必ず title_ja / url / summary の3キーをすべて含めること（title というキーは使わない）
- url は入力で与えられた URL をそのまま使うこと

必ずJSON配列のみを返してください（前置き・コードブロック不要）:
[{"title_ja": "...", "url": "...", "summary": "..."}, ...]`;

/** ページのグループとその中のソース。ここに無いソースはページに載せない */
export const GROUPS: ReadonlyArray<readonly [group: string, sources: readonly string[]]> = [
  ["技術", ["Zenn トレンド", "GitHub Trending", "Hacker News", "dev.to", "gihyo.jp"]],
  ["AI・LLM", ["OpenAI Blog", "Google Research Blog"]],
  ["セキュリティ", ["The Hacker News"]],
  ["国内IT・ビジネス", ["ITmedia", "日経XTECH"]],
];

/** 1ソース分のサマリ生成結果 */
export interface SourceResult {
  source: string;
  items: DigestItem[];
  ok: boolean;
  reason: string;
}

/** ダイジェスト生成全体の結果レポート */
export class DigestReport {
  total_sources = 0;
  ok_sources = 0;
  /** 処理した順のソース名 */
  source_order: string[] = [];
  /** [ソース名, 理由] */
  failures: [source: string, reason: string][] = [];
  /** 致命的エラーで未処理 */
  skipped: string[] = [];
  fatal_reason = "";

  /** ok | degraded | fatal */
  get status(): "ok" | "degraded" | "fatal" {
    if (this.fatal_reason) return "fatal";
    if (this.failures.length || this.skipped.length) return "degraded";
    return "ok";
  }

  /** 通知やバナーに載せる代表的な理由（1行） */
  get reason(): string {
    if (this.fatal_reason) return this.fatal_reason;
    return [...new Set(this.failures.map(([, reason]) => reason))].join(" / ");
  }
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** Python の anthropic パッケージが同じ HTTP ステータスに使う例外の名前（これまでの記録に残っている名前） */
const PY_STATUS_ERROR_NAMES: Record<number, string> = {
  400: "BadRequestError",
  401: "AuthenticationError",
  403: "PermissionDeniedError",
  404: "NotFoundError",
  409: "ConflictError",
  413: "RequestTooLargeError",
  422: "UnprocessableEntityError",
  429: "RateLimitError",
  503: "ServiceUnavailableError",
  504: "DeadlineExceededError",
  529: "OverloadedError",
};

/**
 * 失敗の理由に載せる例外の型名。これまでの記録と同じ名前になるよう、
 * API のエラーは Python の anthropic パッケージの例外名に合わせる。
 */
export function errorTypeName(e: unknown): string {
  if (e instanceof Anthropic.APIConnectionTimeoutError) return "APITimeoutError";
  if (e instanceof Anthropic.APIConnectionError) return "APIConnectionError";
  if (e instanceof Anthropic.APIError && typeof e.status === "number") {
    return PY_STATUS_ERROR_NAMES[e.status] ?? (e.status >= 500 ? "InternalServerError" : "APIStatusError");
  }
  if (e instanceof Error) return e.name;
  return typeof e;
}

/** 回復不能なエラーなら日本語の理由を、そうでなければ null を返す */
export function fatalReason(e: unknown): string | null {
  const msg = errorText(e).toLowerCase();
  if (msg.includes("credit balance")) return "APIクレジット残高不足";
  if (e instanceof Anthropic.AuthenticationError) return "API認証エラー（APIキーが無効）";
  if (e instanceof Anthropic.PermissionDeniedError) return "APIアクセス権限エラー";
  if (e instanceof Anthropic.BadRequestError && (msg.includes("too low") || msg.includes("billing"))) {
    return "APIクレジット残高不足";
  }
  return null;
}

/** リトライで回復しうるエラーか */
export function isTransient(e: unknown): boolean {
  if (e instanceof Anthropic.RateLimitError || e instanceof Anthropic.APIConnectionError) return true;
  if (e instanceof Anthropic.APIError && typeof e.status === "number") return e.status >= 500;
  return false;
}

/** Claude API を呼ぶ。致命的エラーは FatalSummaryError に変換し、一時的エラーはリトライする */
export async function callClaude(system: string, prompt: string, maxTokens: number, deps: SummarizeDeps = {}): Promise<string> {
  const claude = (deps.getClient ?? getClient)();
  const sleep = deps.sleep ?? realSleep;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const message = await claude.messages.create({
        model: MODEL,
        max_tokens: maxTokens,
        messages: [{ role: "user", content: prompt }],
        system,
      });
      // 先頭のブロック（content[0]）の本文を使う。無ければ Python と同じ名前の例外にする
      const block = message.content[0];
      if (block === undefined) throw new NamedError("IndexError", "list index out of range");
      if (typeof block.text !== "string") throw new NamedError("AttributeError", `'${block.type}' block has no attribute 'text'`);
      return trimSpaces(block.text);
    } catch (e) {
      const reason = fatalReason(e);
      if (reason) throw new FatalSummaryError(reason, errorText(e));
      if (isTransient(e) && attempt < MAX_ATTEMPTS) {
        const wait = RETRY_BASE_WAIT * 2 ** (attempt - 1);
        console.log(`  [RETRY] 一時的なエラー（${attempt}/${MAX_ATTEMPTS}）${wait.toFixed(0)}秒後に再試行: ${errorText(e)}`);
        await sleep(wait);
        continue;
      }
      throw e;
    }
  }
  throw new Error("unreachable");
}

/** Claude の応答をパースして必須キーを検証する。不正なら例外を投げる */
export function parseResponse(raw: string): DigestItem[] {
  if (raw.startsWith("```")) raw = raw.split("\n").slice(1).join("\n");
  if (raw.endsWith("```")) raw = raw.split("\n").slice(0, -1).join("\n");

  const data = parseJson(raw);
  if (!Array.isArray(data) || !data.length) throw new NamedError("ValueError", "JSON配列ではないか、要素が空です");

  return data.map((item) => {
    if (!(item instanceof Map)) throw new NamedError("ValueError", "配列要素がオブジェクトではありません");
    const missing = REQUIRED_KEYS.filter((k) => !item.has(k));
    // Python の KeyError は文字列にすると引数の repr になる
    if (missing.length) throw new NamedError("KeyError", formatLiteral(`必須キー欠落: ${missing.join(", ")}`));
    // 値は Python の str() と同じく文字列にする（数値や null が来ても落とさない）
    return { title_ja: toText(item.get("title_ja")!), url: toText(item.get("url")!), summary: toText(item.get("summary")!) };
  });
}

/** サマリなし（タイトルとURLのみ）のフォールバック */
export function fallbackItems(articles: readonly ScoredArticle[], keepSummary = false): DigestItem[] {
  return articles.map((a) => ({
    title_ja: a.title,
    url: a.url,
    summary: keepSummary ? (a.summary ?? "") : "",
  }));
}

/**
 * 1ソース分の記事を Claude API でサマリ化する
 *
 * 致命的エラーは FatalSummaryError として呼び出し側に伝播させる。
 * パース失敗などそのソース固有の問題は、フォールバックした SourceResult として返す。
 */
export async function summarizeSource(sourceName: string, articles: readonly ScoredArticle[], deps: SummarizeDeps = {}): Promise<SourceResult> {
  if (!articles.length) return { source: sourceName, items: [], ok: true, reason: "" };

  // GitHub Trending はdescriptionを日本語に翻訳して使う
  const isTrending = sourceName === "GitHub Trending";

  let prompt: string;
  let system: string;
  let maxTokens: number;
  let label: string;
  if (isTrending) {
    let articlesText = "";
    articles.forEach((a, i) => {
      articlesText += `${i + 1}. title: ${a.title}\n`;
      articlesText += `   description: ${a.summary ?? ""}\n`;
      articlesText += `   URL: ${a.url}\n\n`;
    });
    prompt = `以下のGitHub Trendingリポジトリ情報を翻訳してJSON配列で返してください。\n\n${articlesText}`;
    [system, maxTokens, label] = [GITHUB_TRENDING_SYSTEM_PROMPT, 1000, "翻訳"];
  } else {
    const isEnglish = ENGLISH_SOURCES.has(sourceName);
    const limit = isEnglish ? ENGLISH_SUMMARY_INPUT_CHARS : SUMMARY_INPUT_CHARS;
    let articlesText = "";
    articles.forEach((a, i) => {
      articlesText += `${i + 1}. タイトル: ${a.title}\n`;
      const excerpt = headChars(plainText(a.summary || ""), limit);
      if (excerpt) articlesText += `   概要: ${excerpt}\n`;
      articlesText += `   URL: ${a.url}\n\n`;
    });
    prompt = `以下「${sourceName}」の記事を要約してJSON配列で返してください。\n\n${articlesText}`;
    [system, maxTokens] = isEnglish ? [ENGLISH_SYSTEM_PROMPT, 3000] : [SYSTEM_PROMPT, 1500];
    label = "サマリ生成";
  }

  let raw: string;
  try {
    raw = await callClaude(system, prompt, maxTokens, deps);
  } catch (e) {
    if (e instanceof FatalSummaryError) throw e;
    const reason = `API呼び出し失敗（${errorTypeName(e)}）`;
    console.log(`[WARN] ${sourceName} の${label}失敗: ${errorText(e)}`);
    return { source: sourceName, items: fallbackItems(articles, isTrending), ok: false, reason };
  }

  try {
    return { source: sourceName, items: parseResponse(raw), ok: true, reason: "" };
  } catch (e) {
    const reason = `応答のパース失敗（${errorTypeName(e)}）`;
    console.log(`[WARN] ${sourceName} の応答パース失敗: ${errorText(e)}`);
    return { source: sourceName, items: fallbackItems(articles, isTrending), ok: false, reason };
  }
}

/**
 * 全ソースのサマリを取得して、ソース別の掲載記事と結果レポートを返す
 *
 * サマリ生成に失敗してもフォールバックの記事を返す。
 * 致命的エラーが起きた時点で以降のソースは API を叩かず打ち切る。
 */
export async function summarizeAll(
  allNews: Readonly<Record<string, readonly ScoredArticle[]>>,
  deps: SummarizeDeps = {},
): Promise<{ summarized: Record<string, DigestItem[]>; report: DigestReport }> {
  const report = new DigestReport();
  const summarized: Record<string, DigestItem[]> = {};
  for (const [, groupSources] of GROUPS) {
    for (const sourceName of groupSources) {
      if (!Object.hasOwn(allNews, sourceName)) continue;
      const articles = allNews[sourceName]!;
      report.total_sources += 1;
      report.source_order.push(sourceName);

      // 致命的エラー発生後は API を叩かずフォールバックのみ
      if (report.fatal_reason) {
        summarized[sourceName] = fallbackItems(articles);
        report.skipped.push(sourceName);
        continue;
      }

      console.log(`  サマリ生成中: ${sourceName}`);
      let result: SourceResult;
      try {
        result = await summarizeSource(sourceName, articles, deps);
      } catch (e) {
        if (!(e instanceof FatalSummaryError)) throw e;
        console.log(`[FATAL] ${sourceName} で回復不能なエラー: ${e.reason} — 以降のソースを打ち切ります`);
        if (e.detail) console.log(`        詳細: ${e.detail}`);
        report.fatal_reason = e.reason;
        report.failures.push([sourceName, e.reason]);
        summarized[sourceName] = fallbackItems(articles);
        continue;
      }

      summarized[sourceName] = result.items;
      if (result.ok) report.ok_sources += 1;
      else report.failures.push([sourceName, result.reason]);
    }
  }
  return { summarized, report };
}
