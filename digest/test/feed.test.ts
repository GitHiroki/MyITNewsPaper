/**
 * feed.ts と articlesFromFeed のテスト
 * feedparser と同じ決まり（feed.ts の先頭のコメント）で記事が取り出せるかを確かめる
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { decodeFeed, parseFeedText, resolveLink } from "../src/feed.ts";
import { articlesFromFeed, type Article } from "../src/fetch_news.ts";

function fixture(name: string): Uint8Array {
  return new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));
}

function ascii(s: string): number[] {
  return Array.from(Buffer.from(s, "ascii"));
}

// "日本" の Shift_JIS のバイト列
const NIHON_SJIS = [0x93, 0xfa, 0x96, 0x7b];

/** XML 宣言と title だけ差し替えた 1 記事のフィードをバイト列で作る */
function oneItemFeed(declaredEncoding: string, titleBytes: number[]): Uint8Array {
  return new Uint8Array([
    ...ascii(`<?xml version="1.0" encoding="${declaredEncoding}"?>\n<rss version="2.0"><channel><title>t</title><item><title>`),
    ...titleBytes,
    ...ascii("</title><link>https://example.jp/1</link></item></channel></rss>"),
  ]);
}

function rssWithItems(items: string[]): string {
  return `<?xml version="1.0"?><rss version="2.0"><channel><title>t</title>${items.join("")}</channel></rss>`;
}

describe("RSS 2.0", () => {
  const FEED_URL = "https://example.com/feed.xml";
  const articles: Article[] = articlesFromFeed("Example", FEED_URL, fixture("rss2.xml"), "application/rss+xml; charset=utf-8", 100);

  it("returns every item in document order with the source name", () => {
    assert.equal(articles.length, 8);
    assert.ok(articles.every((a) => a.source === "Example"));
  });

  it("keeps CDATA HTML in the description as is, decodes &amp; and numeric entities in the title, trims the link", () => {
    assert.deepEqual(articles[0], {
      source: "Example",
      title: "Tom & Jerry — あい ©",
      url: "https://example.com/posts/1",
      summary: "<p>Hello <b>world</b> &amp; more</p>",
      published: "Mon, 07 Dec 2026 09:00:00 +0900",
    });
  });

  it("unescapes escaped HTML in the description exactly once", () => {
    assert.equal(articles[1].summary, '<p>Escaped &amp; <a href="https://example.com/x">safe</a></p>');
    assert.equal(articles[1].published, "Tue, 08 Dec 2026 10:00:00 GMT");
  });

  it("falls back to content:encoded when there is no description", () => {
    assert.equal(articles[2].summary, "<p>Body from <em>content:encoded</em></p>");
    assert.equal(articles[2].published, "");
  });

  it("prefers description over content:encoded", () => {
    assert.equal(articles[3].summary, "Short description");
  });

  it("uses a permalink guid when there is no link, and ignores dc:date for published", () => {
    assert.equal(articles[4].url, "https://example.com/posts/5");
    assert.equal(articles[4].published, "");
  });

  it('does not use a guid with isPermaLink="false" as the link', () => {
    assert.equal(articles[5].url, "");
    assert.equal(articles[5].title, "Non-permalink guid");
  });

  it("defaults the title to タイトルなし when the item has none", () => {
    assert.equal(articles[6].title, "タイトルなし");
    assert.equal(articles[6].url, "https://example.com/posts/7");
  });

  it("prefers link over guid, resolves a relative link against the feed URL, and trims the summary", () => {
    assert.equal(articles[7].url, "https://example.com/posts/8");
    assert.equal(articles[7].summary, "padded");
  });

  it("keeps a numeric-looking title as a string", () => {
    const [a] = articlesFromFeed("S", FEED_URL, new TextEncoder().encode(rssWithItems(["<item><title>2026</title></item>"])), "", 5);
    assert.equal(a.title, "2026");
  });

  it("decodes HTML named entities such as &nbsp; and &hellip; in text", () => {
    const [entry] = parseFeedText(rssWithItems(["<item><title>a&nbsp;b&hellip;</title></item>"]));
    assert.equal(entry.title, "a b…");
  });
});

describe("RSS 1.0 (RDF)", () => {
  const articles = articlesFromFeed("日経XTECH", "https://xtech.example.jp/rss/index.rdf", fixture("rss1.rdf"), "", 100);

  it("reads the items that sit beside the channel", () => {
    assert.deepEqual(
      articles.map((a) => a.url),
      ["https://xtech.example.jp/atcl/1/", "https://xtech.example.jp/atcl/2/"],
    );
    assert.equal(articles[0].title, "生成AIの最新動向 & 活用事例");
    assert.equal(articles[0].summary, "RDF の記事概要です。");
  });

  it("leaves published empty when only dc:date is present", () => {
    assert.deepEqual(
      articles.map((a) => a.published),
      ["", ""],
    );
  });

  it("gives an empty summary when the item has no description", () => {
    assert.equal(articles[1].summary, "");
  });

  it("uses dcterms:issued as published", () => {
    const xml = `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/" xmlns:dcterms="http://purl.org/dc/terms/">
      <item rdf:about="https://e.jp/1"><title>x</title><link>https://e.jp/1</link><dcterms:issued>2026-12-01</dcterms:issued></item></rdf:RDF>`;
    assert.equal(parseFeedText(xml)[0].published, "2026-12-01");
  });
});

describe("Atom", () => {
  const articles = articlesFromFeed("Blog", "https://blog.example.org/feed.atom", fixture("atom.xml"), "", 100);

  it("picks the alternate link, not rel=self, and prefers summary over content", () => {
    assert.deepEqual(articles[0], {
      source: "Blog",
      title: "Summary and content",
      url: "https://blog.example.org/2026/12/one",
      summary: "The summary wins",
      published: "2026-12-10T01:02:03Z",
    });
  });

  it("finds the alternate link even when rel=self comes first, falls back to content, and reads issued", () => {
    assert.equal(articles[1].url, "https://blog.example.org/2026/12/two");
    assert.equal(articles[1].summary, "<p>Falls back to <b>content</b></p>");
    assert.equal(articles[1].published, "2026-12-09T00:00:00Z");
    assert.equal(articles[1].title, "Only &lt;content&gt;");
  });

  it("treats a link without rel as alternate, resolves it, and does not use updated as published", () => {
    assert.equal(articles[2].url, "https://blog.example.org/2026/12/three");
    assert.equal(articles[2].published, "");
  });
});

describe("parseFeedText on broken input", () => {
  it("returns an empty list for text that is not a feed", () => {
    assert.deepEqual(parseFeedText("<html><body>Not found</body></html>"), []);
    assert.deepEqual(parseFeedText(""), []);
  });

  it("returns an empty list for a channel with no items", () => {
    assert.deepEqual(parseFeedText(rssWithItems([])), []);
  });
});

describe("decodeFeed", () => {
  it("uses the encoding in the XML declaration (Shift_JIS)", () => {
    const bytes = oneItemFeed("Shift_JIS", NIHON_SJIS);
    assert.match(decodeFeed(bytes, "application/xml"), /<title>日本<\/title>/);
    const [a] = articlesFromFeed("ITmedia", "https://example.jp/feed", bytes, "", 5);
    assert.equal(a.title, "日本");
    assert.equal(a.url, "https://example.jp/1");
  });

  it("lets the HTTP charset win over the XML declaration (Shift_JIS bytes declared as UTF-8)", () => {
    const bytes = oneItemFeed("UTF-8", NIHON_SJIS);
    const [a] = articlesFromFeed("S", "https://example.jp/feed", bytes, 'text/xml; charset="Shift_JIS"', 5);
    assert.equal(a.title, "日本");
  });

  it("lets the HTTP charset win over the XML declaration (UTF-8 bytes declared as Shift_JIS)", () => {
    // UTF-8 の「日本」は Shift_JIS としてもエラーなく読めてしまうので、宣言が勝つと文字化けする
    const bytes = oneItemFeed("Shift_JIS", Array.from(Buffer.from("日本", "utf8")));
    assert.equal(articlesFromFeed("S", "https://example.jp/feed", bytes, "application/rss+xml; charset=utf-8", 5)[0].title, "日本");
    assert.equal(articlesFromFeed("S", "https://example.jp/feed", bytes, "", 5)[0].title, "譌･譛ｬ");
  });

  it("skips an HTTP charset that cannot decode the bytes and goes on to the declaration", () => {
    const bytes = oneItemFeed("Shift_JIS", NIHON_SJIS);
    assert.equal(articlesFromFeed("S", "https://example.jp/feed", bytes, "text/xml; charset=utf-8", 5)[0].title, "日本");
  });

  it("strips a UTF-8 BOM", () => {
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...Buffer.from("<rss><channel><item><title>BOM付き</title></item></channel></rss>")]);
    assert.equal(decodeFeed(bytes).charCodeAt(0), "<".charCodeAt(0));
    assert.equal(parseFeedText(decodeFeed(bytes))[0].title, "BOM付き");
  });

  it("falls back to windows-1252 when neither a charset nor UTF-8 works", () => {
    const bytes = new Uint8Array([...ascii("<rss><channel><item><title>"), ...NIHON_SJIS, ...ascii("</title></item></channel></rss>")]);
    assert.equal(parseFeedText(decodeFeed(bytes))[0].title, "“ú–{");
  });
});

describe("articlesFromFeed limits", () => {
  const items = Array.from({ length: 7 }, (_, i) => `<item><title>Item ${i + 1}</title><link>https://e.com/${i + 1}</link></item>`);
  const bytes = new TextEncoder().encode(rssWithItems(items));

  it("returns at most limit articles, taking the first ones", () => {
    assert.deepEqual(
      articlesFromFeed("S", "https://e.com/feed", bytes, "", 3).map((a) => a.title),
      ["Item 1", "Item 2", "Item 3"],
    );
  });

  it("returns every article when the feed has fewer than limit", () => {
    assert.equal(articlesFromFeed("S", "https://e.com/feed", bytes, "", 12).length, 7);
  });

  it("returns nothing when limit is 0", () => {
    assert.deepEqual(articlesFromFeed("S", "https://e.com/feed", bytes, "", 0), []);
  });

  it("cuts the summary at 2000 code points, not 2000 UTF-16 units", () => {
    const longSummary = "😀".repeat(2500);
    const feed = new TextEncoder().encode(rssWithItems([`<item><title>t</title><description>${longSummary}</description></item>`]));
    const [a] = articlesFromFeed("S", "https://e.com/feed", feed, "", 5);
    assert.equal(Array.from(a.summary).length, 2000);
    assert.equal(a.summary.length, 4000);
    assert.equal(a.summary, "😀".repeat(2000));
  });

  it("does not split a surrogate pair at the cut", () => {
    const summary = "a" + "😀".repeat(2000);
    const feed = new TextEncoder().encode(rssWithItems([`<item><description>${summary}</description></item>`]));
    const [a] = articlesFromFeed("S", "https://e.com/feed", feed, "", 5);
    assert.equal(a.summary, "a" + "😀".repeat(1999));
    assert.ok(a.summary.isWellFormed());
  });

  it("leaves a summary of exactly 2000 code points untouched", () => {
    const summary = "あ".repeat(1000) + "😀".repeat(1000);
    const feed = new TextEncoder().encode(rssWithItems([`<item><description>${summary}</description></item>`]));
    assert.equal(articlesFromFeed("S", "https://e.com/feed", feed, "", 5)[0].summary, summary);
  });
});

describe("resolveLink", () => {
  it("keeps absolute URLs and empty strings", () => {
    assert.equal(resolveLink("https://a.example/x", "https://b.example/feed"), "https://a.example/x");
    assert.equal(resolveLink("mailto:a@example.com", "https://b.example/feed"), "mailto:a@example.com");
    assert.equal(resolveLink("", "https://b.example/feed"), "");
  });

  it("resolves relative and protocol-relative URLs against the feed URL", () => {
    assert.equal(resolveLink("posts/1", "https://b.example/blog/feed.xml"), "https://b.example/blog/posts/1");
    assert.equal(resolveLink("/posts/1", "https://b.example/blog/feed.xml"), "https://b.example/posts/1");
    assert.equal(resolveLink("//c.example/p", "https://b.example/feed"), "https://c.example/p");
  });
});

// feedparser は要素を出てきた順に読む。最初の概要か本文が summary になり、2つ目以降は content 扱いになる。
// 本番の比較（Google Research Blog）で、media:description が description より先に来て、
// さらに og の中に空の description がある記事がこれに当たった
describe("summary follows feedparser's element order", () => {
  const ns = 'xmlns:media="http://search.yahoo.com/mrss/" xmlns:content="http://purl.org/rss/1.0/modules/content/"';
  const parse = (item: string) =>
    parseFeedText(`<?xml version="1.0"?><rss version="2.0" ${ns}><channel><title>t</title>${item}</channel></rss>`)[0]!;

  it("takes a nested media:description that comes before description", () => {
    const e = parse(
      '<item><title>a</title><media:content url="https://e.com/i.png"><media:description>Image caption</media:description></media:content><description>Real summary</description></item>',
    );
    assert.equal(e.summary, "Image caption");
  });

  it("keeps description when media:description comes after it", () => {
    const e = parse("<item><description>Real summary</description><media:description>Image caption</media:description></item>");
    assert.equal(e.summary, "Real summary");
  });

  it("keeps content:encoded that comes before description", () => {
    const e = parse("<item><content:encoded><![CDATA[<p>Body</p>]]></content:encoded><description>Short</description></item>");
    assert.equal(e.summary, "<p>Body</p>");
  });

  it("ignores a later empty description nested in og, as on the Google blog", () => {
    const e = parse(
      '<item><media:description>Caption</media:description><description>Real</description><og xmlns:og="http://ogp.me/ns#"><description/></og></item>',
    );
    assert.equal(e.summary, "Caption");
  });

  it("keeps the first of two descriptions", () => {
    const e = parse("<item><description>First</description><description>Second</description></item>");
    assert.equal(e.summary, "First");
  });
});
