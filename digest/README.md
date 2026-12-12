# digest（TypeScript 版）

ダイジェスト生成を TypeScript に書き直している途中のコード（#45）。#52 でワークフローを切り替えるまで、毎朝の実行は Python 版（リポジトリ直下の `*.py`）のまま。

| 段階 | 中身 | 状態 |
|---|---|---|
| #49 | ニュース取得（`fetch_news.py` → `src/fetch_news.ts`、`src/feed.ts`） | この PR |
| #50 | Jev 採点（`score.py`） | 未着手 |
| #51 | 要約とページ作り（`summarize.py` / `archive.py` / `main.py`） | 未着手 |
| #52 | ワークフローの切り替えと Python の片付け | 未着手 |

## 動かし方

Node.js 22.18 以上（Actions では 24）で、`.ts` をビルドせずにそのまま実行する。

```bash
cd digest
npm ci
npm run fetch      # 取得した記事のタイトルを並べる（python fetch_news.py と同じ）
npm test           # テスト（保存したフィードで確かめる。ネットワークは使わない）
npm run typecheck  # 型チェック
```

## Python 版との比較

`.github/workflows/ts_check.yml` が PR ごとに、各ソースの応答を一度だけ取得して保存し、同じ中身を Python 版と TS 版に通して比べる（`compare/`）。結果は Actions の Step Summary と注釈に出る。
