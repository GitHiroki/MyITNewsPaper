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

describe("parseTrending", () => {
  it("reads owner/repo from the h2 and collapses whitespace in the description", () => {
    assert.deepEqual(parseTrending(TRENDING_HTML, 10), [
      { name: "owner-one/repo-one", description: "A fast & friendly tool for things" },
      { name: "owner-two/repo-two", description: "" },
      { name: "owner-three/repo.three", description: "日本語の説明 <3" },
    ]);
  });

  it("stops at limit", () => {
    assert.deepEqual(
      parseTrending(TRENDING_HTML, 2).map((r) => r.name),
      ["owner-one/repo-one", "owner-two/repo-two"],
    );
    assert.deepEqual(parseTrending(TRENDING_HTML, 0), []);
  });

  it("does not carry a description over to the next article", () => {
    const html = `
      <article class="Box-row"><h2 class="h3 lh-condensed"><a>a / one</a></h2><p class="col-9 color-fg-muted my-1">First</p></article>
      <article class="Box-row"><h2 class="h3 lh-condensed"><a>b / two</a></h2></article>`;
    assert.deepEqual(parseTrending(html, 5), [
      { name: "a/one", description: "First" },
      { name: "b/two", description: "" },
    ]);
  });

  it("ignores h2 and p outside the expected classes, and articles without Box-row", () => {
    const html = `
      <article class="other"><h2 class="h3 lh-condensed"><a>x / y</a></h2></article>
      <article class="Box-row"><h2 class="h3"><a>no / condensed</a></h2></article>
      <article class="Box-row"><h2 class="lh-condensed"><a>c / three</a></h2><p class="color-fg-muted">not col-9</p></article>`;
    assert.deepEqual(parseTrending(html, 5), [{ name: "c/three", description: "" }]);
  });

  it("returns nothing for a page without trending rows", () => {
    assert.deepEqual(parseTrending("<html><body><p>Rate limited</p></body></html>", 5), []);
  });
});

describe("fetchGithubTrending", () => {
  beforeEach(() => {
    mock.method(console, "log", () => {});
  });
  afterEach(() => {
    mock.restoreAll();
  });

  it("turns repositories into articles with GitHub URLs and sends a browser User-Agent", async () => {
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

  it("returns nothing and warns on HTTP errors", async () => {
    const log = mock.method(console, "log", () => {});
    const { fetcher } = fakeFetcher({ [GITHUB_TRENDING_URL]: ok(TRENDING_HTML, "text/html", 500) });
    assert.deepEqual(await fetchGithubTrending(fetcher, 5), []);
    assert.equal(log.mock.callCount(), 1);
    assert.match(String(log.mock.calls[0].arguments[0]), /GitHub Trending の取得失敗: 500/);
  });

  it("returns nothing when the fetcher throws", async () => {
    const { fetcher } = fakeFetcher({ [GITHUB_TRENDING_URL]: new Error("timeout") });
    assert.deepEqual(await fetchGithubTrending(fetcher, 5), []);
  });
});

describe("fetchRss", () => {
  beforeEach(() => {
    mock.method(console, "log", () => {});
  });
  afterEach(() => {
    mock.restoreAll();
  });

  it("sends the feedparser headers and applies the limit", async () => {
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

  it("still parses the body of an HTTP error, as feedparser does", async () => {
    const url = "https://example.com/feed";
    const { fetcher } = fakeFetcher({ [url]: ok(rssWithTitles("Y", 2), "application/xml", 404) });
    assert.equal((await fetchRss("Y", url, fetcher, 5)).length, 2);
  });

  it("returns nothing and warns when the fetcher throws", async () => {
    const log = mock.method(console, "log", () => {});
    const url = "https://example.com/feed";
    const { fetcher } = fakeFetcher({ [url]: new Error("ECONNRESET") });
    assert.deepEqual(await fetchRss("Z", url, fetcher, 5), []);
    assert.match(String(log.mock.calls[0].arguments[0]), /Z の取得失敗: ECONNRESET/);
  });
});

describe("fetchAllNews", () => {
  beforeEach(() => {
    mock.method(console, "log", () => {});
  });
  afterEach(() => {
    mock.restoreAll();
  });

  it("returns GitHub Trending first, then the feeds in RSS_FEEDS order", async () => {
    const { fetcher, calls } = fakeFetcher(allRoutes());
    const news = await fetchAllNews(fetcher, 5);
    assert.deepEqual(Object.keys(news), ["GitHub Trending", ...Object.keys(RSS_FEEDS)]);
    assert.deepEqual(
      calls.map((c) => c.url),
      [GITHUB_TRENDING_URL, ...Object.values(RSS_FEEDS)],
    );
  });

  it("applies the per-source limit to every source and labels articles with their source", async () => {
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

  it("omits sources that produced no articles", async () => {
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

  it("drops only the feed whose fetch throws", async () => {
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

  it("drops GitHub Trending when it answers HTTP 500 but keeps the feeds", async () => {
    const routes = allRoutes();
    routes[GITHUB_TRENDING_URL] = ok(TRENDING_HTML, "text/html; charset=utf-8", 500);
    const { fetcher } = fakeFetcher(routes);
    const news = await fetchAllNews(fetcher, 5);
    assert.deepEqual(Object.keys(news), Object.keys(RSS_FEEDS));
  });

  it("returns an empty object when every source fails", async () => {
    const routes: Record<string, FetchResult | Error> = { [GITHUB_TRENDING_URL]: new Error("down") };
    for (const url of Object.values(RSS_FEEDS)) routes[url] = new Error("down");
    const { fetcher } = fakeFetcher(routes);
    assert.deepEqual(await fetchAllNews(fetcher, 5), {});
  });
});

describe("maxArticlesPerSource", () => {
  it("is 5 without a Jev key", () => {
    assert.equal(maxArticlesPerSource({}), 5);
  });

  it("is 12 with TYPESAFE_API_KEY or JEV_API_KEY", () => {
    assert.equal(maxArticlesPerSource({ TYPESAFE_API_KEY: "key" }), 12);
    assert.equal(maxArticlesPerSource({ JEV_API_KEY: "key" }), 12);
    assert.equal(maxArticlesPerSource({ TYPESAFE_API_KEY: "a", JEV_API_KEY: "b" }), 12);
  });

  it("treats an empty key as no key", () => {
    assert.equal(maxArticlesPerSource({ TYPESAFE_API_KEY: "", JEV_API_KEY: "" }), 5);
  });

  it("lets FETCH_PER_SOURCE override both defaults", () => {
    assert.equal(maxArticlesPerSource({ FETCH_PER_SOURCE: "7" }), 7);
    assert.equal(maxArticlesPerSource({ FETCH_PER_SOURCE: "3", TYPESAFE_API_KEY: "key" }), 3);
    assert.equal(maxArticlesPerSource({ FETCH_PER_SOURCE: "20", JEV_API_KEY: "key" }), 20);
  });

  it("reads process.env by default", () => {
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
