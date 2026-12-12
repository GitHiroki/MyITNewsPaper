/**
 * score.ts
 * Jev（TypeSafe AI の System One）で記事ごとに「この読者が読む価値」をスコア化し、
 * ソースごとに上位だけを残す（score.py の TypeScript 版）。
 *
 * Jev は文章を書かず、状態を読んで score / choice / yes-no を返す判断専用モデル。
 * 要約（Claude）の手前に置いて「何を要約するか」だけを決めさせる。
 *
 * 方針は要約と同じく「失敗してもページは必ず出す」:
 * - TYPESAFE_API_KEY が無い → スコアリングせず、従来どおり先頭から KEEP 件
 * - 個別記事の判定に失敗 → その記事は元の並び順で後ろに回す
 * - 1ソースの全記事が失敗 → そのソースは従来どおり先頭から KEEP 件
 * - スコアが MIN_SCORE 未満の記事は残さない。ただし閾値で全部切れたソースは、
 *   閾値なしと同じくスコア上位から KEEP 件残す
 */

import { appendFileSync, readFileSync } from "node:fs";
import { decodeHTML } from "entities";
import type { Article } from "./fetch_news.ts";

/** 採点を通った記事。スコアは要約後の保存（archive）まで持ち回す。採点しなかったときは無い */
export interface ScoredArticle extends Article {
  jev_score?: number | null;
}

export type ScoredNews = Record<string, ScoredArticle[]>;

/** [スコア, タイトル, URL]。残した記事のみ（ログ・Step Summary 用） */
export type Pick = [score: number | null, title: string, url: string];

export interface ScoreReport {
  status: "disabled" | "ok" | "degraded";
  scored: number;
  failed: number;
  input_tokens: number;
  output_tokens: number;
  picks: Record<string, Pick[]>;
  dropped: number;
  /** 閾値（MIN_SCORE）未満で除外した件数 */
  below_min: number;
  /** 閾値で全部切れたため、閾値なしで上位を残したソース */
  min_fallback: string[];
  /** 途中で打ち切った理由（時間切れ・認証エラー） */
  aborted: string;
}

// ===== Python の組み込み関数と同じ決まりの小道具 =====

/** Python の str.isspace() が真になる文字（str.split() の区切りに使われる） */
const PY_SPACE = "\\t\\n\\x0b\\x0c\\r\\x1c-\\x1f \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
const PY_SPACE_RUN = new RegExp(`[${PY_SPACE}]+`, "u");
/** float() と int() が前後から除く空白（ASCII の \x1c〜\x1f は除かない） */
const PY_NUM_SPACE = "\\t\\n\\x0b\\x0c\\r \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
const PY_NUM_STRIP = new RegExp(`^[${PY_NUM_SPACE}]+|[${PY_NUM_SPACE}]+$`, "gu");

/** Python の str.split()（引数なし）と同じく、空白で区切って空の要素を捨てる */
function pySplit(s: string): string[] {
  return s.split(PY_SPACE_RUN).filter(Boolean);
}

/** Python のスライス s[:n] と同じく、コードポイント単位で先頭 n 文字を取る */
function headChars(s: string, n: number): string {
  const chars = Array.from(s);
  return chars.length <= n ? s : chars.slice(0, n).join("");
}

const PY_DIGITS = "\\d(?:_?\\d)*";
const PY_FLOAT_RE = new RegExp(`^[+-]?(?:${PY_DIGITS}(?:\\.(?:${PY_DIGITS})?)?|\\.${PY_DIGITS})(?:[eE][+-]?${PY_DIGITS})?$`);
const PY_SPECIAL_FLOAT_RE = /^([+-]?)(inf|infinity|nan)$/i;
const PY_INT_RE = new RegExp(`^[+-]?${PY_DIGITS}$`);

/** Python の例外と同じ名前を持つエラー（ログに型名を出すため） */
function pyError(name: string, message = ""): Error {
  const e = new Error(message);
  e.name = name;
  return e;
}

/** Python の float(文字列) と同じく数値に直す。直せなければ ValueError という名前の例外を投げる */
export function parsePyFloat(text: string): number {
  const s = text.replace(PY_NUM_STRIP, "");
  if (PY_FLOAT_RE.test(s)) return Number(s.replaceAll("_", ""));
  const special = s.match(PY_SPECIAL_FLOAT_RE);
  if (special) {
    if (special[2]!.toLowerCase() === "nan") return NaN;
    return special[1] === "-" ? -Infinity : Infinity;
  }
  throw pyError("ValueError", `could not convert string to float: '${text}'`);
}

/** Python の int(文字列) と同じく整数に直す。直せなければ ValueError という名前の例外を投げる */
function parsePyInt(text: string): number {
  const s = text.replace(PY_NUM_STRIP, "");
  if (!PY_INT_RE.test(s)) throw pyError("ValueError", `invalid literal for int() with base 10: '${text}'`);
  return parseInt(s.replaceAll("_", ""), 10);
}

/** double の値を「整数の仮数 × 2 の指数」に分ける（丸めを正確に計算するため） */
function decompose(x: number): { mant: bigint; exp: number } {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, Math.abs(x));
  const bits = view.getBigUint64(0);
  const expBits = Number((bits >> 52n) & 0x7ffn);
  const frac = bits & ((1n << 52n) - 1n);
  return expBits === 0 ? { mant: frac, exp: -1074 } : { mant: frac | (1n << 52n), exp: expBits - 1075 };
}

/**
 * Python の f"{x:.Nf}" と同じ文字列にする。
 * toFixed は真ん中ちょうどの値を大きいほうへ丸め、1e21 以上では指数表記になるため、
 * 二進の値をそのまま 10 進に直して偶数丸めする。
 */
export function formatFixed(x: number, digits: number): string {
  if (Number.isNaN(x)) return "nan";
  if (!Number.isFinite(x)) return x < 0 ? "-inf" : "inf";
  const negative = x < 0 || Object.is(x, -0);
  const { mant, exp } = decompose(x);
  const scaled = mant * 10n ** BigInt(digits);
  let q: bigint;
  if (exp >= 0) {
    q = scaled << BigInt(exp);
  } else {
    const denom = 1n << BigInt(-exp);
    q = scaled / denom;
    const twice = (scaled % denom) * 2n;
    if (twice > denom || (twice === denom && q % 2n === 1n)) q += 1n;
  }
  let s = q.toString();
  if (digits > 0) {
    s = s.padStart(digits + 1, "0");
    s = `${s.slice(0, -digits)}.${s.slice(-digits)}`;
  }
  return (negative ? "-" : "") + s;
}

/** Python の f"{n:,}" と同じく、整数部に 3 桁ごとのカンマを入れる */
export function formatThousands(n: number): string {
  const [intPart, rest] = Number.isInteger(n) ? [BigInt(n).toString(), ""] : splitNumber(String(n));
  const sign = intPart.startsWith("-") ? "-" : "";
  const digits = sign ? intPart.slice(1) : intPart;
  return sign + digits.replace(/\B(?=(\d{3})+$)/g, ",") + rest;
}

function splitNumber(s: string): [string, string] {
  const m = s.match(/^(-?\d+)(.*)$/);
  return m ? [m[1]!, m[2]!] : [s, ""];
}

// ===== 設定 =====

export interface ScoreSettings {
  /** Jev の API の URL */
  url: string;
  /** Jev のモデル名 */
  model: string;
  /** ソースごとに残す記事数 */
  keepPerSource: number;
  /** これ未満のスコアの記事は残さない */
  minScore: number;
  /** 選別全体にかける上限秒数 */
  budgetSec: number;
}

/** 環境変数から設定を読む。score.py と同じく、空文字は既定値に置き換えずにそのまま解釈する */
export function settingsFromEnv(env: NodeJS.ProcessEnv = process.env): ScoreSettings {
  return {
    url: env.JEV_BASE_URL ?? "https://api.typesafe.ai/v1/systemone",
    model: env.JEV_MODEL ?? "jev-latest",
    keepPerSource: parsePyInt(env.KEEP_PER_SOURCE ?? "5"),
    minScore: parsePyFloat(env.JEV_MIN_SCORE ?? "2.0"),
    budgetSec: parsePyFloat(env.JEV_BUDGET_SEC ?? "240"),
  };
}

// score.py と同じく、モジュールを読み込んだときの環境変数で決める
const SETTINGS = settingsFromEnv();

export const JEV_URL = SETTINGS.url;
// 本番で挙動を固定したいときは JEV_MODEL=jev-1.13.0 のようにピン留めする
export const JEV_MODEL = SETTINGS.model;
export const KEEP_PER_SOURCE = SETTINGS.keepPerSource;
// これ未満のスコアの記事は残さない（LEVELS の 2 =「時間があれば」以上）
export const MIN_SCORE = SETTINGS.minScore;
export const MAX_WORKERS = 4;
export const MAX_ATTEMPTS = 3;
export const TIMEOUT_SEC = 30;
// 選別全体にかける上限秒数。Jev が詰まってもジョブの timeout（15分）に食い込ませない。
// 超えた分の記事は「判定失敗」扱いになり、フォールバックで先頭から採用される
export const BUDGET_SEC = SETTINGS.budgetSec;

/** 読者プロフィールのファイル。リポジトリのルートにある */
export const INTERESTS_FILE = new URL("../../interests.md", import.meta.url);

const DEFAULT_PROFILE = "Web系のバックエンドエンジニア。AIエージェントの実践的な活用、開発ツール、設計に関心がある。";

// Score の段階。index（0〜4）がそのままスコアになる
export const LEVELS = [
  "読む価値なし：関心領域と無関係、または宣伝・短信だけ",
  "ほぼ不要：関心領域に少しかかるが、得るものはほとんどない",
  "時間があれば：関心領域の話題だが、目新しさや実用性は普通",
  "読みたい：関心領域で、実務や個人開発にすぐ活かせそう",
  "必読：関心の中心にあり、今日いちばん読むべき記事",
];

export function apiKey(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return env.TYPESAFE_API_KEY || env.JEV_API_KEY || undefined;
}

export function enabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(apiKey(env));
}

function emptyReport(): ScoreReport {
  return {
    status: "disabled",
    scored: 0,
    failed: 0,
    input_tokens: 0,
    output_tokens: 0,
    picks: {},
    dropped: 0,
    below_min: 0,
    min_fallback: [],
    aborted: "",
  };
}

/** 読者プロフィールを読む。読めなければ既定の文を使う */
export function loadProfile(file: URL | string = INTERESTS_FILE): string {
  try {
    // Python のテキストモードと同じく、改行を \n にそろえる
    return readFileSync(file, "utf-8").replace(/\r\n?/g, "\n");
  } catch {
    return DEFAULT_PROFILE;
  }
}

// Python の html.unescape と同じ正規表現（1回の走査で実体参照を文字に戻す）
const CHARREF_RE = /&(#[0-9]+;?|#[xX][0-9a-fA-F]+;?|[^\t\n\f <&#;]{1,32};?)/g;

// html.unescape が数値参照を置き換える表（Windows-1252 の読み替えなど）
const INVALID_CHARREFS: Record<number, string> = {
  0x00: "�", 0x0d: "\r", 0x80: "€", 0x81: "\x81", 0x82: "‚", 0x83: "ƒ", 0x84: "„",
  0x85: "…", 0x86: "†", 0x87: "‡", 0x88: "ˆ", 0x89: "‰", 0x8a: "Š", 0x8b: "‹",
  0x8c: "Œ", 0x8d: "\x8d", 0x8e: "Ž", 0x8f: "\x8f", 0x90: "\x90", 0x91: "‘", 0x92: "’",
  0x93: "“", 0x94: "”", 0x95: "•", 0x96: "–", 0x97: "—", 0x98: "˜", 0x99: "™",
  0x9a: "š", 0x9b: "›", 0x9c: "œ", 0x9d: "\x9d", 0x9e: "ž", 0x9f: "Ÿ",
};

/** html.unescape が空文字にする符号位置（制御文字と非文字）かどうか */
function isInvalidCodepoint(n: number): boolean {
  return (
    (n >= 0x1 && n <= 0x8) ||
    n === 0xb ||
    (n >= 0xe && n <= 0x1f) ||
    (n >= 0x7f && n <= 0x9f) ||
    (n >= 0xfdd0 && n <= 0xfdef) ||
    (n & 0xfffe) === 0xfffe
  );
}

/**
 * Python の html.unescape と同じく実体参照を文字に戻す。
 * 名前付きの参照（セミコロン無しの旧式や最長一致を含む）は entities の decodeHTML に任せ、
 * 数値参照は html.unescape の決まり（制御文字は消す、など）で置き換える。
 */
export function pyUnescape(s: string): string {
  if (!s.includes("&")) return s;
  return s.replace(CHARREF_RE, (whole, ref: string) => {
    if (ref[0] !== "#") return decodeHTML(whole);
    const hex = ref[1] === "x" || ref[1] === "X";
    const digits = ref.slice(hex ? 2 : 1).replace(/;$/, "");
    const big = BigInt(hex ? `0x${digits}` : digits);
    if (big > 0x10ffffn) return "�";
    const n = Number(big);
    if (n in INVALID_CHARREFS) return INVALID_CHARREFS[n]!;
    if (n >= 0xd800 && n <= 0xdfff) return "�";
    if (isInvalidCodepoint(n)) return "";
    return String.fromCodePoint(n);
  });
}

/** RSS の summary に混ざる HTML タグ・実体参照を落として1行にする */
export function plain(text: string): string {
  return pySplit(pyUnescape(text.replace(/<[^>]+>/g, " "))).join(" ");
}

/** Jev に送るリクエストの本文 */
export function buildRequest(article: Article, profile: string, model: string = JEV_MODEL): Record<string, unknown> {
  // 日付や件数の比較は Jev が苦手なので渡さない。意味的な判断だけ任せる
  const state = {
    source: article.source ?? "",
    title: article.title ?? "",
    excerpt: headChars(plain(article.summary || ""), 500),
  };
  return {
    model,
    state,
    questions: {
      value: {
        type: "score",
        instructions: {
          reader_profile: profile,
          question: "`reader_profile` の読者にとって、この記事を朝のダイジェストで読む価値はどのくらいか？",
        },
        criteria: LEVELS,
      },
    },
  };
}

// ===== Jev の呼び出し =====

export interface JevResponse {
  status: number;
  contentType: string;
  body: Uint8Array;
}

/**
 * Jev に POST する関数。テストや比較用のスクリプトでは決まった応答を返すものに差し替える。
 * 通信の失敗と時間切れは例外で知らせる（例外の name が TimeoutError か AbortError なら時間切れとみなす）
 */
export type JevPoster = (url: string, headers: Record<string, string>, body: string, timeoutMs: number) => Promise<JevResponse>;

export const httpPoster: JevPoster = async (url, headers, body, timeoutMs) => {
  const res = await fetch(url, { method: "POST", headers, body, signal: AbortSignal.timeout(timeoutMs) });
  return {
    status: res.status,
    contentType: res.headers.get("content-type") ?? "",
    body: new Uint8Array(await res.arrayBuffer()),
  };
};

/** requests の get_encoding_from_headers と同じく、Content-Type から文字コードを決める */
function encodingFromContentType(contentType: string): string | null {
  if (!contentType) return null;
  const [rawType = "", ...params] = contentType.split(";");
  const type = rawType.trim();
  let charset: string | null = null;
  for (const raw of params) {
    const param = raw.trim();
    const idx = param.indexOf("=");
    if (!param || idx === -1) continue;
    const key = param.slice(0, idx).replace(/^["' ]+|["' ]+$/g, "").toLowerCase();
    if (key === "charset") charset = param.slice(idx + 1).replace(/^["' ]+|["' ]+$/g, "");
  }
  if (charset !== null) return charset.replace(/^['"]+|['"]+$/g, "");
  if (type.includes("text")) return "ISO-8859-1";
  if (type.includes("application/json")) return "utf-8";
  return null;
}

const LATIN1_LABELS = new Set(["iso-8859-1", "iso8859-1", "latin-1", "latin1", "l1", "8859", "cp819", "iso-ir-100"]);
const ASCII_LABELS = new Set(["ascii", "us-ascii", "646"]);

/** requests の Response.text と同じく本文を文字列にする（読めない文字は置き換える） */
export function responseText(res: JevResponse): string {
  if (res.body.length === 0) return "";
  // 文字コードの指定が無いとき、requests は中身から推測する。ここでは UTF-8 とみなす
  const label = (encodingFromContentType(res.contentType) ?? "utf-8").toLowerCase();
  const normalized = label.replaceAll("_", "-");
  // WHATWG の TextDecoder は latin1 や ascii を Windows-1252 として読むため、Python と同じになるよう自前で読む
  if (LATIN1_LABELS.has(normalized)) {
    let s = "";
    for (const b of res.body) s += String.fromCharCode(b);
    return s;
  }
  if (ASCII_LABELS.has(normalized)) {
    let s = "";
    for (const b of res.body) s += b < 0x80 ? String.fromCharCode(b) : "�";
    return s;
  }
  let decoder: TextDecoder;
  try {
    decoder = new TextDecoder(label, { ignoreBOM: true });
  } catch {
    decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  }
  return decoder.decode(res.body);
}

function isDict(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Python の d[key] と同じく、辞書でなければ TypeError、キーが無ければ KeyError という名前の例外を投げる */
function item(v: unknown, key: string): unknown {
  if (!isDict(v)) throw pyError("TypeError");
  if (!Object.hasOwn(v, key)) throw pyError("KeyError", key);
  return v[key];
}

/** Python の float(値) と同じく、JSON の値を数値に直す */
function toPyFloat(v: unknown): number {
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v === "string") return parsePyFloat(v);
  throw pyError("TypeError");
}

/** usage のトークン数。数でなければ 0 とみなす */
function tokenCount(usage: Record<string, unknown>, key: string): number {
  const v = usage[key];
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  return 0;
}

export interface Usage {
  input_tokens: number;
  output_tokens: number;
}

/** Jev の応答から [スコア, 使ったトークン数] を取り出す。読めなければ Python と同じ名前の例外を投げる */
export function parseJevResponse(text: string): [number, Usage] {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw pyError("JSONDecodeError");
  }
  const score = toPyFloat(item(item(item(data, "answers"), "value"), "score"));
  if (!Number.isFinite(score)) throw pyError("ValueError");
  const raw = (data as Record<string, unknown>).usage;
  const usage = isDict(raw) ? raw : {};
  return [score, { input_tokens: tokenCount(usage, "input_tokens"), output_tokens: tokenCount(usage, "output_tokens") }];
}

/** 通信の例外を Python 版のログと同じ型名にする */
function connectionErrorName(e: unknown): string {
  const name = typeof e === "object" && e !== null && "name" in e ? String(e.name) : "";
  if (name === "TimeoutError" || name === "AbortError") return "ReadTimeout";
  if (name === "TypeError" || name === "" || name === "Error") return "ConnectionError";
  return name;
}

/** 期限切れや認証エラーで、残りの記事の判定をまとめて打ち切るためのフラグ */
class Abort {
  readonly deadline: number;
  readonly budgetSec: number;
  readonly clock: () => number;
  reason = "";
  private stopped = false;

  constructor(budgetSec: number, clock: () => number) {
    this.budgetSec = budgetSec;
    this.clock = clock;
    this.deadline = clock() + budgetSec;
  }

  stop(reason: string): void {
    if (!this.stopped) {
      this.reason = reason;
      this.stopped = true;
    }
  }

  check(): boolean {
    if (!this.stopped && this.clock() > this.deadline) {
      this.stop(`時間切れ（${formatFixed(this.budgetSec, 0)}秒）`);
    }
    return this.stopped;
  }
}

interface ScoreContext {
  profile: string;
  key: string;
  abort: Abort;
  settings: ScoreSettings;
  post: JevPoster;
  sleep: (ms: number) => Promise<void>;
}

const NO_USAGE: Usage = { input_tokens: 0, output_tokens: 0 };

/** 1記事を判定して [スコア, 使ったトークン数] を返す。失敗時はスコアが null */
async function scoreOne(article: Article, ctx: ScoreContext): Promise<[number | null, Usage]> {
  const body = JSON.stringify(buildRequest(article, ctx.profile, ctx.settings.model));
  const headers = { Authorization: `Bearer ${ctx.key}`, "Content-Type": "application/json" };

  const title = headChars(article.title ?? "", 40);
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    if (ctx.abort.check()) return [null, NO_USAGE];
    const last = attempt === MAX_ATTEMPTS;
    let res: JevResponse;
    let text: string;
    try {
      res = await ctx.post(ctx.settings.url, headers, body, TIMEOUT_SEC * 1000);
      text = responseText(res);
    } catch (e) {
      if (!last) {
        await ctx.sleep(2000 * 2 ** (attempt - 1));
        continue;
      }
      console.log(`  [WARN] Jev 通信失敗: ${title} — ${connectionErrorName(e)}`);
      return [null, NO_USAGE];
    }

    // 混雑・一時障害はバックオフして再試行
    if ((res.status === 429 || res.status === 529 || res.status >= 500) && !last) {
      await ctx.sleep(2000 * 2 ** (attempt - 1));
      continue;
    }
    // 401/422 などはリトライしても直らない
    if (res.status !== 200) {
      console.log(`  [WARN] Jev 判定失敗: ${title} — HTTP ${res.status}: ${headChars(text, 200)}`);
      // キーの誤りは全記事で同じ結果になるので、残りは呼ばずに打ち切る
      if (res.status === 401 || res.status === 403) ctx.abort.stop(`認証エラー（HTTP ${res.status}）`);
      return [null, NO_USAGE];
    }
    try {
      return parseJevResponse(text);
    } catch (e) {
      console.log(`  [WARN] Jev 応答のパース失敗: ${title} — ${(e as Error).name}: ${headChars(text, 200)}`);
      return [null, NO_USAGE];
    }
  }
  return [null, NO_USAGE];
}

export interface RankOptions {
  /** Jev に POST する関数（既定は fetch で本物の API を呼ぶ） */
  post?: JevPoster;
  /** 再試行の前に待つ関数（ミリ秒） */
  sleep?: (ms: number) => Promise<void>;
  /** 経過時間を測る時計（秒、単調増加） */
  clock?: () => number;
  /** API キーを読む環境変数（既定は process.env） */
  env?: NodeJS.ProcessEnv;
  /** モジュールを読み込んだときの設定から差し替える項目 */
  settings?: Partial<ScoreSettings>;
  /** 読者プロフィール（既定は interests.md を読む） */
  profile?: string;
}

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const realClock = () => performance.now() / 1000;

function countArticles(news: Record<string, unknown[]>): number {
  return Object.values(news).reduce((sum, arts) => sum + arts.length, 0);
}

/** ソースごとに Jev スコア順に並べ替え、MIN_SCORE 以上の上位 KEEP_PER_SOURCE 件だけ残す */
export async function rankAndTrim(
  allNews: Record<string, Article[]>,
  options: RankOptions = {},
): Promise<{ news: ScoredNews; report: ScoreReport }> {
  const settings: ScoreSettings = { ...SETTINGS, ...options.settings };
  const keep = settings.keepPerSource;
  const report = emptyReport();
  const key = apiKey(options.env);

  if (!key) {
    const trimmed: ScoredNews = {};
    for (const [name, arts] of Object.entries(allNews)) trimmed[name] = arts.slice(0, keep);
    report.dropped = countArticles(allNews) - countArticles(trimmed);
    return { news: trimmed, report };
  }

  const profile = options.profile ?? loadProfile();
  const jobs: [name: string, index: number, article: Article][] = [];
  for (const [name, arts] of Object.entries(allNews)) arts.forEach((a, i) => jobs.push([name, i, a]));
  const ctx: ScoreContext = {
    profile,
    key,
    abort: new Abort(settings.budgetSec, options.clock ?? realClock),
    settings,
    post: options.post ?? httpPoster,
    sleep: options.sleep ?? realSleep,
  };

  // 同時に投げるのは MAX_WORKERS 件まで。空いたものから順に次の記事を取る
  const results: [number | null, Usage][] = new Array(jobs.length);
  let next = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const j = next++;
      results[j] = await scoreOne(jobs[j]![2], ctx);
    }
  };
  await Promise.all(Array.from({ length: Math.min(MAX_WORKERS, jobs.length) }, worker));
  if (ctx.abort.reason) {
    report.aborted = ctx.abort.reason;
    console.log(`  [WARN] Jev の判定を打ち切りました: ${ctx.abort.reason}`);
  }

  const scores = new Map<string, (number | null)[]>();
  jobs.forEach(([name, i], j) => {
    const [score, usage] = results[j]!;
    if (!scores.has(name)) scores.set(name, []);
    scores.get(name)![i] = score;
    if (score === null) {
      report.failed += 1;
    } else {
      report.scored += 1;
      report.input_tokens += usage.input_tokens;
      report.output_tokens += usage.output_tokens;
    }
  });

  const trimmed: ScoredNews = {};
  for (const [name, arts] of Object.entries(allNews)) {
    const list = scores.get(name) ?? [];
    const scoreOf = (i: number): number | null => list[i] ?? null;
    const indexed: [number, Article][] = arts.map((a, i) => [i, a]);
    let ranked = indexed;
    // 全滅したソースは従来どおり
    if (!indexed.every(([i]) => scoreOf(i) === null)) {
      // スコア降順。判定失敗は後ろへ、同点は元の並び順
      ranked = [...indexed].sort(([i], [k]) => {
        const a = scoreOf(i);
        const b = scoreOf(k);
        if ((a === null) !== (b === null)) return a === null ? 1 : -1;
        const diff = (b ?? 0) - (a ?? 0);
        return diff !== 0 ? diff : i - k;
      });
      // 閾値未満を落とす。判定失敗（null）は閾値では落とさず、後ろに回したまま
      const belowMin = ([i]: [number, Article]): boolean => {
        const sc = scoreOf(i);
        return sc !== null && sc < settings.minScore;
      };
      if (indexed.some((p) => scoreOf(p[0]) !== null && !belowMin(p))) {
        report.below_min += ranked.slice(0, keep).filter(belowMin).length;
        ranked = ranked.filter((p) => !belowMin(p));
      } else {
        report.min_fallback.push(name); // 閾値で全部切れたので、閾値なしで上位を残す
      }
    }
    const kept = ranked.slice(0, keep);
    // スコアは記事データに載せて、要約後の保存（archive）まで持ち回す
    trimmed[name] = kept.map(([i, a]) => ({ ...a, jev_score: scoreOf(i) }));
    report.picks[name] = kept.map(([i, a]): Pick => [scoreOf(i), a.title ?? "", a.url ?? ""]);
    report.dropped += arts.length - kept.length;
  }

  report.status = report.failed === 0 ? "ok" : "degraded";
  return { news: trimmed, report };
}

// ===== Step Summary =====

/** 表のセルに入れる Markdown リンク。表や リンク記法を壊す文字を逃がす */
export function mdLink(title: string, url: string): string {
  const text = title.replaceAll("|", "/").replaceAll("[", "［").replaceAll("]", "］");
  if (!url.startsWith("http://") && !url.startsWith("https://")) return text;
  const escaped = url.replaceAll(" ", "%20").replaceAll("(", "%28").replaceAll(")", "%29").replaceAll("|", "%7C");
  return `[${text}](${escaped})`;
}

/** Step Summary に追記する Markdown（末尾の改行まで含む） */
export function stepSummaryMarkdown(report: ScoreReport, settings: Partial<ScoreSettings> = {}): string {
  const { minScore, keepPerSource } = { ...SETTINGS, ...settings };
  const lines = ["", "## 🧭 Jev 記事選別", ""];
  if (report.status === "disabled") {
    lines.push("TYPESAFE_API_KEY が未設定のため、スコアリングせず先頭から採用しました。");
  } else {
    const icon = report.status === "ok" ? "✅" : "⚠️";
    lines.push(
      `${icon} 判定 ${report.scored} 件 / 失敗 ${report.failed} 件 / 除外 ${report.dropped} 件` +
        `（tokens: in ${formatThousands(report.input_tokens)} / out ${formatThousands(report.output_tokens)}）`,
      "",
      `閾値 ${formatFixed(minScore, 2)} 未満で除外：${report.below_min} 件` + "（閾値がなければ上位 KEEP 件に入っていた記事）",
    );
    if (report.min_fallback.length) {
      lines.push(`閾値で全部切れたため、スコア上位 ${keepPerSource} 件を残したソース：` + report.min_fallback.join("、"));
    }
    if (report.aborted) {
      lines.push("", `途中で打ち切り：${report.aborted}。未判定の記事は元の並び順で扱いました。`);
    }
    lines.push("", "| ソース | スコア | 採用した記事 |", "|---|---|---|");
    for (const [name, picks] of Object.entries(report.picks)) {
      for (const [score, title, url] of picks) {
        const s = score === null ? "—" : formatFixed(score, 2);
        lines.push(`| ${name} | ${s} | ${mdLink(title, url)} |`);
      }
    }
  }
  return lines.join("\n") + "\n";
}

/** Actions の画面に Jev の選別結果を出す（閾値やプロフィール調整用） */
export function writeStepSummary(
  report: ScoreReport,
  options: { env?: NodeJS.ProcessEnv; settings?: Partial<ScoreSettings> } = {},
): void {
  const path = (options.env ?? process.env).GITHUB_STEP_SUMMARY;
  if (!path) return;
  appendFileSync(path, stepSummaryMarkdown(report, options.settings), "utf-8");
}

/** Python の print が float を出すときの形にする（スモークテストの表示用） */
function pyRepr(x: number | null): string {
  if (x === null) return "None";
  if (Number.isInteger(x) && Math.abs(x) < 1e16) return `${x}.0`;
  return String(x);
}

// node src/score.ts で直接動かしたときのスモークテスト：
// 各ソースの先頭2件だけ実際に採点して、生のスコアを表示する
//   TYPESAFE_API_KEY=... node src/score.ts
if (import.meta.main) {
  if (!enabled()) {
    console.error("TYPESAFE_API_KEY（または JEV_API_KEY）を設定してください");
    process.exit(1);
  }
  const { fetchAllNews } = await import("./fetch_news.ts");
  const sample: Record<string, Article[]> = {};
  for (const [name, arts] of Object.entries(await fetchAllNews())) sample[name] = arts.slice(0, 2);
  const { report: rep } = await rankAndTrim(sample);
  console.log(
    `status=${rep.status} scored=${rep.scored} failed=${rep.failed} ` +
      `tokens in=${rep.input_tokens} out=${rep.output_tokens} ${rep.aborted}`,
  );
  for (const [name, picks] of Object.entries(rep.picks)) {
    for (const [sc, t] of picks) {
      const flag = sc === null || (sc >= 0 && sc <= 4) ? "" : "  ← 0〜4 の範囲外";
      console.log(`  [${name}] ${pyRepr(sc)} ${headChars(t, 60)}${flag}`);
    }
  }
}
