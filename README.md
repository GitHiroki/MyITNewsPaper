# 🌅 Morning News Digest

- 毎朝6:37（JST）ごろにニュースを自動収集・AI要約して1ページのhtmlを作成するツール。
- 新聞のように朝読むことを想定している。

## 購読ソース

| カテゴリ | ソース |
|----------|--------|
| 技術 | Zenn トレンド, GitHub Trending, Hacker News, dev.to, gihyo.jp |
| AI・LLM | OpenAI Blog, Google Research Blog |
| セキュリティ | The Hacker News |
| 国内IT・ビジネス | ITmedia, 日経XTECH |

---

## 動作確認（手動実行）

Actionsの手動実行

## ローカルでのテスト実行

生成のコードは `digest/` の TypeScript で、Node.js 22.18 以上なら `.ts` をビルドせずにそのまま動かせる（詳しくは `digest/README.md`）。

### 依存関係インストール
- `cd digest && npm ci`

### 環境変数をセット
- `export ANTHROPIC_API_KEY="..."`
- （任意）`export CLAUDE_MODEL="claude-sonnet-4-6"` … サマリ生成のモデルを上書きする

### 実行
- リポジトリのルートで `node digest/src/main.ts`

### 確認
- `public/index.html`が出力されるので、ブラウザで開いて確認する（Cloudflare にはこの `public/` だけが公開される）

## カスタマイズ

### ソースを追加・削除する

1. `digest/src/fetch_news.ts` の `RSS_FEEDS` に追加する
2. `digest/src/summarize.ts` の `GROUPS` にソース名を追加する

### サマリ生成のモデルを変える

既定は `claude-haiku-4-5`。ニュース見出しの要約・翻訳という定型タスクなので Haiku で足りる、
という判断（コストは Sonnet の約1/3）。品質を上げたいときは `CLAUDE_MODEL` で上書きする。

GitHub Actions で変えるなら `morning_digest.yml` の `Generate digest HTML` ステップに
`CLAUDE_MODEL` を足す。

### Jev で記事を選別する（任意）

`TYPESAFE_API_KEY` を設定すると、各ソースから多めに候補（既定12件）を取得し、
Jev（TypeSafe AI）で「自分にとって読む価値」を0〜4でスコア化して、上位5件だけを Claude に要約させる。
スコアが2.0（「時間があれば」）未満の記事は残さない。ただし閾値で全部切れたソースは、スコア上位から5件を残す。
未設定なら従来どおり先頭5件をそのまま使う。

- 読者像は `interests.md` に書く。欲しい記事が落ちる／要らない記事が残るときはここを直す
- GitHub Actions で使うなら、リポジトリの Secrets に `TYPESAFE_API_KEY` を追加する
- 選別結果（スコアと採用記事）は Actions の Step Summary に出る
- 環境変数で調整できる：`FETCH_PER_SOURCE`（候補数）、`KEEP_PER_SOURCE`（残す数）、`JEV_MIN_SCORE`（残す最低スコア、既定 `2.0`）、`JEV_MODEL`（例 `jev-1.13.0` でピン留め）

### 英語ソースの要約の厚さ

Hacker News・dev.to・The Hacker News・OpenAI Blog・Google Research Blog は、原文を開かずに済むよう
summary を3〜4文（何の話か／要点／誰に関係するか）で書かせている。本文を読みたいときはブラウザ翻訳を使う前提で、全文翻訳はしない。

- 対象ソースは `digest/src/summarize.ts` の `ENGLISH_SOURCES`、プロンプトは `ENGLISH_SYSTEM_PROMPT`
- モデルに渡す概要の長さは `ENGLISH_SUMMARY_INPUT_CHARS`（英語）／`SUMMARY_INPUT_CHARS`（その他）
- hnrss のように概要が無いフィードは、話を盛らないよう短い要約のままになる

### 通知時間を変える

毎朝の起動は GitHub の `schedule` ではなく、Cloudflare Workers の Cron Trigger（Worker 名 `myitnewspaper-cron`）から
`morning_digest.yml` を `workflow_dispatch` で呼んでいる（GitHub の `schedule` は数時間遅れるため）。
時刻を変えるときは、Cloudflare ダッシュボードでこの Worker の Cron Trigger を変える。cron は UTC で書く。

```text
# 例：8時に変更（UTC 23:00）
0 23 * * *
```

この Worker のコードと設定手順はリポジトリには置かず、GitHub の Issue に残してある。



## 公開先

Cloudflare Workers で `https://itnewspaper.dassimen.dev/` に公開している（設定は `wrangler.jsonc`）。

## 過去分の保存

毎回の実行で、その日の分を R2 のバケット `myitnewspaper-archive` に `YYYY-MM-DD.html`（ページ）と `YYYY-MM-DD.json`（記事データ）で残す。
同じ日に何度か実行したときは最後の分で上書きされる。

- 日付ページ: `/YYYY/MM/DD/`、一覧: `/archive/`（`src/worker.js` が R2 から返す）

記事データ JSON の形：

```jsonc
{
  "version": 1,
  "date": "2026-12-09",
  "generated_at": "2026-12-09T06:38:12+09:00",
  "status": "ok",            // ok | degraded | fatal（サマリ生成の結果）
  "reason": "",
  "jev": { "status": "ok", "model": "jev-latest", "min_score": 2.0 },  // 選別しなかった日は status "disabled"、他は null
  "sources": [
    {
      "name": "Hacker News",
      "group": "技術",
      "summary_status": "ok",  // ok | failed | skipped
      "reason": "",
      "articles": [
        {
          "title": "元のタイトル",
          "title_ja": "日本語タイトル",
          "url": "https://...",
          "summary": "要約",
          "published": "Tue, 08 Dec 2026 21:00:00 +0000",  // 無ければ null
          "jev_score": 3.2  // 選別しなかったとき・判定に失敗したときは null
        }
      ]
    }
  ]
}
```

## デザイン

ページの見た目は [デジタル庁デザインシステム（DADS）](https://design.digital.go.jp/dads/) に準拠しています。
色・角丸・フォントの値は `@digital-go-jp/design-tokens` v2.0.1 から引用し、
`templates/style.css` に CSS 変数としてまとめてあります。
ページの HTML は `templates/*.html` にあり、`digest/src/render.ts` が `{{name}}` の部分に値を差し込んで組み立てます。

- レイアウトはグループ別のカード。ヘッダーは白地に下 2px の青い線
- キーカラーは Blue-900 `#0017c1`（ダークでは `#9db4ff`）。リンクはキーカラー、ホバーで下線
- ライト／ダークは OS の設定に合わせて切り替わる
- 書体は Noto Sans JP に統一
- 「本文へスキップ」リンクとフォーカスインジケーターを用意
- 過去分の一覧ページ（`src/worker.js`）も同じ `style.css` を読むので、クラス名を変えるときは合わせて直す

## サマリ生成に失敗したとき

AI 要約が作れなくても、**タイトル一覧だけのページは毎朝公開する**方針です。
そのうえで、劣化は必ず通知で分かるようにしています。

| status | 意味 | Slack 通知 |
|---|---|---|
| `ok` | 全ソースで要約に成功 | 📰 通常の更新通知 |
| `degraded` | 一部のソースだけ失敗 | ⚠️ 成功/失敗の件数と失敗ソース名 |
| `fatal` | 回復不能なエラー（クレジット残高不足・認証エラー）で全滅 | ⚠️ 理由（例: APIクレジット残高不足）とページ/run URL |

- `fatal` のときは、1ソース目で打ち切って残りのソースは API を叩きません。
- `degraded` / `fatal` のときは `index.html` の先頭に警告バナーが出ます。
- Actions の Step Summary にソース別の OK / NG / SKIP 表が出ます。
- レート制限や 5xx などの一時的なエラーは、指数バックオフで最大3回まで再試行します。

### クレジット残高が切れたら

自動チャージは行いません。上記の `fatal` 通知を受け取ったら、
[Plans & Billing](https://console.anthropic.com/settings/billing) から**手動でチャージ**してください。
