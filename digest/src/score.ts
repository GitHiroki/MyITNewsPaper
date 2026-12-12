/**
 * score.ts
 * Jev（TypeSafe AI の System One）で記事ごとに「この読者が読む価値」をスコア化し、
 * ソースごとに上位だけを残す。
 *
 * この版は型と定数だけを先に決めたもの。処理の中身は #50 で書く。
 */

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

export const JEV_URL = process.env.JEV_BASE_URL || "https://api.typesafe.ai/v1/systemone";
// 本番で挙動を固定したいときは JEV_MODEL=jev-1.13.0 のようにピン留めする
export const JEV_MODEL = process.env.JEV_MODEL || "jev-latest";
export const KEEP_PER_SOURCE = parseInt(process.env.KEEP_PER_SOURCE || "5", 10);
// これ未満のスコアの記事は残さない（LEVELS の 2 =「時間があれば」以上）
export const MIN_SCORE = parseFloat(process.env.JEV_MIN_SCORE || "2.0");

export function apiKey(): string | undefined {
  return process.env.TYPESAFE_API_KEY || process.env.JEV_API_KEY || undefined;
}

export function enabled(): boolean {
  return Boolean(apiKey());
}

/** ソースごとに Jev スコア順に並べ替え、MIN_SCORE 以上の上位 KEEP_PER_SOURCE 件だけ残す */
export async function rankAndTrim(_allNews: Record<string, Article[]>): Promise<{ news: ScoredNews; report: ScoreReport }> {
  throw new Error("rankAndTrim は #50 で書く");
}

/** Actions の画面に Jev の選別結果を出す */
export function writeStepSummary(_report: ScoreReport): void {
  throw new Error("writeStepSummary は #50 で書く");
}
