"""
summarize.py
Claude API を使って記事を日本語サマリ化し、HTML を生成する

サマリ生成に失敗してもページ自体は必ず生成する方針。
そのかわり失敗の内容を DigestReport にまとめて呼び出し側へ返し、
HTML の警告バナー / Slack 通知 / Step Summary で可視化できるようにする。
"""

import html as html_lib
import json
import os
import re
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone, timedelta
from functools import lru_cache
from pathlib import Path
from typing import Any

import anthropic

JST = timezone(timedelta(hours=9))

MAX_ATTEMPTS = 3        # 一時的なエラー時の最大試行回数（初回 + リトライ2回）
RETRY_BASE_WAIT = 2.0   # 指数バックオフの基準秒数

# サマリ生成はニュース見出しの要約・翻訳という定型タスクなので Haiku で足りる。
# Sonnet に戻したいときは CLAUDE_MODEL で上書きする。
MODEL = os.environ.get("CLAUDE_MODEL", "claude-haiku-4-5")

REQUIRED_KEYS = ("title_ja", "url", "summary")

_client: anthropic.Anthropic | None = None


class FatalSummaryError(Exception):
    """回復不能な API エラー。以降のソースを処理しても無駄なので打ち切る。"""

    def __init__(self, reason: str, detail: str = ""):
        super().__init__(reason)
        self.reason = reason
        self.detail = detail


def get_client() -> anthropic.Anthropic:
    """Anthropic クライアントを遅延初期化して返す"""
    global _client
    if _client is None:
        api_key = os.environ.get("ANTHROPIC_API_KEY")
        if not api_key:
            raise FatalSummaryError("ANTHROPIC_API_KEY が未設定")
        _client = anthropic.Anthropic(api_key=api_key)
    return _client


SYSTEM_PROMPT = """あなたは技術ニュースのキュレーターです。
記事タイトルとサマリを受け取り、JSON形式で返してください。

ルール:
- 1記事につき summary を1〜2文で日本語要約
- 英語タイトルは title_ja に日本語意訳
- 専門用語はそのまま使ってOK
- 「〜です」「〜ます」調で統一
- 重要度が低い記事は省いてよい
- 各要素には必ず title_ja / url / summary の3キーをすべて含めること（省略・キー名の変更は不可）
- url は入力で与えられた URL をそのまま使うこと

必ずJSON配列のみを返してください（前置き・コードブロック不要）:
[{"title_ja": "...", "url": "...", "summary": "..."}, ...]"""

# 英語ソースの記事は原文を開くと読むのがしんどいので、要約を厚くして
# 「開かずに済む記事」を増やす（本文はブラウザ翻訳で読む前提。全文翻訳はしない）。
ENGLISH_SOURCES = {"Hacker News", "dev.to", "The Hacker News", "OpenAI Blog", "Google Research Blog"}

ENGLISH_SYSTEM_PROMPT = """あなたは技術ニュースのキュレーターです。
英語の記事タイトルと概要を受け取り、日本語の読者が原文を開かなくても中身をつかめるよう、JSON形式で返してください。

ルール:
- 英語タイトルは title_ja に日本語意訳
- summary は3〜4文の日本語で書く。次の順に含める
  1. 何についての記事か（発表・事件・主張など）
  2. 要点や新しさ（具体的な数値・製品名・手法があれば入れる）
  3. 誰に関係するか・何をすればよいか（影響範囲や対応が分かる場合のみ）
- 書いてよいのは入力のタイトルと概要から読み取れることだけ。推測で話を足さない
- 概要がほとんど無い記事（リンクやポイント数だけなど）は、タイトルから分かる範囲で1〜2文に留める
- 専門用語はそのまま使ってOK
- 「〜です」「〜ます」調で統一
- 重要度が低い記事は省いてよい
- 各要素には必ず title_ja / url / summary の3キーをすべて含めること（省略・キー名の変更は不可）
- url は入力で与えられた URL をそのまま使うこと

必ずJSON配列のみを返してください（前置き・コードブロック不要）:
[{"title_ja": "...", "url": "...", "summary": "..."}, ...]"""

# モデルに渡す概要の上限文字数（HTML を除いたあと）
SUMMARY_INPUT_CHARS = 200
ENGLISH_SUMMARY_INPUT_CHARS = 800

GITHUB_TRENDING_SYSTEM_PROMPT = """あなたは技術ニュースのキュレーターです。
GitHub Trendingのリポジトリ情報を受け取り、JSON形式で返してください。

ルール:
- 入力の title（リポジトリ名）は翻訳せず、そのまま title_ja に入れる
- description を自然な日本語に翻訳して summary に入れる
- description が空の場合は summary も空文字にする
- 各要素には必ず title_ja / url / summary の3キーをすべて含めること（title というキーは使わない）
- url は入力で与えられた URL をそのまま使うこと

必ずJSON配列のみを返してください（前置き・コードブロック不要）:
[{"title_ja": "...", "url": "...", "summary": "..."}, ...]"""

GROUPS = {
    "技術": ["Zenn トレンド", "GitHub Trending", "Hacker News", "dev.to", "gihyo.jp"],
    "AI・LLM": ["OpenAI Blog", "Google Research Blog"],
    "セキュリティ": ["The Hacker News"],
    "国内IT・ビジネス": ["ITmedia", "日経XTECH"],
}


@dataclass
class SourceResult:
    """1ソース分のサマリ生成結果"""
    source: str
    items: list[dict]
    ok: bool
    reason: str = ""


@dataclass
class DigestReport:
    """ダイジェスト生成全体の結果レポート"""
    total_sources: int = 0
    ok_sources: int = 0
    source_order: list[str] = field(default_factory=list)           # 処理した順のソース名
    failures: list[tuple[str, str]] = field(default_factory=list)   # (ソース名, 理由)
    skipped: list[str] = field(default_factory=list)                # 致命的エラーで未処理
    fatal_reason: str = ""

    @property
    def status(self) -> str:
        """ok | degraded | fatal"""
        if self.fatal_reason:
            return "fatal"
        if self.failures or self.skipped:
            return "degraded"
        return "ok"

    @property
    def reason(self) -> str:
        """通知やバナーに載せる代表的な理由（1行）"""
        if self.fatal_reason:
            return self.fatal_reason
        seen: list[str] = []
        for _, reason in self.failures:
            if reason not in seen:
                seen.append(reason)
        return " / ".join(seen)


def _fatal_reason(e: Exception) -> str | None:
    """回復不能なエラーなら日本語の理由を、そうでなければ None を返す"""
    msg = str(e).lower()
    if "credit balance" in msg:
        return "APIクレジット残高不足"
    if isinstance(e, anthropic.AuthenticationError):
        return "API認証エラー（APIキーが無効）"
    if isinstance(e, anthropic.PermissionDeniedError):
        return "APIアクセス権限エラー"
    if isinstance(e, anthropic.BadRequestError) and ("too low" in msg or "billing" in msg):
        return "APIクレジット残高不足"
    return None


def _is_transient(e: Exception) -> bool:
    """リトライで回復しうるエラーか"""
    if isinstance(e, (anthropic.RateLimitError, anthropic.APIConnectionError)):
        return True
    if isinstance(e, anthropic.APIStatusError):
        return e.status_code >= 500
    return False


def _call_claude(system: str, prompt: str, max_tokens: int) -> str:
    """Claude API を呼ぶ。致命的エラーは FatalSummaryError に変換し、一時的エラーはリトライする"""
    client = get_client()
    for attempt in range(1, MAX_ATTEMPTS + 1):
        try:
            message = client.messages.create(
                model=MODEL,
                max_tokens=max_tokens,
                messages=[{"role": "user", "content": prompt}],
                system=system,
            )
            return message.content[0].text.strip()
        except Exception as e:
            reason = _fatal_reason(e)
            if reason:
                raise FatalSummaryError(reason, str(e)) from e
            if _is_transient(e) and attempt < MAX_ATTEMPTS:
                wait = RETRY_BASE_WAIT * (2 ** (attempt - 1))
                print(f"  [RETRY] 一時的なエラー（{attempt}/{MAX_ATTEMPTS}）{wait:.0f}秒後に再試行: {e}")
                time.sleep(wait)
                continue
            raise
    raise RuntimeError("unreachable")


def _parse_response(raw: str) -> list[dict]:
    """Claude の応答をパースして必須キーを検証する。不正なら例外を投げる"""
    if raw.startswith("```"):
        raw = "\n".join(raw.split("\n")[1:])
    if raw.endswith("```"):
        raw = "\n".join(raw.split("\n")[:-1])

    data = json.loads(raw)
    if not isinstance(data, list) or not data:
        raise ValueError("JSON配列ではないか、要素が空です")

    items = []
    for item in data:
        if not isinstance(item, dict):
            raise ValueError("配列要素がオブジェクトではありません")
        missing = [k for k in REQUIRED_KEYS if k not in item]
        if missing:
            raise KeyError(f"必須キー欠落: {', '.join(missing)}")
        items.append({k: str(item[k]) for k in REQUIRED_KEYS})
    return items


def _plain(text: str) -> str:
    """RSS の summary に混ざる HTML タグ・実体参照を落として1行にする"""
    return " ".join(html_lib.unescape(re.sub(r"<[^>]+>", " ", text)).split())


def fallback_items(articles: list[dict[str, Any]], keep_summary: bool = False) -> list[dict]:
    """サマリなし（タイトルとURLのみ）のフォールバック"""
    return [
        {
            "title_ja": a["title"],
            "url": a["url"],
            "summary": a.get("summary", "") if keep_summary else "",
        }
        for a in articles
    ]


def summarize_source(source_name: str, articles: list[dict[str, Any]]) -> SourceResult:
    """1ソース分の記事を Claude API でサマリ化する

    致命的エラーは FatalSummaryError として呼び出し側に伝播させる。
    パース失敗などそのソース固有の問題は、フォールバックした SourceResult として返す。
    """
    if not articles:
        return SourceResult(source_name, [], ok=True)

    # GitHub Trending はdescriptionを日本語に翻訳して使う
    is_trending = source_name == "GitHub Trending"

    if is_trending:
        articles_text = ""
        for i, a in enumerate(articles, 1):
            articles_text += f"{i}. title: {a['title']}\n"
            articles_text += f"   description: {a.get('summary', '')}\n"
            articles_text += f"   URL: {a['url']}\n\n"
        prompt = f"以下のGitHub Trendingリポジトリ情報を翻訳してJSON配列で返してください。\n\n{articles_text}"
        system, max_tokens, label = GITHUB_TRENDING_SYSTEM_PROMPT, 1000, "翻訳"
    else:
        is_english = source_name in ENGLISH_SOURCES
        limit = ENGLISH_SUMMARY_INPUT_CHARS if is_english else SUMMARY_INPUT_CHARS
        articles_text = ""
        for i, a in enumerate(articles, 1):
            articles_text += f"{i}. タイトル: {a['title']}\n"
            excerpt = _plain(a.get("summary") or "")[:limit]
            if excerpt:
                articles_text += f"   概要: {excerpt}\n"
            articles_text += f"   URL: {a['url']}\n\n"
        prompt = f"以下「{source_name}」の記事を要約してJSON配列で返してください。\n\n{articles_text}"
        if is_english:
            system, max_tokens = ENGLISH_SYSTEM_PROMPT, 3000
        else:
            system, max_tokens = SYSTEM_PROMPT, 1500
        label = "サマリ生成"

    try:
        raw = _call_claude(system, prompt, max_tokens)
    except FatalSummaryError:
        raise
    except Exception as e:
        reason = f"API呼び出し失敗（{type(e).__name__}）"
        print(f"[WARN] {source_name} の{label}失敗: {e}")
        return SourceResult(source_name, fallback_items(articles, keep_summary=is_trending), ok=False, reason=reason)

    try:
        return SourceResult(source_name, _parse_response(raw), ok=True)
    except Exception as e:
        reason = f"応答のパース失敗（{type(e).__name__}）"
        print(f"[WARN] {source_name} の応答パース失敗: {e}")
        return SourceResult(source_name, fallback_items(articles, keep_summary=is_trending), ok=False, reason=reason)


# ページの HTML と CSS は templates/ に置いている（#41）。
# テンプレートの書き方は {{name}} の差し込みだけにしてある。#45 の TypeScript 版でも同じファイルを使えるようにするため。
TEMPLATE_DIR = Path(__file__).resolve().parent / "templates"
_PLACEHOLDER = re.compile(r"\{\{(\w+)\}\}")


@lru_cache(maxsize=None)
def _template(name: str) -> str:
    """templates/ のファイルを読む（末尾の改行は落とす）"""
    return (TEMPLATE_DIR / name).read_text(encoding="utf-8").removesuffix("\n")


def render_template(name: str, **values: Any) -> str:
    """テンプレートの {{name}} に値を差し込む

    値はそのまま入る（エスケープはしない）。差し込んだ値の中の {{...}} は展開しない。
    テンプレートにある名前の渡し忘れと、テンプレートに無い名前は、どちらもエラーにする。
    """
    text = _template(name)
    used = set(_PLACEHOLDER.findall(text))
    missing = used - values.keys()
    extra = values.keys() - used
    if missing or extra:
        raise KeyError(f"{name}: 渡し忘れ {sorted(missing)} / 余分 {sorted(extra)}")
    return _PLACEHOLDER.sub(lambda m: str(values[m.group(1)]), text)


def _indent(text: str, spaces: int) -> str:
    """入れ子のテンプレートを差し込むときに字下げをそろえる（見た目には影響しない）"""
    pad = " " * spaces
    return "\n".join(pad + line if line else line for line in text.split("\n"))


# 今日のページに埋め込み、過去分の一覧ページ（Worker）には public/style.css として配るスタイル
STYLE = _template("style.css") + "\n"


def _banner_html(report: "DigestReport") -> str:
    """劣化時に HTML 先頭へ出す警告バナー"""
    if report.status == "ok":
        return ""
    if report.status == "fatal":
        headline = "本日は AI 要約を生成できませんでした"
    else:
        headline = "本日は一部のソースで AI 要約を生成できませんでした"
    reason = html_lib.escape(report.reason or "原因不明")
    counts = f"要約成功 {report.ok_sources} / {report.total_sources} ソース"
    return render_template("banner.html", headline=headline, reason=reason, counts=counts)


def summarize_all(all_news: dict[str, list[dict[str, Any]]]) -> tuple[dict[str, list[dict]], DigestReport]:
    """全ソースのサマリを取得して、ソース別の掲載記事と結果レポートを返す

    サマリ生成に失敗してもフォールバックの記事を返す。
    致命的エラーが起きた時点で以降のソースは API を叩かず打ち切る。
    """
    report = DigestReport()
    summarized: dict[str, list[dict]] = {}
    for group_sources in GROUPS.values():
        for source_name in group_sources:
            if source_name not in all_news:
                continue
            articles = all_news[source_name]
            report.total_sources += 1
            report.source_order.append(source_name)

            # 致命的エラー発生後は API を叩かずフォールバックのみ
            if report.fatal_reason:
                summarized[source_name] = fallback_items(articles)
                report.skipped.append(source_name)
                continue

            print(f"  サマリ生成中: {source_name}")
            try:
                result = summarize_source(source_name, articles)
            except FatalSummaryError as e:
                print(f"[FATAL] {source_name} で回復不能なエラー: {e.reason} — 以降のソースを打ち切ります")
                if e.detail:
                    print(f"        詳細: {e.detail}")
                report.fatal_reason = e.reason
                report.failures.append((source_name, e.reason))
                summarized[source_name] = fallback_items(articles)
                continue

            summarized[source_name] = result.items
            if result.ok:
                report.ok_sources += 1
            else:
                report.failures.append((source_name, result.reason))

    return summarized, report


def render_html(summarized: dict[str, list[dict]], report: DigestReport, now: datetime | None = None) -> str:
    """ソース別の掲載記事から1日分のHTMLページを作る"""
    now = now or datetime.now(JST)
    today = now.strftime("%Y年%m月%d日")
    today_iso = now.strftime("%Y-%m-%d")

    banner_html = _banner_html(report)

    total_items = 0
    sections = []
    nav_items = []
    for group_index, (group_name, source_names) in enumerate(GROUPS.items(), 1):
        cards = []
        group_items = 0
        for source_name in source_names:
            items = summarized.get(source_name, [])
            if not items:
                continue
            group_items += len(items)

            items_html = []
            for item in items:
                summary_html = (
                    render_template("item_summary.html", summary=item["summary"]) if item.get("summary") else ""
                )
                items_html.append(
                    render_template("item.html", url=item["url"], title=item["title_ja"], summary=summary_html)
                )

            cards.append(render_template(
                "card.html", source_name=source_name, count=len(items), items=_indent("\n".join(items_html), 4),
            ))

        if cards:
            total_items += group_items
            # グループ名は日本語なので、ページ内リンクのアンカーは順番から作る
            group_id = f"group-{group_index}"
            sections.append(render_template(
                "section.html", group_id=group_id, group_name=group_name, count=group_items,
                cards=_indent("\n".join(cards), 4),
            ))
            nav_items.append(render_template(
                "group_nav_item.html", group_id=group_id, group_name=group_name, count=group_items,
            ))

    status_html = render_template("lede_status_ok.html") if report.status == "ok" else ""
    lede_html = render_template(
        "lede.html", total_sources=report.total_sources, total_items=total_items, status=status_html,
    )

    return render_template(
        "page.html",
        date_ja=today,
        date_iso=today_iso,
        style=_indent(STYLE.removesuffix("\n"), 4),
        banner=_indent(banner_html, 4),
        lede=_indent(lede_html, 4),
        group_nav=_indent("\n".join(nav_items), 6),
        sections=_indent("\n".join(sections), 4),
    )


def build_html(all_news: dict[str, list[dict[str, Any]]], now: datetime | None = None) -> tuple[str, DigestReport]:
    """全ソースのサマリを取得してHTMLページと結果レポートを返す"""
    summarized, report = summarize_all(all_news)
    return render_html(summarized, report, now), report


if __name__ == "__main__":
    from fetch_news import fetch_all_news
    news = fetch_all_news()
    html, report = build_html(news)
    with open("digest.html", "w", encoding="utf-8") as f:
        f.write(html)
    print(f"digest.html を出力しました (status={report.status}, {report.ok_sources}/{report.total_sources})")