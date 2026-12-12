"""
score_py.py
score_fixture.json の入力を Python 版の選別（score.py）に通し、結果を JSON で書き出す。
requests.post を記事タイトルごとに決まった応答を返すものに、time.sleep を何もしないものに差し替えて呼ぶ。
score.py は読み込んだときに環境変数を読むので、ケースごとに環境変数を設定してから読み込み直す。
使い方: python -I compare/score_py.py <リポジトリのルート> <score_fixture.json> <出力 JSON>
"""

import dataclasses
import importlib
import json
import os
import sys
import tempfile
import threading

root, fixture_file, out = sys.argv[1:4]
sys.path.insert(0, root)

import requests  # noqa: E402
import requests.utils  # noqa: E402

with open(fixture_file, encoding="utf-8") as f:
    fixture = json.load(f)

# 比較に関わる環境変数。ケースごとに一度消してから設定する
ENV_KEYS = [
    "TYPESAFE_API_KEY",
    "JEV_API_KEY",
    "JEV_BASE_URL",
    "JEV_MODEL",
    "KEEP_PER_SOURCE",
    "JEV_MIN_SCORE",
    "JEV_BUDGET_SEC",
    "GITHUB_STEP_SUMMARY",
]


def make_response(entry):
    res = requests.models.Response()
    res.status_code = entry["status"]
    res.headers["content-type"] = entry.get("content_type", "application/json")
    res.encoding = requests.utils.get_encoding_from_headers(res.headers)
    res._content = entry["body"].encode("utf-8")
    return res


def run_case(case):
    for k in ENV_KEYS:
        os.environ.pop(k, None)
    os.environ.update(case["env"])
    summary_fd, summary_path = tempfile.mkstemp(suffix=".md")
    os.close(summary_fd)
    os.environ["GITHUB_STEP_SUMMARY"] = summary_path

    import score

    score = importlib.reload(score)

    lock = threading.Lock()
    logs = []
    calls = {}
    requests_log = []
    sleeps = []

    def fake_print(*args, **kwargs):
        with lock:
            logs.append(" ".join(str(a) for a in args))

    def fake_post(url, json=None, headers=None, timeout=None, **kwargs):
        title = json["state"]["title"]
        with lock:
            n = calls.get(title, 0)
            calls[title] = n + 1
            requests_log.append({"title": title, "attempt": n + 1, "url": url, "headers": headers, "timeout": timeout, "body": json})
        seq = fixture["mock"][title]
        entry = seq[min(n, len(seq) - 1)]
        if entry.get("error") == "connection":
            raise requests.ConnectionError("mock")
        if entry.get("error") == "timeout":
            raise requests.ReadTimeout("mock")
        return make_response(entry)

    def fake_sleep(sec):
        with lock:
            sleeps.append(sec)

    # 組み込みの print より先に見つかるよう、モジュールの名前空間に置く
    score.print = fake_print
    score.requests.post = fake_post
    score.time.sleep = fake_sleep

    news, report = score.rank_and_trim(fixture["inputs"][case["input"]])
    score.write_step_summary(report)
    with open(summary_path, encoding="utf-8") as f:
        step_summary = f.read()
    os.unlink(summary_path)

    return {
        "news": news,
        "report": dataclasses.asdict(report),
        "step_summary": step_summary,
        "logs": sorted(logs),
        "requests": sorted(requests_log, key=lambda r: (r["title"], r["attempt"])),
        "sleeps": sorted(sleeps),
    }


result = {case["name"]: run_case(case) for case in fixture["cases"]}
with open(out, "w", encoding="utf-8") as f:
    json.dump(result, f, ensure_ascii=False, indent=2)
