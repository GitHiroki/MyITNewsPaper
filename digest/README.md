# digest

MyITNewsPaper のダイジェストを作る TypeScript のコード。GitHub Actions で動かす。

| ファイル | 中身 |
|---|---|
| `src/main.ts` | 1日分の生成の入口（取得 → Jev の選別 → 要約 → ページと過去分の書き出し → Actions への出力） |
| `src/fetch_news.ts` | ニュースの取得（GitHub Trending と各 RSS フィード） |
| `src/feed.ts` | RSS 2.0 / RSS 1.0（RDF）/ Atom の解析と文字コードの判定 |
| `src/score.ts` | Jev による記事の採点と、ソースごとに残す記事の選別 |
| `src/summarize.ts` | Claude API による要約・翻訳、失敗時のフォールバックと再試行、結果レポート |
| `src/render.ts` | リポジトリの `templates/` を使った1日分の HTML ページ |
| `src/archive.ts` | 過去分として残す HTML と記事データ JSON の書き出し |
| `src/format/` | 各モジュールで共通に使う書式の道具。過去分の JSON やページ、Step Summary の書式をこれまでと同じ形に保つ |
| `src/format/text.ts` | 空白の扱い（区切り、まとめ、前後の除去）と、先頭 n 文字の切り出し |
| `src/format/html_text.ts` | HTML の文字参照の書き出しと読み戻し、HTML から1行の文字列への変換 |
| `src/format/number_format.ts` | 数値の書き方（小数の最短表記、桁を決めた小数、3桁ごとのカンマ） |
| `src/format/number_parse.ts` | 文字列（環境変数や Jev の応答）から数値への読み取り |
| `src/format/json.ts` | 整数と小数を区別する JSON の読み取り（要約の応答）と書き出し（過去分） |
| `src/format/literal.ts` | 値のリテラル表記（`'abc'`、`None`、`[1, 2]`）。失敗理由やエラーのメッセージに使う |
| `src/format/named_error.ts` | 種類の名前（`ValueError`、`KeyError` など）を持つエラー |

## 動かし方

Node.js 22.18 以上（Actions では 24）で、`.ts` をビルドせずにそのまま実行する。

```bash
cd digest
npm ci
npm run fetch      # 取得した記事のタイトルを並べる
npm test           # テスト（保存したフィードと偽の Claude で確かめる。ネットワークは使わない）
npm run typecheck  # 型チェック
```

### 1日分の生成

リポジトリのルートで実行する。出力先はカレントディレクトリからの相対パスになる。

```bash
node digest/src/main.ts      # または digest/ で npm run generate
```

| 出力 | 中身 |
|---|---|
| `public/index.html` | 今日のページ |
| `public/style.css` | 過去分の一覧ページ（Worker）が読むスタイル。`templates/style.css` と同じ |
| `archive/YYYY-MM-DD.html` / `.json` | 過去分として残すページと記事データ |
| `GITHUB_OUTPUT` / `GITHUB_STEP_SUMMARY` | 環境変数で場所が渡されたときだけ、結果と OK/NG 表を追記する |

| 環境変数 | 意味 |
|---|---|
| `ANTHROPIC_API_KEY` | Claude API のキー（必須。無ければ要約せず、タイトルだけのページを出す） |
| `CLAUDE_MODEL` | 要約のモデル（既定 `claude-haiku-4-5`） |
| `TYPESAFE_API_KEY` | Jev のキー。あるときだけ記事を採点して選別する |
| `FETCH_PER_SOURCE` / `KEEP_PER_SOURCE` / `JEV_MIN_SCORE` / `JEV_MODEL` | 取得する候補数 / 残す数 / 残す最低スコア / Jev のモデル |

要約に失敗してもページは必ず出し、終了コード 0 で終わる。失敗の内容はページの警告バナー、
`GITHUB_OUTPUT` の `status`（`ok` / `degraded` / `fatal`）と `reason`、Step Summary の表に出る。
API キーの誤りやクレジット残高の不足のように回復できないエラーが起きたときは、残りのソースは API を呼ばずにタイトルだけにする。

### ページの見た目の確認

Claude API を呼ばずにサンプルデータでページを描画してスクリーンショットを撮る手順は、
`.claude/skills/digest-preview/SKILL.md` にある。描画のスクリプト（`scripts/render.mts`）は `src/render.ts` の `buildHtml` を
偽の Claude クライアントで呼ぶので、`buildHtml` や `summarize.ts` の `GROUPS` を変えたときはこちらも合わせて動かす。

## テストの名前

`describe` は「関数名（何を確かめるか）」、`it` は「正常系・異常系・境界値: 〈条件〉とき、〈確かめる結果〉こと」の形で、日本語で書く。名前を読むだけで、どんな条件で何を確かめているかが分かるようにする。条件を付けないものは「〈確かめる結果〉であること」と書く。

```ts
describe("fetchRss（RSS フィードの取得）", () => {
  it("異常系: 取得で例外が起きたとき、警告を出して空の配列を返すこと", async () => {
```
