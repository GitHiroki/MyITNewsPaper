/**
 * save_feeds.ts
 * Python 版と TS 版の取得を同じ中身で比べるため、各ソースの応答を一度だけ取得して保存する。
 * 使い方: node compare/save_feeds.ts <保存先ディレクトリ>
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FEED_HEADERS, GITHUB_TRENDING_URL, RSS_FEEDS, TRENDING_HEADERS, httpFetcher } from "../src/fetch_news.ts";

const dir = process.argv[2];
if (!dir) throw new Error("保存先ディレクトリを指定してください");
mkdirSync(dir, { recursive: true });

const targets: [string, Record<string, string>][] = [
  [GITHUB_TRENDING_URL, TRENDING_HEADERS],
  ...Object.values(RSS_FEEDS).map((url): [string, Record<string, string>] => [url, FEED_HEADERS]),
];

const manifest: Record<string, { file: string; status: number; contentType: string }> = {};
for (const [i, [url, headers]] of targets.entries()) {
  const file = `${i}.body`;
  try {
    const res = await httpFetcher(url, headers, 30_000);
    writeFileSync(join(dir, file), res.body);
    manifest[url] = { file, status: res.status, contentType: res.contentType };
    console.log(`${res.status} ${res.body.length}B ${url}`);
  } catch (e) {
    console.log(`取得失敗 ${url}: ${e instanceof Error ? e.message : String(e)}`);
  }
}
writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest, null, 2));
