// 過去のダイジェストを R2 から返す Worker
// 今日のページ（index.html）と style.css は静的アセットとして先に返されるので、
// ここに来るのはアセットに無いパスだけ。
//   /YYYY/MM/DD/  その日のページ（R2 の YYYY-MM-DD.html）
//   /archive/     日付の一覧

const DATE_PATH = /^\/(\d{4})\/(\d{2})\/(\d{2})(\/?)$/;
const HTML_KEY = /^(\d{4})-(\d{2})-(\d{2})\.html$/;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    const m = url.pathname.match(DATE_PATH);
    if (m) {
      if (!m[4]) return Response.redirect(`${url.origin}${url.pathname}/`, 301);
      const object = await env.ARCHIVE.get(`${m[1]}-${m[2]}-${m[3]}.html`);
      if (!object) return notFound();
      return new Response(object.body, {
        headers: { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=300" },
      });
    }

    if (url.pathname === "/archive") return Response.redirect(`${url.origin}/archive/`, 301);
    if (url.pathname === "/archive/") {
      return new Response(archivePage(await listDates(env.ARCHIVE)), {
        headers: { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=60" },
      });
    }

    return notFound();
  },
};

// R2 にある日付を新しい順に返す（[年, 月, 日] の配列）
async function listDates(bucket) {
  const dates = [];
  let cursor;
  do {
    const page = await bucket.list({ cursor });
    for (const { key } of page.objects) {
      const m = key.match(HTML_KEY);
      if (m) dates.push([m[1], m[2], m[3]]);
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return dates.sort().reverse();
}

// 一覧ページ。見た目は今日のページと同じ（style.css を共有）で、月ごとにカードにまとめる
function archivePage(dates) {
  const months = new Map();
  for (const [y, mo, d] of dates) {
    const label = `${y}年${mo}月`;
    if (!months.has(label)) months.set(label, []);
    months.get(label).push(`
                <li><a href="/${y}/${mo}/${d}/">${y}年${mo}月${d}日</a></li>`);
  }
  const cards = [...months]
    .map(([label, items]) => `
            <div class="card">
              <div class="card-header">${label}</div>
              <ul>${items.join("")}
              </ul>
            </div>`)
    .join("");
  const body = dates.length
    ? `
          <section>
            <h2>過去のダイジェスト<span class="count">${dates.length}日分</span></h2>
            <div class="cards">${cards}
            </div>
          </section>`
    : `
          <p class="lede">まだ保存されたダイジェストはありません。</p>`;

  return `<!DOCTYPE html>
<html lang="ja">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>過去のダイジェスト - 朝のニュースダイジェスト</title>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Noto+Sans+JP:wght@400;500;700&display=swap" rel="stylesheet">
  <link rel="stylesheet" href="/style.css">
</head>
<body>
  <a class="skip-link" href="#main">本文へスキップ</a>
  <header>
    <div class="header-inner">
      <div class="logo">Morning Digest</div>
    </div>
  </header>
  <main id="main">
    <p class="lede"><a href="/">今日のダイジェストへ</a></p>${body}
  </main>
  <footer>
    <div class="footer-inner">
      <span>Morning News Digest</span>
    </div>
  </footer>
</body>
</html>`;
}

function notFound() {
  return new Response("Not Found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
}
