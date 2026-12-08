"""
archive.py
1日分のダイジェストを、過去分として残すための HTML と記事データ JSON に書き出す

書き出した archive/ の中身は、GitHub Actions の archive ジョブが R2 に保存する。
JSON の形は README の「過去分の保存」に書いてある。
"""

import json
import os
from datetime import datetime
from typing import Any

import score
from summarize import GROUPS, DigestReport

ARCHIVE_DIR = "archive"
SCHEMA_VERSION = 1


def _source_status(name: str, report: DigestReport) -> tuple[str, str]:
    """ソースごとの要約の成否（ok | failed | skipped）と理由"""
    reasons = dict(report.failures)
    if name in reasons:
        return "failed", reasons[name]
    if name in report.skipped:
        return "skipped", "致命的エラーのため未実行"
    return "ok", ""


def build_record(
    all_news: dict[str, list[dict[str, Any]]],
    summarized: dict[str, list[dict]],
    report: DigestReport,
    score_report: score.ScoreReport,
    now: datetime,
) -> dict[str, Any]:
    """ページに載せた記事を、元の記事情報と Jev のスコアつきでまとめる"""
    group_of = {name: group for group, names in GROUPS.items() for name in names}

    sources = []
    for name in report.source_order:
        originals = {a.get("url", ""): a for a in all_news.get(name, [])}
        articles = []
        for item in summarized.get(name, []):
            # 要約側の url は入力の url をそのまま返させているので、それで元の記事に戻す
            original = originals.get(item["url"], {})
            articles.append({
                "title": original.get("title"),
                "title_ja": item["title_ja"],
                "url": item["url"],
                "summary": item["summary"],
                "published": original.get("published") or None,
                "jev_score": original.get("jev_score"),
            })
        status, reason = _source_status(name, report)
        sources.append({
            "name": name,
            "group": group_of.get(name, ""),
            "summary_status": status,
            "reason": reason,
            "articles": articles,
        })

    return {
        "version": SCHEMA_VERSION,
        "date": now.strftime("%Y-%m-%d"),
        "generated_at": now.isoformat(timespec="seconds"),
        "status": report.status,
        "reason": report.reason,
        "jev": {
            "status": score_report.status,
            "model": score.JEV_MODEL if score_report.status != "disabled" else None,
            "min_score": score.MIN_SCORE if score_report.status != "disabled" else None,
        },
        "sources": sources,
    }


def write(html: str, record: dict[str, Any]) -> list[str]:
    """archive/YYYY-MM-DD.html と .json を書き出して、そのパスを返す"""
    os.makedirs(ARCHIVE_DIR, exist_ok=True)
    date = record["date"]
    html_path = os.path.join(ARCHIVE_DIR, f"{date}.html")
    json_path = os.path.join(ARCHIVE_DIR, f"{date}.json")
    with open(html_path, "w", encoding="utf-8") as f:
        f.write(html)
    with open(json_path, "w", encoding="utf-8") as f:
        json.dump(record, f, ensure_ascii=False, indent=2)
        f.write("\n")
    return [html_path, json_path]
