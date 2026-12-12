/**
 * feed.ts
 * RSS 2.0 / RSS 1.0（RDF）/ Atom を解析して記事の一覧を返す。
 *
 * Python 版は feedparser を使っている。ここでは fetch_news.py が読む項目
 * （title / link / summary / published）だけを、feedparser と同じ決まりで取り出す。
 *   - summary: description（Atom は summary）を優先し、無ければ content:encoded（Atom は content）
 *   - link: link が無ければ、isPermaLink が false でない guid を使う
 *   - published: pubDate（Atom は published / issued）。dc:date は feedparser では updated 扱いなので使わない
 *   - 値の前後の空白は取り除く
 */

import { XMLParser } from "fast-xml-parser";

export interface FeedEntry {
  title?: string;
  link?: string;
  summary?: string;
  published?: string;
}

type Node = unknown;
type Obj = Record<string, unknown>;

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  textNodeName: "#text",
  // 数値や真偽値に変換しない（タイトルが "2026" のような場合も文字列のまま扱う）
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: false,
  processEntities: true,
  // &nbsp; などの HTML の実体参照も文字に戻す（feedparser も緩く解析して戻す）
  htmlEntities: true,
  isArray: (name) => ["item", "entry", "link", "guid"].includes(name),
});

/** 要素の文字列を取り出す。属性付きの要素は #text を見る */
function text(node: Node): string | undefined {
  if (node === undefined || node === null) return undefined;
  if (Array.isArray(node)) return text(node[0]);
  if (typeof node === "string") return node.trim();
  if (typeof node === "number" || typeof node === "boolean") return String(node).trim();
  if (typeof node === "object") {
    const t = (node as Obj)["#text"];
    if (t === undefined || t === null) return "";
    return String(t).trim();
  }
  return undefined;
}

function first(obj: Obj, ...keys: string[]): string | undefined {
  for (const key of keys) {
    if (key in obj) {
      const value = text(obj[key]);
      if (value !== undefined) return value;
    }
  }
  return undefined;
}

function asArray(node: Node): Obj[] {
  if (node === undefined || node === null) return [];
  return (Array.isArray(node) ? node : [node]).filter((n): n is Obj => typeof n === "object" && n !== null);
}

function rssLink(item: Obj): string | undefined {
  const link = first(item, "link");
  if (link !== undefined) return link;
  // feedparser: guid が isPermaLink="false" でなければ link として使う
  const guid: Node = Array.isArray(item.guid) ? item.guid[0] : item.guid;
  if (guid === undefined || guid === null) return undefined;
  if (typeof guid === "object") {
    const permalink = String((guid as Obj)["@_isPermaLink"] ?? "true").toLowerCase();
    if (permalink === "false") return undefined;
  }
  return text(guid);
}

function atomLink(entry: Obj): string | undefined {
  const links = asArray(entry.link);
  const alternate = links.find((l) => (l["@_rel"] ?? "alternate") === "alternate");
  const href = alternate?.["@_href"];
  return href === undefined ? undefined : String(href).trim();
}

function rssEntry(item: Obj): FeedEntry {
  return {
    title: first(item, "title", "dc:title"),
    link: rssLink(item),
    summary: first(item, "description", "dc:description", "content:encoded"),
    published: first(item, "pubDate", "dcterms:issued"),
  };
}

function atomEntry(entry: Obj): FeedEntry {
  return {
    title: first(entry, "title"),
    link: atomLink(entry),
    summary: first(entry, "summary", "content"),
    published: first(entry, "published", "issued"),
  };
}

/** フィードの文字列を解析する。解析できない・記事が無いときは空の配列を返す */
export function parseFeedText(xml: string): FeedEntry[] {
  let doc: Obj;
  try {
    doc = parser.parse(xml) as Obj;
  } catch {
    return [];
  }
  const rss = doc.rss as Obj | undefined;
  if (rss && typeof rss === "object") {
    const channel = asArray(rss.channel)[0];
    return asArray(channel?.item).map(rssEntry);
  }
  const rdf = (doc["rdf:RDF"] ?? doc.RDF) as Obj | undefined;
  if (rdf && typeof rdf === "object") {
    return asArray(rdf.item).map(rssEntry);
  }
  const feed = doc.feed as Obj | undefined;
  if (feed && typeof feed === "object") {
    return asArray(feed.entry).map(atomEntry);
  }
  return [];
}

/**
 * バイト列を文字列に戻す。feedparser と同じく、HTTP の charset、XML 宣言の encoding、
 * UTF-8、windows-1252 の順に試して、最初にエラーなく読めたものを使う
 */
export function decodeFeed(bytes: Uint8Array, contentType = ""): string {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder("utf-8").decode(bytes.subarray(3));
  }
  if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)) {
    return new TextDecoder(bytes[0] === 0xff ? "utf-16le" : "utf-16be").decode(bytes.subarray(2));
  }
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, 300));
  const declared = head.match(/^\s*<\?xml[^>]*encoding\s*=\s*["']([^"']+)["']/i)?.[1];
  const httpCharset = contentType.match(/charset\s*=\s*["']?([^"';\s]+)/i)?.[1];

  for (const label of [httpCharset, declared, "utf-8", "windows-1252"]) {
    if (!label) continue;
    try {
      return new TextDecoder(label, { fatal: true }).decode(bytes);
    } catch {
      // 知らない名前か、その文字コードでは読めない。次を試す
    }
  }
  return new TextDecoder("utf-8").decode(bytes);
}

/** 相対 URL のときだけフィードの URL を基準に絶対 URL にする（feedparser と同じ） */
export function resolveLink(link: string, base: string): string {
  if (!link || /^[a-z][a-z0-9+.-]*:/i.test(link)) return link;
  try {
    return new URL(link, base).href;
  } catch {
    return link;
  }
}
