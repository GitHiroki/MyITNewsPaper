/**
 * fetch_ts.ts
 * save_feeds.ts で保存した応答を TS 版の取得に通し、結果を JSON で書き出す。
 * 使い方: node compare/fetch_ts.ts <保存先ディレクトリ> <出力 JSON>
 */

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Fetcher, fetchAllNews } from "../src/fetch_news.ts";

const [dir, out] = process.argv.slice(2);
if (!dir || !out) throw new Error("保存先ディレクトリと出力ファイルを指定してください");
const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf-8")) as Record<
  string,
  { file: string; status: number; contentType: string }
>;

const savedFetcher: Fetcher = async (url) => {
  const saved = manifest[url];
  if (!saved) throw new Error(`保存されていません: ${url}`);
  return { status: saved.status, contentType: saved.contentType, body: readFileSync(join(dir, saved.file)) };
};

writeFileSync(out, JSON.stringify(await fetchAllNews(savedFetcher), null, 2));
