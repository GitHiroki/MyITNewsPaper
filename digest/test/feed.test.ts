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

describe("articlesFromFeed（RSS 2.0 の解析）", () => {
  const FEED_URL = "https://example.com/feed.xml";
  const articles: Article[] = articlesFromFeed("Example", FEED_URL, fixture("rss2.xml"), "application/rss+xml; charset=utf-8", 100);

  it("正常系: すべての item を出てきた順に、ソース名付きで返す", () => {
    assert.equal(articles.length, 8);
    assert.ok(articles.every((a) => a.source === "Example"));
  });

  it("正常系: CDATA の HTML はそのまま残し、タイトルの &amp; と数値の実体参照を文字に戻し、link の前後の空白を除く", () => {
    assert.deepEqual(articles[0], {
      source: "Example",
      title: "Tom & Jerry — あい ©",
      url: "https://example.com/posts/1",
      summary: "<p>Hello <b>world</b> &amp; more</p>",
      published: "Mon, 07 Dec 2026 09:00:00 +0900",
    });
  });

  it("正常系: エスケープされた description の HTML を1回だけ戻す", () => {
    assert.equal(articles[1].summary, '<p>Escaped &amp; <a href="https://example.com/x">safe</a></p>');
    assert.equal(articles[1].published, "Tue, 08 Dec 2026 10:00:00 GMT");
  });

  it("正常系: description が無ければ content:encoded を概要にする", () => {
    assert.equal(articles[2].summary, "<p>Body from <em>content:encoded</em></p>");
    assert.equal(articles[2].published, "");
  });

  it("正常系: description が先にあれば content:encoded より description を概要にする", () => {
    assert.equal(articles[3].summary, "Short description");
  });

  it("正常系: link が無ければ permalink の guid を使い、dc:date は公開日にしない", () => {
    assert.equal(articles[4].url, "https://example.com/posts/5");
    assert.equal(articles[4].published, "");
  });

  it('異常系: isPermaLink="false" の guid は link にしない', () => {
    assert.equal(articles[5].url, "");
    assert.equal(articles[5].title, "Non-permalink guid");
  });

  it("異常系: タイトルが無い item は「タイトルなし」にする", () => {
    assert.equal(articles[6].title, "タイトルなし");
    assert.equal(articles[6].url, "https://example.com/posts/7");
  });

  it("正常系: guid より link を優先し、相対 URL はフィードの URL を基準に直し、概要の前後の空白を除く", () => {
    assert.equal(articles[7].url, "https://example.com/posts/8");
    assert.equal(articles[7].summary, "padded");
  });

  it("境界値: 数字だけのタイトルも文字列のまま返す", () => {
    const [a] = articlesFromFeed("S", FEED_URL, new TextEncoder().encode(rssWithItems(["<item><title>2026</title></item>"])), "", 5);
    assert.equal(a.title, "2026");
  });

  it("正常系: &nbsp; や &hellip; などの HTML の実体参照を文字に戻す", () => {
    const [entry] = parseFeedText(rssWithItems(["<item><title>a&nbsp;b&hellip;</title></item>"]));
    assert.equal(entry.title, "a b…");
  });
});

describe("articlesFromFeed（RSS 1.0 / RDF の解析）", () => {
  const articles = articlesFromFeed("日経XTECH", "https://xtech.example.jp/rss/index.rdf", fixture("rss1.rdf"), "", 100);

  it("正常系: channel と同じ階層にある item を読む", () => {
    assert.deepEqual(
      articles.map((a) => a.url),
      ["https://xtech.example.jp/atcl/1/", "https://xtech.example.jp/atcl/2/"],
    );
    assert.equal(articles[0].title, "生成AIの最新動向 & 活用事例");
    assert.equal(articles[0].summary, "RDF の記事概要です。");
  });

  it("正常系: dc:date しか無いときは公開日を空にする", () => {
    assert.deepEqual(
      articles.map((a) => a.published),
      ["", ""],
    );
  });

  it("異常系: description が無い item は概要を空にする", () => {
    assert.equal(articles[1].summary, "");
  });

  it("正常系: dcterms:issued を公開日にする", () => {
    const xml = `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/" xmlns:dcterms="http://purl.org/dc/terms/">
      <item rdf:about="https://e.jp/1"><title>x</title><link>https://e.jp/1</link><dcterms:issued>2026-12-01</dcterms:issued></item></rdf:RDF>`;
    assert.equal(parseFeedText(xml)[0].published, "2026-12-01");
  });
});

describe("articlesFromFeed（Atom の解析）", () => {
  const articles = articlesFromFeed("Blog", "https://blog.example.org/feed.atom", fixture("atom.xml"), "", 100);

  it("正常系: rel=self ではなく alternate の link を使い、content より summary を概要にする", () => {
    assert.deepEqual(articles[0], {
      source: "Blog",
      title: "Summary and content",
      url: "https://blog.example.org/2026/12/one",
      summary: "The summary wins",
      published: "2026-12-10T01:02:03Z",
    });
  });

  it("正常系: rel=self が先にあっても alternate の link を使い、summary が無ければ content を概要にし、issued を公開日にする", () => {
    assert.equal(articles[1].url, "https://blog.example.org/2026/12/two");
    assert.equal(articles[1].summary, "<p>Falls back to <b>content</b></p>");
    assert.equal(articles[1].published, "2026-12-09T00:00:00Z");
    assert.equal(articles[1].title, "Only &lt;content&gt;");
  });

  it("正常系: rel の無い link を alternate として扱って相対 URL を直し、updated は公開日にしない", () => {
    assert.equal(articles[2].url, "https://blog.example.org/2026/12/three");
    assert.equal(articles[2].published, "");
  });
});

describe("parseFeedText（壊れた入力）", () => {
  it("異常系: フィードではない文字列には空の配列を返す", () => {
    assert.deepEqual(parseFeedText("<html><body>Not found</body></html>"), []);
    assert.deepEqual(parseFeedText(""), []);
  });

  it("境界値: item が1つも無い channel には空の配列を返す", () => {
    assert.deepEqual(parseFeedText(rssWithItems([])), []);
  });
});

describe("decodeFeed（文字コードの判定）", () => {
  it("正常系: XML 宣言の encoding（Shift_JIS）で読む", () => {
    const bytes = oneItemFeed("Shift_JIS", NIHON_SJIS);
    assert.match(decodeFeed(bytes, "application/xml"), /<title>日本<\/title>/);
    const [a] = articlesFromFeed("ITmedia", "https://example.jp/feed", bytes, "", 5);
    assert.equal(a.title, "日本");
    assert.equal(a.url, "https://example.jp/1");
  });

  it("正常系: XML 宣言より HTTP の charset を優先する（UTF-8 と宣言された Shift_JIS）", () => {
    const bytes = oneItemFeed("UTF-8", NIHON_SJIS);
    const [a] = articlesFromFeed("S", "https://example.jp/feed", bytes, 'text/xml; charset="Shift_JIS"', 5);
    assert.equal(a.title, "日本");
  });

  it("正常系: XML 宣言より HTTP の charset を優先する（Shift_JIS と宣言された UTF-8）", () => {
    // UTF-8 の「日本」は Shift_JIS としてもエラーなく読めてしまうので、宣言が勝つと文字化けする
    const bytes = oneItemFeed("Shift_JIS", Array.from(Buffer.from("日本", "utf8")));
    assert.equal(articlesFromFeed("S", "https://example.jp/feed", bytes, "application/rss+xml; charset=utf-8", 5)[0].title, "日本");
    assert.equal(articlesFromFeed("S", "https://example.jp/feed", bytes, "", 5)[0].title, "譌･譛ｬ");
  });

  it("異常系: HTTP の charset で読めなければ XML 宣言の encoding を試す", () => {
    const bytes = oneItemFeed("Shift_JIS", NIHON_SJIS);
    assert.equal(articlesFromFeed("S", "https://example.jp/feed", bytes, "text/xml; charset=utf-8", 5)[0].title, "日本");
  });

  it("正常系: UTF-8 の BOM を取り除く", () => {
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...Buffer.from("<rss><channel><item><title>BOM付き</title></item></channel></rss>")]);
    assert.equal(decodeFeed(bytes).charCodeAt(0), "<".charCodeAt(0));
    assert.equal(parseFeedText(decodeFeed(bytes))[0].title, "BOM付き");
  });

  it("異常系: charset でも UTF-8 でも読めなければ windows-1252 で読む", () => {
    const bytes = new Uint8Array([...ascii("<rss><channel><item><title>"), ...NIHON_SJIS, ...ascii("</title></item></channel></rss>")]);
    assert.equal(parseFeedText(decodeFeed(bytes))[0].title, "“ú–{");
  });
});

describe("articlesFromFeed（件数と概要の長さの上限）", () => {
  const items = Array.from({ length: 7 }, (_, i) => `<item><title>Item ${i + 1}</title><link>https://e.com/${i + 1}</link></item>`);
  const bytes = new TextEncoder().encode(rssWithItems(items));

  it("正常系: 先頭から上限の件数までを返す", () => {
    assert.deepEqual(
      articlesFromFeed("S", "https://e.com/feed", bytes, "", 3).map((a) => a.title),
      ["Item 1", "Item 2", "Item 3"],
    );
  });

  it("境界値: 記事が上限より少なければすべて返す", () => {
    assert.equal(articlesFromFeed("S", "https://e.com/feed", bytes, "", 12).length, 7);
  });

  it("境界値: 上限が0なら空の配列を返す", () => {
    assert.deepEqual(articlesFromFeed("S", "https://e.com/feed", bytes, "", 0), []);
  });

  it("境界値: 概要は UTF-16 の単位ではなく文字（コードポイント）で2000文字に切る", () => {
    const longSummary = "😀".repeat(2500);
    const feed = new TextEncoder().encode(rssWithItems([`<item><title>t</title><description>${longSummary}</description></item>`]));
    const [a] = articlesFromFeed("S", "https://e.com/feed", feed, "", 5);
    assert.equal(Array.from(a.summary).length, 2000);
    assert.equal(a.summary.length, 4000);
    assert.equal(a.summary, "😀".repeat(2000));
  });

  it("境界値: 切る位置でサロゲートペアを分けない", () => {
    const summary = "a" + "😀".repeat(2000);
    const feed = new TextEncoder().encode(rssWithItems([`<item><description>${summary}</description></item>`]));
    const [a] = articlesFromFeed("S", "https://e.com/feed", feed, "", 5);
    assert.equal(a.summary, "a" + "😀".repeat(1999));
    assert.ok(a.summary.isWellFormed());
  });

  it("境界値: ちょうど2000文字の概要はそのまま残す", () => {
    const summary = "あ".repeat(1000) + "😀".repeat(1000);
    const feed = new TextEncoder().encode(rssWithItems([`<item><description>${summary}</description></item>`]));
    assert.equal(articlesFromFeed("S", "https://e.com/feed", feed, "", 5)[0].summary, summary);
  });
});

describe("resolveLink（相対 URL の解決）", () => {
  it("正常系: 絶対 URL と空文字はそのまま返す", () => {
    assert.equal(resolveLink("https://a.example/x", "https://b.example/feed"), "https://a.example/x");
    assert.equal(resolveLink("mailto:a@example.com", "https://b.example/feed"), "mailto:a@example.com");
    assert.equal(resolveLink("", "https://b.example/feed"), "");
  });

  it("正常系: 相対 URL とスキーム省略の URL をフィードの URL を基準に直す", () => {
    assert.equal(resolveLink("posts/1", "https://b.example/blog/feed.xml"), "https://b.example/blog/posts/1");
    assert.equal(resolveLink("/posts/1", "https://b.example/blog/feed.xml"), "https://b.example/posts/1");
    assert.equal(resolveLink("//c.example/p", "https://b.example/feed"), "https://c.example/p");
  });
});

// feedparser は要素を出てきた順に読む。最初の概要か本文が summary になり、2つ目以降は content 扱いになる。
// 本番の比較（Google Research Blog）で、media:description が description より先に来て、
// さらに og の中に空の description がある記事がこれに当たった
describe("parseFeedText（概要の選び方。feedparser と同じく要素の順番で決める）", () => {
  const ns = 'xmlns:media="http://search.yahoo.com/mrss/" xmlns:content="http://purl.org/rss/1.0/modules/content/"';
  const parse = (item: string) =>
    parseFeedText(`<?xml version="1.0"?><rss version="2.0" ${ns}><channel><title>t</title>${item}</channel></rss>`)[0]!;

  it("正常系: description より先にある入れ子の media:description を概要にする", () => {
    const e = parse(
      '<item><title>a</title><media:content url="https://e.com/i.png"><media:description>Image caption</media:description></media:content><description>Real summary</description></item>',
    );
    assert.equal(e.summary, "Image caption");
  });

  it("正常系: media:description が後にあれば description を概要にする", () => {
    const e = parse("<item><description>Real summary</description><media:description>Image caption</media:description></item>");
    assert.equal(e.summary, "Real summary");
  });

  it("正常系: description より先にある content:encoded を概要にする", () => {
    const e = parse("<item><content:encoded><![CDATA[<p>Body</p>]]></content:encoded><description>Short</description></item>");
    assert.equal(e.summary, "<p>Body</p>");
  });

  it("正常系: Google のブログのように og の中に後から来る空の description は無視する", () => {
    const e = parse(
      '<item><media:description>Caption</media:description><description>Real</description><og xmlns:og="http://ogp.me/ns#"><description/></og></item>',
    );
    assert.equal(e.summary, "Caption");
  });

  it("正常系: description が2つあれば最初のほうを概要にする", () => {
    const e = parse("<item><description>First</description><description>Second</description></item>");
    assert.equal(e.summary, "First");
  });
});
