/**
 * render.ts
 * ソース別の掲載記事から1日分の HTML ページを作る
 *
 * ページの HTML と CSS はリポジトリの templates/ に置いている。
 * テンプレートの書き方は {{name}} の差し込みだけにしてある。
 */

import { readFileSync } from "node:fs";
import { escapeHtml } from "./format/html_text.ts";
import { formatLiteral } from "./format/literal.ts";
import { type DigestItem, DigestReport, GROUPS, type SummarizeDeps, summarizeAll } from "./summarize.ts";
import type { ScoredArticle } from "./score.ts";

/** templates/ の場所（このファイルから見てリポジトリのルート直下） */
export const TEMPLATE_DIR = new URL("../../templates/", import.meta.url);

// Unicode の文字・数字と _ からなる名前を拾う（日本語の名前も拾える）
const PLACEHOLDER = /\{\{([\p{L}\p{N}_]+)\}\}/gu;

const templateCache = new Map<string, string>();

/** templates/ のファイルを読む（末尾の改行は1つだけ落とす） */
export function template(name: string): string {
  let text = templateCache.get(name);
  if (text === undefined) {
    text = readFileSync(new URL(name, TEMPLATE_DIR), "utf-8");
    if (text.endsWith("\n")) text = text.slice(0, -1);
    templateCache.set(name, text);
  }
  return text;
}

/**
 * テンプレートの {{name}} に値を差し込む
 *
 * 値はそのまま入る（エスケープはしない）。差し込んだ値の中の {{...}} は展開しない。
 * テンプレートにある名前の渡し忘れと、テンプレートに無い名前は、どちらもエラーにする。
 */
export function renderTemplate(name: string, values: Record<string, string | number>): string {
  const text = template(name);
  const used = new Set(Array.from(text.matchAll(PLACEHOLDER), (m) => m[1]!));
  const given = Object.keys(values);
  const missing = [...used].filter((k) => !given.includes(k)).sort();
  const extra = given.filter((k) => !used.has(k)).sort();
  if (missing.length || extra.length) {
    throw new Error(`${name}: 渡し忘れ ${formatLiteral(missing)} / 余分 ${formatLiteral(extra)}`);
  }
  return text.replace(PLACEHOLDER, (_, key: string) => String(values[key]));
}

/** 入れ子のテンプレートを差し込むときに字下げをそろえる（見た目には影響しない） */
export function indent(text: string, spaces: number): string {
  const pad = " ".repeat(spaces);
  return text
    .split("\n")
    .map((line) => (line ? pad + line : line))
    .join("\n");
}

/** 今日のページに埋め込み、過去分の一覧ページ（Worker）には public/style.css として配るスタイル */
export const STYLE = template("style.css") + "\n";

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

/** 日時を日本時間の年・月・日・時・分・秒（ゼロ埋めした文字列）に分ける */
export function jstParts(now: Date): { y: string; mo: string; d: string; h: string; mi: string; s: string } {
  const j = new Date(now.getTime() + JST_OFFSET_MS);
  const pad = (n: number): string => String(n).padStart(2, "0");
  return {
    y: String(j.getUTCFullYear()).padStart(4, "0"),
    mo: pad(j.getUTCMonth() + 1),
    d: pad(j.getUTCDate()),
    h: pad(j.getUTCHours()),
    mi: pad(j.getUTCMinutes()),
    s: pad(j.getUTCSeconds()),
  };
}

/** 日本時間の日付を YYYY-MM-DD で返す */
export function jstDate(now: Date): string {
  const p = jstParts(now);
  return `${p.y}-${p.mo}-${p.d}`;
}

/** 日本時間の日時を 2026-12-12T06:37:00+09:00 の形（秒まで）で返す */
export function jstIsoSeconds(now: Date): string {
  const p = jstParts(now);
  return `${p.y}-${p.mo}-${p.d}T${p.h}:${p.mi}:${p.s}+09:00`;
}

/** 劣化時に HTML 先頭へ出す警告バナー */
export function bannerHtml(report: DigestReport): string {
  if (report.status === "ok") return "";
  const headline =
    report.status === "fatal" ? "本日は AI 要約を生成できませんでした" : "本日は一部のソースで AI 要約を生成できませんでした";
  const reason = escapeHtml(report.reason || "原因不明");
  const counts = `要約成功 ${report.ok_sources} / ${report.total_sources} ソース`;
  return renderTemplate("banner.html", { headline, reason, counts });
}

/** ソース別の掲載記事から1日分のHTMLページを作る */
export function renderHtml(summarized: Readonly<Record<string, readonly DigestItem[]>>, report: DigestReport, now: Date = new Date()): string {
  const p = jstParts(now);
  const today = `${p.y}年${p.mo}月${p.d}日`;
  const todayIso = `${p.y}-${p.mo}-${p.d}`;

  const banner = bannerHtml(report);

  let totalItems = 0;
  const sections: string[] = [];
  const navItems: string[] = [];
  GROUPS.forEach(([groupName, sourceNames], i) => {
    const cards: string[] = [];
    let groupItems = 0;
    for (const sourceName of sourceNames) {
      const items = Object.hasOwn(summarized, sourceName) ? summarized[sourceName]! : [];
      if (!items.length) continue;
      groupItems += items.length;

      const itemsHtml = items.map((item) => {
        const summaryHtml = item.summary ? renderTemplate("item_summary.html", { summary: item.summary }) : "";
        return renderTemplate("item.html", { url: item.url, title: item.title_ja, summary: summaryHtml });
      });

      cards.push(renderTemplate("card.html", { source_name: sourceName, count: items.length, items: indent(itemsHtml.join("\n"), 4) }));
    }

    if (cards.length) {
      totalItems += groupItems;
      // グループ名は日本語なので、ページ内リンクのアンカーは順番から作る
      const groupId = `group-${i + 1}`;
      sections.push(
        renderTemplate("section.html", { group_id: groupId, group_name: groupName, count: groupItems, cards: indent(cards.join("\n"), 4) }),
      );
      navItems.push(renderTemplate("group_nav_item.html", { group_id: groupId, group_name: groupName, count: groupItems }));
    }
  });

  const status = report.status === "ok" ? renderTemplate("lede_status_ok.html", {}) : "";
  const lede = renderTemplate("lede.html", { total_sources: report.total_sources, total_items: totalItems, status });

  return renderTemplate("page.html", {
    date_ja: today,
    date_iso: todayIso,
    style: indent(STYLE.slice(0, -1), 4),
    banner: indent(banner, 4),
    lede: indent(lede, 4),
    group_nav: indent(navItems.join("\n"), 6),
    sections: indent(sections.join("\n"), 4),
  });
}

/** 全ソースのサマリを取得してHTMLページと結果レポートを返す */
export async function buildHtml(
  allNews: Readonly<Record<string, readonly ScoredArticle[]>>,
  now: Date = new Date(),
  deps: SummarizeDeps = {},
): Promise<{ html: string; report: DigestReport }> {
  const { summarized, report } = await summarizeAll(allNews, deps);
  return { html: renderHtml(summarized, report, now), report };
}
