/**
 * fetch_news.ts
 * 各ソースからニュース記事を取得する（fetch_news.py の TypeScript 版）
 */

import { Parser } from "htmlparser2";
import { decodeFeed, parseFeedText, resolveLink } from "./feed.ts";

export interface Article {
  source: string;
  title: string;
  url: string;
  summary: string;
  published: string;
}

export type News = Record<string, Article[]>;

// ===== RSS フィード定義 =====
export const RSS_FEEDS: Record<string, string> = {
  "Zenn トレンド": "https://zenn.dev/feed",
  "Hacker News": "https://hnrss.org/frontpage?count=20",
  "dev.to": "https://dev.to/feed",
  "OpenAI Blog": "https://openai.com/blog/rss.xml",
  "The Hacker News": "https://feeds.feedburner.com/TheHackersNews",
  "Google Research Blog": "https://blog.google/technology/research/rss/",
  ITmedia: "https://rss.itmedia.co.jp/rss/2.0/itmedia_all.xml",
  日経XTECH: "https://xtech.nikkei.com/rss/index.rdf",
  "gihyo.jp": "https://gihyo.jp/feed/rss1",
};

export const GITHUB_TRENDING_URL = "https://github.com/trending";

/**
 * ソースごとに取得する候補記事数。
 * Jev で選別するとき（TYPESAFE_API_KEY あり）は多めに取り、score で上位の件数に絞る。
 */
export function maxArticlesPerSource(env: NodeJS.ProcessEnv = process.env): number {
  const hasJev = Boolean(env.TYPESAFE_API_KEY || env.JEV_API_KEY);
  const raw = env.FETCH_PER_SOURCE ?? (hasJev ? "12" : "5");
  // Python の int() と同じく、整数でなければエラーにする
  if (!/^\s*[+-]?\d+\s*$/.test(raw)) throw new Error(`FETCH_PER_SOURCE が整数ではありません: ${raw}`);
  return parseInt(raw, 10);
}

// feedparser が送るのと同じヘッダ。サイトによって返す中身が変わらないようにそろえる
export const FEED_HEADERS = {
  "User-Agent": "feedparser/6.0.12 +https://github.com/kurtmckee/feedparser/",
  Accept:
    "application/atom+xml,application/rdf+xml,application/rss+xml,application/x-netcdf,application/xml;q=0.9,text/xml;q=0.2,*/*;q=0.1",
};
export const TRENDING_HEADERS = { "User-Agent": "Mozilla/5.0" };

// feedparser には時間切れが無いが、止まったままにならないように長めに切る
const FEED_TIMEOUT_MS = 30_000;
const TRENDING_TIMEOUT_MS = 10_000;

export interface FetchResult {
  status: number;
  contentType: string;
  body: Uint8Array;
}

/** URL の中身を取る関数。比較用のスクリプトやテストでは保存したファイルを返すものに差し替える */
export type Fetcher = (url: string, headers: Record<string, string>, timeoutMs: number) => Promise<FetchResult>;

export const httpFetcher: Fetcher = async (url, headers, timeoutMs) => {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs), redirect: "follow" });
  return {
    status: res.status,
    contentType: res.headers.get("content-type") ?? "",
    body: new Uint8Array(await res.arrayBuffer()),
  };
};

/** Python のスライス s[:n] と同じく、コードポイント単位で先頭 n 文字を取る */
function headChars(s: string, n: number): string {
  const chars = Array.from(s);
  return chars.length <= n ? s : chars.slice(0, n).join("");
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** フィードのバイト列から記事を作る（取得とは切り離して確かめられるようにする） */
export function articlesFromFeed(name: string, url: string, body: Uint8Array, contentType: string, limit: number): Article[] {
  const entries = parseFeedText(decodeFeed(body, contentType));
  return entries.slice(0, limit).map((entry) => ({
    source: name,
    title: entry.title ?? "タイトルなし",
    url: resolveLink(entry.link ?? "", url),
    // HTML 込みの生テキストなので長めに取る。要約に渡す長さは要約側で決める
    summary: headChars(entry.summary ?? "", 2000),
    published: entry.published ?? "",
  }));
}

/** RSSフィードから記事を取得 */
export async function fetchRss(name: string, url: string, fetcher: Fetcher = httpFetcher, limit = maxArticlesPerSource()): Promise<Article[]> {
  try {
    // feedparser と同じく、HTTP のエラーでも本文は解析する（記事が無ければ空になる）
    const res = await fetcher(url, FEED_HEADERS, FEED_TIMEOUT_MS);
    return articlesFromFeed(name, url, res.body, res.contentType, limit);
  } catch (e) {
    console.log(`[WARN] ${name} の取得失敗: ${errorMessage(e)}`);
    return [];
  }
}

interface TrendingRepo {
  name: string;
  description: string;
}

/** GitHub Trending の HTML からリポジトリ名と説明を取り出す（fetch_news.py の TrendingParser と同じ決まり） */
export function parseTrending(html: string, limit: number): TrendingRepo[] {
  const repos: TrendingRepo[] = [];
  let inArticle = false;
  let inH2 = false;
  let inDescP = false;
  let currentText = "";
  let currentRepo: string | null = null;
  let currentDesc = "";

  const parser = new Parser(
    {
      onopentag(tag, attrs) {
        const classes = attrs.class ?? "";
        if (tag === "article" && classes.includes("Box-row")) {
          inArticle = true;
          currentRepo = null;
          currentDesc = "";
        } else if (tag === "h2" && classes.includes("lh-condensed")) {
          inH2 = true;
          currentText = "";
        } else if (tag === "p" && classes.includes("col-9") && classes.includes("color-fg-muted")) {
          inDescP = true;
          currentText = "";
        }
      },
      onclosetag(tag) {
        if (tag === "h2" && inH2) {
          inH2 = false;
          const text = currentText.trim().replaceAll("\n", "").replaceAll(" ", "");
          if (text.includes("/")) currentRepo = text;
        } else if (tag === "p" && inDescP) {
          inDescP = false;
          currentDesc = currentText.split(/\s+/).filter(Boolean).join(" ");
        } else if (tag === "article" && inArticle) {
          inArticle = false;
          if (currentRepo && repos.length < limit) {
            repos.push({ name: currentRepo, description: currentDesc });
          }
        }
      },
      ontext(data) {
        if (inH2 || inDescP) currentText += data;
      },
    },
    { decodeEntities: true, lowerCaseTags: true, lowerCaseAttributeNames: true },
  );
  parser.write(html);
  parser.end();
  return repos;
}

/** GitHub Trending をスクレイピングで取得 */
export async function fetchGithubTrending(fetcher: Fetcher = httpFetcher, limit = maxArticlesPerSource()): Promise<Article[]> {
  try {
    const res = await fetcher(GITHUB_TRENDING_URL, TRENDING_HEADERS, TRENDING_TIMEOUT_MS);
    if (res.status >= 400) throw new Error(`${res.status} Error for url: ${GITHUB_TRENDING_URL}`);
    // requests と同じく、charset が無い text/* は ISO-8859-1 として読む
    const charset = res.contentType.match(/charset\s*=\s*["']?([^"';\s]+)/i)?.[1];
    const html = new TextDecoder(charset ?? (/^text\//i.test(res.contentType) ? "latin1" : "utf-8")).decode(res.body);
    return parseTrending(html, limit).map((repo) => ({
      source: "GitHub Trending",
      title: repo.name,
      url: `https://github.com/${repo.name}`,
      summary: repo.description,
      published: "",
    }));
  } catch (e) {
    console.log(`[WARN] GitHub Trending の取得失敗: ${errorMessage(e)}`);
    return [];
  }
}

/** 全ソースからニュースを取得してソース別に返す（並び順は Python 版と同じ） */
export async function fetchAllNews(fetcher: Fetcher = httpFetcher, limit = maxArticlesPerSource()): Promise<News> {
  const allNews: News = {};

  const trending = await fetchGithubTrending(fetcher, limit);
  if (trending.length) allNews["GitHub Trending"] = trending;

  for (const [name, url] of Object.entries(RSS_FEEDS)) {
    const articles = await fetchRss(name, url, fetcher, limit);
    if (articles.length) allNews[name] = articles;
  }
  return allNews;
}

// node src/fetch_news.ts で直接動かしたときは、取得した記事のタイトルを並べる
if (import.meta.main) {
  const news = await fetchAllNews();
  for (const [source, articles] of Object.entries(news)) {
    console.log(`\n=== ${source} (${articles.length}件) ===`);
    for (const a of articles) console.log(`  - ${headChars(a.title, 60)}`);
  }
}
