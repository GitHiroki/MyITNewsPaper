"""
fetch_py.py
save_feeds.ts で保存した応答を Python 版の取得（fetch_news.py）に通し、結果を JSON で書き出す。
feedparser.parse と requests.get を、保存したファイルを返すものに差し替えて呼ぶ。
使い方: python compare/fetch_py.py <リポジトリのルート> <保存先ディレクトリ> <出力 JSON>
"""

import json
import os
import sys

root, saved_dir, out = sys.argv[1:4]
sys.path.insert(0, root)

import feedparser  # noqa: E402
import requests  # noqa: E402
import requests.utils  # noqa: E402

import fetch_news  # noqa: E402

with open(os.path.join(saved_dir, "manifest.json"), encoding="utf-8") as f:
    manifest = json.load(f)

_real_parse = feedparser.parse


def saved_parse(url, *args, **kwargs):
    saved = manifest.get(url)
    if not saved:
        raise RuntimeError(f"保存されていません: {url}")
    # 取得したときの Content-Type と URL を渡し、文字コードの判定と相対 URL の解決を本番と同じにする
    headers = {"content-type": saved["contentType"], "content-location": url}
    return _real_parse(os.path.join(saved_dir, saved["file"]), response_headers=headers)


def saved_get(url, headers=None, timeout=None, **kwargs):
    saved = manifest.get(url)
    if not saved:
        raise requests.ConnectionError(f"保存されていません: {url}")
    res = requests.models.Response()
    res.status_code = saved["status"]
    res.url = url
    res.headers["content-type"] = saved["contentType"]
    res.encoding = requests.utils.get_encoding_from_headers(res.headers)
    with open(os.path.join(saved_dir, saved["file"]), "rb") as f:
        res._content = f.read()
    return res


fetch_news.feedparser.parse = saved_parse
fetch_news.requests.get = saved_get

with open(out, "w", encoding="utf-8") as f:
    json.dump(fetch_news.fetch_all_news(), f, ensure_ascii=False, indent=2)
