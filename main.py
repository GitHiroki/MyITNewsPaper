"""
main.py
朝のニュースダイジェスト - エントリーポイント

使い方:
  python main.py  # HTML生成（Slack通知はGitHub Actionsが行う）

サマリ生成に失敗してもページは必ず出力し、exit 0 で終了する。
そのかわり生成結果を GITHUB_OUTPUT / GITHUB_STEP_SUMMARY に書き出し、
ワークフロー側が劣化を検知して通知できるようにする。
"""

import os
from datetime import datetime

import archive
import score
from fetch_news import fetch_all_news
from summarize import JST, STYLE, DigestReport, render_html, summarize_all

# Cloudflare にはこのディレクトリだけを公開する（ソース一式を配信しないため）
OUTPUT_DIR = "public"
OUTPUT_FILE = os.path.join(OUTPUT_DIR, "index.html")
# 過去分の一覧ページ（Worker が作る）が読み込むスタイル。今日のページと同じもの
STYLE_FILE = os.path.join(OUTPUT_DIR, "style.css")


def _oneline(text: str) -> str:
    """GITHUB_OUTPUT に安全に書ける1行文字列にする"""
    return " ".join(text.split())


def write_github_output(report: DigestReport, date: str) -> None:
    """build ジョブの outputs 経由で deploy ジョブへ結果を渡す"""
    path = os.environ.get("GITHUB_OUTPUT")
    if not path:
        return

    failed = ", ".join(name for name, _ in report.failures)
    if report.skipped:
        failed = ", ".join(filter(None, [failed, f"(未処理: {', '.join(report.skipped)})"]))

    values = {
        "date": date,
        "status": report.status,
        "reason": _oneline(report.reason),
        "ok_sources": str(report.ok_sources),
        "total_sources": str(report.total_sources),
        "failed_sources": _oneline(failed),
    }
    with open(path, "a", encoding="utf-8") as f:
        for key, value in values.items():
            f.write(f"{key}={value}\n")


def write_step_summary(report: DigestReport) -> None:
    """Actions の画面にソース別の OK/NG 表を出す"""
    path = os.environ.get("GITHUB_STEP_SUMMARY")
    if not path:
        return

    icon = {"ok": "✅", "degraded": "⚠️", "fatal": "❌"}[report.status]
    reasons = dict(report.failures)

    lines = [
        "## 📰 Morning News Digest",
        "",
        f"{icon} **status: `{report.status}`** — サマリ生成成功 {report.ok_sources} / {report.total_sources} ソース",
        "",
    ]
    if report.reason:
        lines += [f"**理由**: {report.reason}", ""]

    lines += ["| ソース | 結果 | 理由 |", "|---|---|---|"]
    for name in report.source_order:
        if name in reasons:
            lines.append(f"| {name} | ❌ NG | {reasons[name]} |")
        elif name in report.skipped:
            lines.append(f"| {name} | ⏭ SKIP | 致命的エラーのため未実行 |")
        else:
            lines.append(f"| {name} | ✅ OK | |")

    with open(path, "a", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")


def main():
    now = datetime.now(JST)
    print("📡 ニュース取得中...")
    all_news = fetch_all_news()
    total = sum(len(v) for v in all_news.values())
    print(f"✅ {len(all_news)}ソース / {total}記事 取得完了\n")

    if score.enabled():
        print(f"🧭 Jev で記事を選別中（{score.JEV_MODEL}）...")
    all_news, score_report = score.rank_and_trim(all_news)
    if score_report.status != "disabled":
        print(
            f"✅ 判定 {score_report.scored} 件 / 失敗 {score_report.failed} 件 / "
            f"除外 {score_report.dropped} 件（うち閾値 {score.MIN_SCORE:.2f} 未満 {score_report.below_min} 件）\n"
        )

    print("🤖 Claude APIでサマリ生成・HTML構築中...")
    summarized, report = summarize_all(all_news)
    html = render_html(summarized, report, now)

    os.makedirs(OUTPUT_DIR, exist_ok=True)
    with open(OUTPUT_FILE, "w", encoding="utf-8") as f:
        f.write(html)
    with open(STYLE_FILE, "w", encoding="utf-8") as f:
        f.write(STYLE)
    print(f"📄 {OUTPUT_FILE} を生成しました")

    record = archive.build_record(all_news, summarized, report, score_report, now)
    for path in archive.write(html, record):
        print(f"🗄 {path} を生成しました")

    print(
        f"📊 サマリ生成結果: status={report.status} "
        f"({report.ok_sources}/{report.total_sources} ソース成功)"
    )
    for name, reason in report.failures:
        print(f"   - {name}: {reason}")
    for name in report.skipped:
        print(f"   - {name}: 致命的エラーのため未実行")

    write_github_output(report, record["date"])
    write_step_summary(report)
    score.write_step_summary(score_report)


if __name__ == "__main__":
    main()
