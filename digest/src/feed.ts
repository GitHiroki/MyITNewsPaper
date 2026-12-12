/**
 * feed.ts
 * RSS 2.0 / RSS 1.0（RDF）/ Atom を解析して記事の一覧を返す。
 *
 * Python 版は feedparser を使っている。ここでは fetch_news.py が読む項目
 * （title / link / summary / published）だけを、feedparser と同じ決まりで取り出す。
 *   - summary: feedparser は要素を出てきた順に読み、最初の概要（description、Atom の summary、
 *     media:description など）を summary にする。2つ目の概要は content 扱いになって summary を変えない。
 *     先に本文（content:encoded、Atom の content）が出てきたときは、本文を summary に入れておき、
 *     後から来た概要で置き換える。このため、要素の順番を保ったまま解析する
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

/** preserveOrder で解析した要素。{ タグ名: 子の配列, ":@": 属性 } か { "#text": 文字列 } */
type XNode = Record<string, unknown>;

const parser = new XMLParser({
  preserveOrder: true,
  ignoreAttributes: false,
  attributeNamePrefix: "",
  // 数値や真偽値に変換しない（タイトルが "2026" のような場合も文字列のまま扱う）
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: false,
  processEntities: true,
  // &nbsp; などの HTML の実体参照も文字に戻す（feedparser も緩く解析して戻す）
  htmlEntities: true,
});

// feedparser が summary として扱う要素と、content として扱う要素
const SUMMARY_TAGS = new Set(["description", "dc:description", "media:description", "itunes:summary", "summary"]);
const CONTENT_TAGS = new Set(["content:encoded", "content"]);

function tagOf(node: XNode): string | undefined {
  return Object.keys(node).find((k) => k !== ":@" && k !== "#text");
}

function childrenOf(node: XNode): XNode[] {
  const tag = tagOf(node);
  const children = tag === undefined ? undefined : node[tag];
  return Array.isArray(children) ? (children as XNode[]) : [];
}

function attr(node: XNode, name: string): string | undefined {
  const value = (node[":@"] as Record<string, unknown> | undefined)?.[name];
  return value === undefined ? undefined : String(value);
}

/** 要素の文字列（直下のテキストと CDATA をつなげたもの）を前後の空白を除いて返す */
function textOf(node: XNode): string {
  return childrenOf(node)
    .map((c) => ("#text" in c ? String(c["#text"]) : ""))
    .join("")
    .trim();
}

function find(nodes: XNode[], tag: string): XNode[] {
  return nodes.filter((n) => tagOf(n) === tag);
}

function firstText(nodes: XNode[], ...tags: string[]): string | undefined {
  for (const tag of tags) {
    const node = find(nodes, tag)[0];
    if (node) return textOf(node);
  }
  return undefined;
}

/** 記事の中の要素を出てきた順にたどり、feedparser と同じ決まりで summary を決める */
function summaryOf(children: XNode[]): string | undefined {
  let summary: string | undefined;
  let hasContent = false;
  const visit = (nodes: XNode[]) => {
    for (const node of nodes) {
      const tag = tagOf(node);
      if (tag === undefined) continue;
      if (SUMMARY_TAGS.has(tag)) {
        if (summary !== undefined && !hasContent) {
          hasContent = true; // 2つ目の概要は content 扱いになり、summary は変えない
        } else {
          summary = textOf(node);
        }
      } else if (CONTENT_TAGS.has(tag)) {
        hasContent = true;
        if (summary === undefined) summary = textOf(node);
      } else {
        // media:content の中の media:description のように、入れ子の要素も順に読む
        visit(childrenOf(node));
      }
    }
  };
  visit(children);
  return summary;
}

function rssLink(children: XNode[]): string | undefined {
  const link = firstText(children, "link");
  if (link !== undefined) return link;
  // feedparser: guid が isPermaLink="false" でなければ link として使う
  const guid = find(children, "guid")[0];
  if (!guid || (attr(guid, "isPermaLink") ?? "true").toLowerCase() === "false") return undefined;
  return textOf(guid);
}

function atomLink(children: XNode[]): string | undefined {
  const alternate = find(children, "link").find((l) => (attr(l, "rel") ?? "alternate") === "alternate");
  return alternate === undefined ? undefined : attr(alternate, "href")?.trim();
}

function rssEntry(item: XNode): FeedEntry {
  const children = childrenOf(item);
  return {
    title: firstText(children, "title", "dc:title"),
    link: rssLink(children),
    summary: summaryOf(children),
    published: firstText(children, "pubDate", "dcterms:issued"),
  };
}

function atomEntry(entry: XNode): FeedEntry {
  const children = childrenOf(entry);
  return {
    title: firstText(children, "title"),
    link: atomLink(children),
    summary: summaryOf(children),
    published: firstText(children, "published", "issued"),
  };
}

/** フィードの文字列を解析する。解析できない・記事が無いときは空の配列を返す */
export function parseFeedText(xml: string): FeedEntry[] {
  let doc: XNode[];
  try {
    doc = parser.parse(xml) as XNode[];
  } catch {
    return [];
  }
  const rss = find(doc, "rss")[0];
  if (rss) {
    const channel = find(childrenOf(rss), "channel")[0];
    return channel ? find(childrenOf(channel), "item").map(rssEntry) : [];
  }
  const rdf = find(doc, "rdf:RDF")[0] ?? find(doc, "RDF")[0];
  if (rdf) return find(childrenOf(rdf), "item").map(rssEntry);
  const feed = find(doc, "feed")[0];
  if (feed) return find(childrenOf(feed), "entry").map(atomEntry);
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
