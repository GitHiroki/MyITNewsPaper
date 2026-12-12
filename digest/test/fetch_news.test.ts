/**
 * fetch_news.ts のテスト（GitHub Trending の解析、全ソースの取得、件数の設定）
 * ネットワークには出ず、URL ごとに fixtures を返す偽の Fetcher を使う
 */

import { describe, it, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  GITHUB_TRENDING_URL,
  RSS_FEEDS,
  fetchAllNews,
  fetchGithubTrending,
  fetchRss,
  maxArticlesPerSource,
  parseTrending,
  type FetchResult,
  type Fetcher,
} from "../src/fetch_news.ts";

function fixture(name: string): Uint8Array {
  return new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));
}

const TRENDING_HTML = new TextDecoder().decode(fixture("trending.html"));

function ok(body: Uint8Array | string, contentType = "application/xml; charset=utf-8", status = 200): FetchResult {
  return { status, contentType, body: typeof body === "string" ? new TextEncoder().encode(body) : body };
}

function rssWithTitles(prefix: string, count: number): string {
  const items = Array.from(
    { length: count },
    (_, i) => `<item><title>${prefix} ${i + 1}</title><link>https://example.com/${encodeURIComponent(prefix)}/${i + 1}</link></item>`,
  );
  return `<?xml version="1.0"?><rss version="2.0"><channel><title>${prefix}</title>${items.join("")}</channel></rss>`;
}

interface Call {
  url: string;
  headers: Record<string, string>;
  timeoutMs: number;
}

/** URL ごとの応答（または投げる例外）を決めた偽の Fetcher と、呼ばれた記録を返す */
function fakeFetcher(routes: Record<string, FetchResult | Error>): { fetcher: Fetcher; calls: Call[] } {
  const calls: Call[] = [];
  const fetcher: Fetcher = async (url, headers, timeoutMs) => {
    calls.push({ url, headers, timeoutMs });
    const route = routes[url];
    if (route === undefined) throw new Error(`unexpected URL in test: ${url}`);
    if (route instanceof Error) throw route;
    return route;
  };
  return { fetcher, calls };
}

/** すべてのソースが記事を返す基本の応答 */
function allRoutes(): Record<string, FetchResult | Error> {
  const routes: Record<string, FetchResult | Error> = {
    [GITHUB_TRENDING_URL]: ok(TRENDING_HTML, "text/html; charset=utf-8"),
  };
  for (const [name, url] of Object.entries(RSS_FEEDS)) routes[url] = ok(rssWithTitles(name, 8));
  routes[RSS_FEEDS["日経XTECH"]] = ok(fixture("rss1.rdf"), "application/rdf+xml");
  routes[RSS_FEEDS["Google Research Blog"]] = ok(fixture("atom.xml"), "application/atom+xml");
  return routes;
}

describe("parseTrending（GitHub Trending の HTML の解析）", () => {
  it("正常系: Trending のページを読んだとき、h2 から owner/repo の名前が取り出され、説明の連続する空白が1つにまとまること", () => {
    assert.deepEqual(parseTrending(TRENDING_HTML, 10), [
      { name: "owner-one/repo-one", description: "A fast & friendly tool for things" },
      { name: "owner-two/repo-two", description: "" },
      { name: "owner-three/repo.three", description: "日本語の説明 <3" },
    ]);
  });

  it("境界値: リポジトリが上限より多いとき、上限の件数だけを返し、上限が0のときは空の配列を返すこと", () => {
    assert.deepEqual(
      parseTrending(TRENDING_HTML, 2).map((r) => r.name),
      ["owner-one/repo-one", "owner-two/repo-two"],
    );
    assert.deepEqual(parseTrending(TRENDING_HTML, 0), []);
  });

  it("正常系: 説明のあるリポジトリの次に説明の無いリポジトリがあるとき、前の説明を引き継がず説明が空になること", () => {
    const html = `
      <article class="Box-row"><h2 class="h3 lh-condensed"><a>a / one</a></h2><p class="col-9 color-fg-muted my-1">First</p></article>
      <article class="Box-row"><h2 class="h3 lh-condensed"><a>b / two</a></h2></article>`;
    assert.deepEqual(parseTrending(html, 5), [
      { name: "a/one", description: "First" },
      { name: "b/two", description: "" },
    ]);
  });

  it("正常系: article に Box-row が無い、h2 に lh-condensed が無い、p に col-9 が無いとき、その要素は読まれないこと", () => {
    const html = `
      <article class="other"><h2 class="h3 lh-condensed"><a>x / y</a></h2></article>
      <article class="Box-row"><h2 class="h3"><a>no / condensed</a></h2></article>
      <article class="Box-row"><h2 class="lh-condensed"><a>c / three</a></h2><p class="color-fg-muted">not col-9</p></article>`;
    assert.deepEqual(parseTrending(html, 5), [{ name: "c/three", description: "" }]);
  });

  it("異常系: リポジトリの行が無いページのとき、空の配列を返すこと", () => {
    assert.deepEqual(parseTrending("<html><body><p>Rate limited</p></body></html>", 5), []);
  });
});

describe("fetchGithubTrending（GitHub Trending の取得）", () => {
  beforeEach(() => {
    mock.method(console, "log", () => {});
  });
  afterEach(() => {
    mock.restoreAll();
  });

  it("正常系: 取得に成功したとき、リポジトリが GitHub の URL 付きの記事になり、ブラウザの User-Agent と10秒のタイムアウトで1回だけ取得すること", async () => {
    const { fetcher, calls } = fakeFetcher({ [GITHUB_TRENDING_URL]: ok(TRENDING_HTML, "text/html; charset=utf-8") });
    const articles = await fetchGithubTrending(fetcher, 2);
    assert.deepEqual(articles, [
      {
        source: "GitHub Trending",
        title: "owner-one/repo-one",
        url: "https://github.com/owner-one/repo-one",
        summary: "A fast & friendly tool for things",
        published: "",
      },
      {
        source: "GitHub Trending",
        title: "owner-two/repo-two",
        url: "https://github.com/owner-two/repo-two",
        summary: "",
        published: "",
      },
    ]);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].headers["User-Agent"], "Mozilla/5.0");
    assert.equal(calls[0].timeoutMs, 10_000);
  });

  it("異常系: HTTP エラー（500）のとき、警告を1回出して空の配列を返すこと", async () => {
    const log = mock.method(console, "log", () => {});
    const { fetcher } = fakeFetcher({ [GITHUB_TRENDING_URL]: ok(TRENDING_HTML, "text/html", 500) });
    assert.deepEqual(await fetchGithubTrending(fetcher, 5), []);
    assert.equal(log.mock.callCount(), 1);
    assert.match(String(log.mock.calls[0].arguments[0]), /GitHub Trending の取得失敗: 500/);
  });

  it("異常系: 取得で例外が起きたとき、空の配列を返すこと", async () => {
    const { fetcher } = fakeFetcher({ [GITHUB_TRENDING_URL]: new Error("timeout") });
    assert.deepEqual(await fetchGithubTrending(fetcher, 5), []);
  });
});

describe("fetchRss（RSS フィードの取得）", () => {
  beforeEach(() => {
    mock.method(console, "log", () => {});
  });
  afterEach(() => {
    mock.restoreAll();
  });

  it("正常系: 記事が上限より多いとき、上限の件数で切られ、feedparser と同じ User-Agent と Accept のヘッダを送ること", async () => {
    const url = "https://example.com/feed";
    const { fetcher, calls } = fakeFetcher({ [url]: ok(rssWithTitles("X", 8)) });
    const articles = await fetchRss("X", url, fetcher, 3);
    assert.deepEqual(
      articles.map((a) => a.title),
      ["X 1", "X 2", "X 3"],
    );
    assert.match(calls[0].headers["User-Agent"], /^feedparser\//);
    assert.match(calls[0].headers.Accept, /application\/rss\+xml/);
  });

  it("異常系: HTTP エラー（404）でも本文がフィードのとき、feedparser と同じく本文を解析して記事を返すこと", async () => {
    const url = "https://example.com/feed";
    const { fetcher } = fakeFetcher({ [url]: ok(rssWithTitles("Y", 2), "application/xml", 404) });
    assert.equal((await fetchRss("Y", url, fetcher, 5)).length, 2);
  });

  it("異常系: 取得で例外が起きたとき、警告を出して空の配列を返すこと", async () => {
    const log = mock.method(console, "log", () => {});
    const url = "https://example.com/feed";
    const { fetcher } = fakeFetcher({ [url]: new Error("ECONNRESET") });
    assert.deepEqual(await fetchRss("Z", url, fetcher, 5), []);
    assert.match(String(log.mock.calls[0].arguments[0]), /Z の取得失敗: ECONNRESET/);
  });
});

describe("fetchAllNews（全ソースの取得）", () => {
  beforeEach(() => {
    mock.method(console, "log", () => {});
  });
  afterEach(() => {
    mock.restoreAll();
  });

  it("正常系: 全ソースを取得したとき、GitHub Trending が先頭で、その後に RSS_FEEDS の順でソースが並ぶこと", async () => {
    const { fetcher, calls } = fakeFetcher(allRoutes());
    const news = await fetchAllNews(fetcher, 5);
    assert.deepEqual(Object.keys(news), ["GitHub Trending", ...Object.keys(RSS_FEEDS)]);
    assert.deepEqual(
      calls.map((c) => c.url),
      [GITHUB_TRENDING_URL, ...Object.values(RSS_FEEDS)],
    );
  });

  it("正常系: 上限を2件にしたとき、どのソースも2件以下になり、どの記事にもそのソース名が入ること", async () => {
    const { fetcher } = fakeFetcher(allRoutes());
    const news = await fetchAllNews(fetcher, 2);
    for (const [source, articles] of Object.entries(news)) {
      assert.ok(articles.length <= 2, source);
      assert.ok(
        articles.every((a) => a.source === source),
        source,
      );
    }
    assert.equal(news["Zenn トレンド"].length, 2);
    assert.equal(news["GitHub Trending"].length, 2);
    assert.equal(news["日経XTECH"][0].title, "生成AIの最新動向 & 活用事例");
    assert.equal(news["Google Research Blog"][0].url, "https://blog.example.org/2026/12/one");
  });

  it("正常系: 記事が0件のソースがあるとき、そのソースが結果に入らないこと", async () => {
    const routes = allRoutes();
    routes[RSS_FEEDS["dev.to"]] = ok(rssWithTitles("empty", 0));
    routes[RSS_FEEDS["OpenAI Blog"]] = ok("<html><body>Forbidden</body></html>", "text/html", 403);
    routes[RSS_FEEDS["gihyo.jp"]] = ok("not xml at all <<<", "text/plain");
    const { fetcher } = fakeFetcher(routes);
    const news = await fetchAllNews(fetcher, 5);
    const keys = Object.keys(news);
    assert.ok(!keys.includes("dev.to"));
    assert.ok(!keys.includes("OpenAI Blog"));
    assert.ok(!keys.includes("gihyo.jp"));
    assert.deepEqual(
      keys,
      ["GitHub Trending", ...Object.keys(RSS_FEEDS)].filter((k) => !["dev.to", "OpenAI Blog", "gihyo.jp"].includes(k)),
    );
  });

  it("異常系: 1つのフィードの取得で例外が起きたとき、そのフィードだけが結果から落ち、残りのフィードは取得されること", async () => {
    const routes = allRoutes();
    routes[RSS_FEEDS["Hacker News"]] = new Error("network down");
    const { fetcher, calls } = fakeFetcher(routes);
    const news = await fetchAllNews(fetcher, 5);
    assert.deepEqual(
      Object.keys(news),
      ["GitHub Trending", ...Object.keys(RSS_FEEDS).filter((k) => k !== "Hacker News")],
    );
    // 失敗したあとも残りのフィードを取りに行く
    assert.equal(calls.length, 1 + Object.keys(RSS_FEEDS).length);
  });

  it("異常系: GitHub Trending が HTTP 500 を返したとき、Trending だけが結果から落ちること", async () => {
    const routes = allRoutes();
    routes[GITHUB_TRENDING_URL] = ok(TRENDING_HTML, "text/html; charset=utf-8", 500);
    const { fetcher } = fakeFetcher(routes);
    const news = await fetchAllNews(fetcher, 5);
    assert.deepEqual(Object.keys(news), Object.keys(RSS_FEEDS));
  });

  it("異常系: すべてのソースが失敗したとき、空のオブジェクトを返すこと", async () => {
    const routes: Record<string, FetchResult | Error> = { [GITHUB_TRENDING_URL]: new Error("down") };
    for (const url of Object.values(RSS_FEEDS)) routes[url] = new Error("down");
    const { fetcher } = fakeFetcher(routes);
    assert.deepEqual(await fetchAllNews(fetcher, 5), {});
  });
});

describe("maxArticlesPerSource（ソースごとの取得件数）", () => {
  it("正常系: Jev のキーが無いとき、取得件数が5件になること", () => {
    assert.equal(maxArticlesPerSource({}), 5);
  });

  it("正常系: TYPESAFE_API_KEY か JEV_API_KEY のどちらかがあるとき、取得件数が12件になること", () => {
    assert.equal(maxArticlesPerSource({ TYPESAFE_API_KEY: "key" }), 12);
    assert.equal(maxArticlesPerSource({ JEV_API_KEY: "key" }), 12);
    assert.equal(maxArticlesPerSource({ TYPESAFE_API_KEY: "a", JEV_API_KEY: "b" }), 12);
  });

  it("境界値: キーが空文字のとき、キーが無いものとして取得件数が5件になること", () => {
    assert.equal(maxArticlesPerSource({ TYPESAFE_API_KEY: "", JEV_API_KEY: "" }), 5);
  });

  it("正常系: FETCH_PER_SOURCE があるとき、キーの有無にかかわらずその件数になること", () => {
    assert.equal(maxArticlesPerSource({ FETCH_PER_SOURCE: "7" }), 7);
    assert.equal(maxArticlesPerSource({ FETCH_PER_SOURCE: "3", TYPESAFE_API_KEY: "key" }), 3);
    assert.equal(maxArticlesPerSource({ FETCH_PER_SOURCE: "20", JEV_API_KEY: "key" }), 20);
  });

  it("正常系: 引数が無いとき、process.env の値から取得件数が決まること", () => {
    const saved = { ...process.env };
    try {
      delete process.env.TYPESAFE_API_KEY;
      delete process.env.JEV_API_KEY;
      delete process.env.FETCH_PER_SOURCE;
      assert.equal(maxArticlesPerSource(), 5);
      process.env.JEV_API_KEY = "key";
      assert.equal(maxArticlesPerSource(), 12);
      process.env.FETCH_PER_SOURCE = "9";
      assert.equal(maxArticlesPerSource(), 9);
    } finally {
      for (const key of ["TYPESAFE_API_KEY", "JEV_API_KEY", "FETCH_PER_SOURCE"]) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
      }
    }
  });
});
