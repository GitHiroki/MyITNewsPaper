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

  it("正常系: RSS 2.0 のフィードを読んだとき、すべての item が記事になり、どの記事にもソース名が入ること", () => {
    assert.equal(articles.length, 8);
    assert.ok(articles.every((a) => a.source === "Example"));
  });

  it("正常系: description が CDATA の HTML のとき、概要に HTML がそのまま入り、タイトルの &amp; と数値の実体参照が文字に戻り、URL から link の前後の空白が除かれること", () => {
    assert.deepEqual(articles[0], {
      source: "Example",
      title: "Tom & Jerry — あい ©",
      url: "https://example.com/posts/1",
      summary: "<p>Hello <b>world</b> &amp; more</p>",
      published: "Mon, 07 Dec 2026 09:00:00 +0900",
    });
  });

  it("正常系: description の HTML がエスケープされているとき、概要に1回だけ戻した HTML が入り、公開日に pubDate が入ること", () => {
    assert.equal(articles[1].summary, '<p>Escaped &amp; <a href="https://example.com/x">safe</a></p>');
    assert.equal(articles[1].published, "Tue, 08 Dec 2026 10:00:00 GMT");
  });

  it("正常系: description が無いとき、content:encoded が概要になり、pubDate も無いので公開日が空になること", () => {
    assert.equal(articles[2].summary, "<p>Body from <em>content:encoded</em></p>");
    assert.equal(articles[2].published, "");
  });

  it("正常系: description が content:encoded より先にあるとき、description が概要になること", () => {
    assert.equal(articles[3].summary, "Short description");
  });

  it("正常系: link が無く dc:date しか無いとき、permalink の guid が URL になり、公開日が空になること", () => {
    assert.equal(articles[4].url, "https://example.com/posts/5");
    assert.equal(articles[4].published, "");
  });

  it('異常系: link が無く guid が isPermaLink="false" のとき、URL が空になること', () => {
    assert.equal(articles[5].url, "");
    assert.equal(articles[5].title, "Non-permalink guid");
  });

  it("異常系: item に title が無いとき、タイトルが「タイトルなし」になること", () => {
    assert.equal(articles[6].title, "タイトルなし");
    assert.equal(articles[6].url, "https://example.com/posts/7");
  });

  it("正常系: 相対 URL の link と permalink の guid の両方があるとき、フィードの URL を基準に直した link が URL になり、概要の前後の空白が除かれること", () => {
    assert.equal(articles[7].url, "https://example.com/posts/8");
    assert.equal(articles[7].summary, "padded");
  });

  it("境界値: タイトルが数字だけのとき、タイトルが数値ではなく文字列のまま返ること", () => {
    const [a] = articlesFromFeed("S", FEED_URL, new TextEncoder().encode(rssWithItems(["<item><title>2026</title></item>"])), "", 5);
    assert.equal(a.title, "2026");
  });

  it("正常系: タイトルに &nbsp; や &hellip; などの HTML の実体参照があるとき、それぞれの文字に戻ること", () => {
    const [entry] = parseFeedText(rssWithItems(["<item><title>a&nbsp;b&hellip;</title></item>"]));
    assert.equal(entry.title, "a b…");
  });
});

describe("articlesFromFeed（RSS 1.0 / RDF の解析）", () => {
  const articles = articlesFromFeed("日経XTECH", "https://xtech.example.jp/rss/index.rdf", fixture("rss1.rdf"), "", 100);

  it("正常系: item が channel と同じ階層にあるとき、すべての item の URL・タイトル・概要が読めること", () => {
    assert.deepEqual(
      articles.map((a) => a.url),
      ["https://xtech.example.jp/atcl/1/", "https://xtech.example.jp/atcl/2/"],
    );
    assert.equal(articles[0].title, "生成AIの最新動向 & 活用事例");
    assert.equal(articles[0].summary, "RDF の記事概要です。");
  });

  it("正常系: 日付が dc:date しか無いとき、公開日が空になること", () => {
    assert.deepEqual(
      articles.map((a) => a.published),
      ["", ""],
    );
  });

  it("異常系: item に description が無いとき、概要が空になること", () => {
    assert.equal(articles[1].summary, "");
  });

  it("正常系: dcterms:issued があるとき、その値が公開日になること", () => {
    const xml = `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/" xmlns:dcterms="http://purl.org/dc/terms/">
      <item rdf:about="https://e.jp/1"><title>x</title><link>https://e.jp/1</link><dcterms:issued>2026-12-01</dcterms:issued></item></rdf:RDF>`;
    assert.equal(parseFeedText(xml)[0].published, "2026-12-01");
  });
});

describe("articlesFromFeed（Atom の解析）", () => {
  const articles = articlesFromFeed("Blog", "https://blog.example.org/feed.atom", fixture("atom.xml"), "", 100);

  it("正常系: alternate と rel=self の link、summary と content の両方があるとき、alternate の link が URL に、summary が概要になること", () => {
    assert.deepEqual(articles[0], {
      source: "Blog",
      title: "Summary and content",
      url: "https://blog.example.org/2026/12/one",
      summary: "The summary wins",
      published: "2026-12-10T01:02:03Z",
    });
  });

  it('正常系: rel=self の link が先にあり summary が無いとき、alternate の link が URL に、content が概要に、issued が公開日になり、type="html" のタイトルは1回だけ戻ること', () => {
    assert.equal(articles[1].url, "https://blog.example.org/2026/12/two");
    assert.equal(articles[1].summary, "<p>Falls back to <b>content</b></p>");
    assert.equal(articles[1].published, "2026-12-09T00:00:00Z");
    assert.equal(articles[1].title, "Only &lt;content&gt;");
  });

  it("正常系: link に rel が無く相対 URL で、日付が updated しか無いとき、フィードの URL を基準に直した link が URL になり、公開日が空になること", () => {
    assert.equal(articles[2].url, "https://blog.example.org/2026/12/three");
    assert.equal(articles[2].published, "");
  });
});

describe("parseFeedText（壊れた入力）", () => {
  it("異常系: フィードではない文字列や空文字のとき、空の配列を返すこと", () => {
    assert.deepEqual(parseFeedText("<html><body>Not found</body></html>"), []);
    assert.deepEqual(parseFeedText(""), []);
  });

  it("境界値: channel に item が1つも無いとき、空の配列を返すこと", () => {
    assert.deepEqual(parseFeedText(rssWithItems([])), []);
  });
});

describe("decodeFeed（文字コードの判定）", () => {
  it("正常系: XML 宣言の encoding が Shift_JIS のとき、Shift_JIS として読んでタイトルと URL が正しく取り出せること", () => {
    const bytes = oneItemFeed("Shift_JIS", NIHON_SJIS);
    assert.match(decodeFeed(bytes, "application/xml"), /<title>日本<\/title>/);
    const [a] = articlesFromFeed("ITmedia", "https://example.jp/feed", bytes, "", 5);
    assert.equal(a.title, "日本");
    assert.equal(a.url, "https://example.jp/1");
  });

  it("正常系: 本文が Shift_JIS で、XML 宣言が UTF-8、HTTP の charset が Shift_JIS のとき、HTTP の charset で読んでタイトルが文字化けしないこと", () => {
    const bytes = oneItemFeed("UTF-8", NIHON_SJIS);
    const [a] = articlesFromFeed("S", "https://example.jp/feed", bytes, 'text/xml; charset="Shift_JIS"', 5);
    assert.equal(a.title, "日本");
  });

  it("正常系: 本文が UTF-8 で XML 宣言が Shift_JIS のとき、HTTP の charset が utf-8 なら正しく読め、charset が無ければ XML 宣言どおりに読んで文字化けすること", () => {
    // UTF-8 の「日本」は Shift_JIS としてもエラーなく読めてしまうので、宣言が勝つと文字化けする
    const bytes = oneItemFeed("Shift_JIS", Array.from(Buffer.from("日本", "utf8")));
    assert.equal(articlesFromFeed("S", "https://example.jp/feed", bytes, "application/rss+xml; charset=utf-8", 5)[0].title, "日本");
    assert.equal(articlesFromFeed("S", "https://example.jp/feed", bytes, "", 5)[0].title, "譌･譛ｬ");
  });

  it("異常系: HTTP の charset（utf-8）で読めないとき、XML 宣言の encoding（Shift_JIS）で読んでタイトルが正しく取り出せること", () => {
    const bytes = oneItemFeed("Shift_JIS", NIHON_SJIS);
    assert.equal(articlesFromFeed("S", "https://example.jp/feed", bytes, "text/xml; charset=utf-8", 5)[0].title, "日本");
  });

  it("正常系: 先頭に UTF-8 の BOM があるとき、BOM が取り除かれてタイトルが読めること", () => {
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...Buffer.from("<rss><channel><item><title>BOM付き</title></item></channel></rss>")]);
    assert.equal(decodeFeed(bytes).charCodeAt(0), "<".charCodeAt(0));
    assert.equal(parseFeedText(decodeFeed(bytes))[0].title, "BOM付き");
  });

  it("異常系: charset の指定が無く UTF-8 としても読めないとき、windows-1252 として読むこと", () => {
    const bytes = new Uint8Array([...ascii("<rss><channel><item><title>"), ...NIHON_SJIS, ...ascii("</title></item></channel></rss>")]);
    assert.equal(parseFeedText(decodeFeed(bytes))[0].title, "“ú–{");
  });
});

describe("articlesFromFeed（件数と概要の長さの上限）", () => {
  const items = Array.from({ length: 7 }, (_, i) => `<item><title>Item ${i + 1}</title><link>https://e.com/${i + 1}</link></item>`);
  const bytes = new TextEncoder().encode(rssWithItems(items));

  it("正常系: 記事が上限より多いとき、先頭から上限の件数だけを返すこと", () => {
    assert.deepEqual(
      articlesFromFeed("S", "https://e.com/feed", bytes, "", 3).map((a) => a.title),
      ["Item 1", "Item 2", "Item 3"],
    );
  });

  it("境界値: 記事が上限より少ないとき、すべての記事を返すこと", () => {
    assert.equal(articlesFromFeed("S", "https://e.com/feed", bytes, "", 12).length, 7);
  });

  it("境界値: 上限が0のとき、空の配列を返すこと", () => {
    assert.deepEqual(articlesFromFeed("S", "https://e.com/feed", bytes, "", 0), []);
  });

  it("境界値: 概要が絵文字で2000文字を超えるとき、UTF-16 の単位ではなく文字（コードポイント）で数えて2000文字に切られること", () => {
    const longSummary = "😀".repeat(2500);
    const feed = new TextEncoder().encode(rssWithItems([`<item><title>t</title><description>${longSummary}</description></item>`]));
    const [a] = articlesFromFeed("S", "https://e.com/feed", feed, "", 5);
    assert.equal(Array.from(a.summary).length, 2000);
    assert.equal(a.summary.length, 4000);
    assert.equal(a.summary, "😀".repeat(2000));
  });

  it("境界値: 2000文字目の境目が UTF-16 ではサロゲートペアの途中に当たるとき、ペアを分けずに切られ、壊れた文字が残らないこと", () => {
    const summary = "a" + "😀".repeat(2000);
    const feed = new TextEncoder().encode(rssWithItems([`<item><description>${summary}</description></item>`]));
    const [a] = articlesFromFeed("S", "https://e.com/feed", feed, "", 5);
    assert.equal(a.summary, "a" + "😀".repeat(1999));
    assert.ok(a.summary.isWellFormed());
  });

  it("境界値: 概要がちょうど2000文字のとき、切られずにそのまま残ること", () => {
    const summary = "あ".repeat(1000) + "😀".repeat(1000);
    const feed = new TextEncoder().encode(rssWithItems([`<item><description>${summary}</description></item>`]));
    assert.equal(articlesFromFeed("S", "https://e.com/feed", feed, "", 5)[0].summary, summary);
  });
});

describe("resolveLink（相対 URL の解決）", () => {
  it("正常系: 絶対 URL や空文字のとき、そのまま返すこと", () => {
    assert.equal(resolveLink("https://a.example/x", "https://b.example/feed"), "https://a.example/x");
    assert.equal(resolveLink("mailto:a@example.com", "https://b.example/feed"), "mailto:a@example.com");
    assert.equal(resolveLink("", "https://b.example/feed"), "");
  });

  it("正常系: 相対 URL やスキーム省略の URL のとき、フィードの URL を基準にした絶対 URL を返すこと", () => {
    assert.equal(resolveLink("posts/1", "https://b.example/blog/feed.xml"), "https://b.example/blog/posts/1");
    assert.equal(resolveLink("/posts/1", "https://b.example/blog/feed.xml"), "https://b.example/posts/1");
    assert.equal(resolveLink("//c.example/p", "https://b.example/feed"), "https://c.example/p");
  });
});

// feedparser は要素を出てきた順に読む。最初の概要か本文が summary になり、2つ目以降は content 扱いになる。
// ただし media:description（画像の説明）は記事の内容ではないので読まない。本番のフィード（Google Research Blog）で、
// media:description が description より先に来て、さらに og の中に空の description がある記事があった
describe("parseFeedText（概要の選び方。要素の順番で決め、画像の説明は読まない）", () => {
  const ns = 'xmlns:media="http://search.yahoo.com/mrss/" xmlns:content="http://purl.org/rss/1.0/modules/content/"';
  const parse = (item: string) =>
    parseFeedText(`<?xml version="1.0"?><rss version="2.0" ${ns}><channel><title>t</title>${item}</channel></rss>`)[0]!;

  it("正常系: 入れ子の media:description が description より先にあるとき、description が概要になること", () => {
    const e = parse(
      '<item><title>a</title><media:content url="https://e.com/i.png"><media:description>Image caption</media:description></media:content><description>Real summary</description></item>',
    );
    assert.equal(e.summary, "Real summary");
  });

  it("正常系: media:description が description より後にあるとき、description が概要になること", () => {
    const e = parse("<item><description>Real summary</description><media:description>Image caption</media:description></item>");
    assert.equal(e.summary, "Real summary");
  });

  it("正常系: Google のブログのように media:description が先にあり、og の中の空の description が後から来るとき、最初の description が概要になること", () => {
    const e = parse(
      '<item><media:description>Caption</media:description><description>Real</description><og xmlns:og="http://ogp.me/ns#"><description/></og></item>',
    );
    assert.equal(e.summary, "Real");
  });

  it("境界値: media:description しか無いとき、概要は無いままになること", () => {
    const e = parse(
      '<item><title>a</title><media:content url="https://e.com/i.png"><media:description>Image caption</media:description></media:content></item>',
    );
    assert.equal(e.summary, undefined);
  });

  it("正常系: content:encoded が description より先にあるとき、content:encoded が概要になること", () => {
    const e = parse("<item><content:encoded><![CDATA[<p>Body</p>]]></content:encoded><description>Short</description></item>");
    assert.equal(e.summary, "<p>Body</p>");
  });

  it("正常系: description が2つあるとき、最初の description が概要になること", () => {
    const e = parse("<item><description>First</description><description>Second</description></item>");
    assert.equal(e.summary, "First");
  });
});
