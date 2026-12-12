# digest

MyITNewsPaper のダイジェストを作る TypeScript のコード。GitHub Actions で動かす。

| ファイル | 中身 |
|---|---|
| `src/fetch_news.ts` | ニュースの取得（GitHub Trending と各 RSS フィード） |
| `src/feed.ts` | RSS 2.0 / RSS 1.0（RDF）/ Atom の解析と文字コードの判定 |
| `src/score.ts` | Jev による記事の採点と、ソースごとに残す記事の選別 |

## 動かし方

Node.js 22.18 以上（Actions では 24）で、`.ts` をビルドせずにそのまま実行する。

```bash
cd digest
npm ci
npm run fetch      # 取得した記事のタイトルを並べる
npm test           # テスト（保存したフィードで確かめる。ネットワークは使わない）
npm run typecheck  # 型チェック
```

## テストの名前

`describe` は「関数名（何を確かめるか）」、`it` は「正常系・異常系・境界値: 〈条件〉とき、〈確かめる結果〉こと」の形で、日本語で書く。名前を読むだけで、どんな条件で何を確かめているかが分かるようにする。条件を付けないものは「〈確かめる結果〉であること」と書く。

```ts
describe("fetchRss（RSS フィードの取得）", () => {
  it("異常系: 取得で例外が起きたとき、警告を出して空の配列を返すこと", async () => {
```
