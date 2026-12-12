"""
summarize_py.py
決まった入力（fixtures/summarize_input.json）を Python 版の main.py に通し、書き出したものをケースごとに保存する。
Claude API は呼ばない。summarize.get_client を、ケースに書いた応答を返す偽のクライアントに差し替える。
ニュースの取得・Jev の選別・現在時刻・time.sleep も差し替える。
使い方: python -I compare/summarize_py.py <リポジトリのルート> <入力 JSON> <出力ディレクトリ>
出力: <出力ディレクトリ>/<ケース名>/ に index.html, style.css, archive.html, archive.json, files.txt,
      github_output.txt, step_summary.md, requests.json, sleeps.json, stdout.txt
"""

import contextlib
import copy
import io
import json
import os
import shutil
import sys
import tempfile
import types
from datetime import datetime

root, fixture_path, out_root = sys.argv[1:4]
sys.path.insert(0, root)

# 実行環境の設定で結果が変わらないように、読み込む前に消しておく（TS 側も同じ）
for name in ("ANTHROPIC_API_KEY", "CLAUDE_MODEL", "JEV_MODEL", "JEV_MIN_SCORE", "TYPESAFE_API_KEY", "JEV_API_KEY",
             "GITHUB_OUTPUT", "GITHUB_STEP_SUMMARY"):
    os.environ.pop(name, None)

try:
    import anthropic  # noqa: F401
except ImportError:
    # 手元に anthropic が無いときだけ、summarize.py が使う名前を持つ最小の代わりを入れる。
    # 例外の作り方（引数）は本物の anthropic と同じにして、下の make_error が両方で動くようにする
    stub = types.ModuleType("anthropic")

    class APIError(Exception):
        def __init__(self, message, request=None, *, body=None):
            super().__init__(message)
            self.message = message
            self.request = request
            self.body = body

    class APIStatusError(APIError):
        def __init__(self, message, *, response, body):
            super().__init__(message, getattr(response, "request", None), body=body)
            self.response = response
            self.status_code = response.status_code

    class APIConnectionError(APIError):
        def __init__(self, *, message="Connection error.", request):
            super().__init__(message, request, body=None)

    stub.APIError = APIError
    stub.APIStatusError = APIStatusError
    stub.APIConnectionError = APIConnectionError
    for cls_name in ("BadRequestError", "AuthenticationError", "PermissionDeniedError", "NotFoundError",
                     "RateLimitError", "InternalServerError"):
        setattr(stub, cls_name, type(cls_name, (APIStatusError,), {}))

    class Anthropic:
        def __init__(self, api_key=None, **kwargs):
            raise RuntimeError("この比較では本物の API を呼ばない")

    stub.Anthropic = Anthropic
    sys.modules["anthropic"] = stub
    import anthropic  # noqa: E402

try:
    import feedparser  # noqa: F401
except ImportError:
    # fetch_news.py の import を通すためだけ（取得は差し替えるので使わない）
    sys.modules["feedparser"] = types.ModuleType("feedparser")

import main  # noqa: E402
import score  # noqa: E402
import summarize  # noqa: E402

try:
    import httpx
except ImportError:
    httpx = None


def _response(status):
    if httpx is not None:
        return httpx.Response(status, request=httpx.Request("POST", "https://api.anthropic.com/v1/messages"))
    return types.SimpleNamespace(status_code=status, request=None, headers={})


ERROR_CLASSES = {
    "bad_request": ("BadRequestError", 400),
    "auth": ("AuthenticationError", 401),
    "permission": ("PermissionDeniedError", 403),
    "not_found": ("NotFoundError", 404),
    "rate_limit": ("RateLimitError", 429),
    "server": ("InternalServerError", 500),
}


def make_error(kind, message):
    """ケースに書いたエラーを、本物の anthropic と同じ型の例外にする"""
    if kind == "connection":
        request = httpx.Request("POST", "https://api.anthropic.com/v1/messages") if httpx is not None else None
        return anthropic.APIConnectionError(message=message, request=request)
    cls_name, status = ERROR_CLASSES[kind]
    return getattr(anthropic, cls_name)(message, response=_response(status), body=None)


def source_of(prompt):
    """プロンプトからどのソースの呼び出しかを読み取る"""
    if prompt.startswith("以下のGitHub Trendingリポジトリ情報"):
        return "GitHub Trending"
    return prompt.split("「", 1)[1].split("」", 1)[0]


class FakeMessages:
    def __init__(self, responses, requests_log):
        self.responses = {k: list(v) for k, v in responses.items()}
        self.requests_log = requests_log

    def create(self, *, model, max_tokens, messages, system):
        self.requests_log.append({"model": model, "max_tokens": max_tokens, "system": system, "messages": messages})
        source = source_of(messages[0]["content"])
        queue = self.responses.get(source)
        if not queue:
            raise RuntimeError(f"応答が用意されていません: {source}")
        entry = queue.pop(0)
        if "error" in entry:
            raise make_error(entry["error"], entry["message"])
        if "content" in entry:
            return types.SimpleNamespace(content=entry["content"])
        return types.SimpleNamespace(content=[types.SimpleNamespace(type="text", text=entry["text"])])


def dump_json(value):
    return json.dumps(value, ensure_ascii=False, indent=2) + "\n"


with open(fixture_path, encoding="utf-8") as f:
    fixture = json.load(f)

real_get_client = summarize.get_client
real_cwd = os.getcwd()

for case in fixture["cases"]:
    name = case["name"]
    out_dir = os.path.join(out_root, name)
    os.makedirs(out_dir, exist_ok=True)
    work = tempfile.mkdtemp(prefix=f"py-{name}-")
    requests_log = []
    sleeps = []
    now = datetime.fromisoformat(case.get("now", fixture["now"]))
    fake = types.SimpleNamespace(messages=FakeMessages(case.get("responses", {}), requests_log))

    summarize._client = None
    summarize.get_client = real_get_client if case.get("no_api_key") else (lambda: fake)
    summarize.time.sleep = sleeps.append

    class FixedDatetime(datetime):
        @classmethod
        def now(cls, tz=None):
            return now

    main.datetime = FixedDatetime
    main.fetch_all_news = lambda: copy.deepcopy(fixture["news"])
    score_report = score.ScoreReport(**case["score_report"])
    main.score.rank_and_trim = lambda news: (news, score_report)
    main.score.enabled = lambda: case["score_enabled"]
    main.score.write_step_summary = lambda report: None

    os.environ["GITHUB_OUTPUT"] = os.path.join(work, "github_output.txt")
    os.environ["GITHUB_STEP_SUMMARY"] = os.path.join(work, "step_summary.md")
    os.chdir(work)
    stdout = io.StringIO()
    try:
        with contextlib.redirect_stdout(stdout):
            main.main()
    finally:
        os.chdir(real_cwd)

    files = sorted(
        os.path.relpath(os.path.join(d, n), work).replace(os.sep, "/") for d, _, ns in os.walk(work) for n in ns
    )
    date = now.strftime("%Y-%m-%d")
    copies = {
        "index.html": "public/index.html",
        "style.css": "public/style.css",
        "archive.html": f"archive/{date}.html",
        "archive.json": f"archive/{date}.json",
        "github_output.txt": "github_output.txt",
        "step_summary.md": "step_summary.md",
    }
    for dest, src in copies.items():
        shutil.copyfile(os.path.join(work, src), os.path.join(out_dir, dest))
    shutil.rmtree(work)

    outputs = {
        "files.txt": "\n".join(files) + "\n",
        "requests.json": dump_json(requests_log),
        "sleeps.json": dump_json({"sleeps": sleeps}),
        "stdout.txt": stdout.getvalue(),
    }
    for dest, text in outputs.items():
        with open(os.path.join(out_dir, dest), "w", encoding="utf-8") as f:
            f.write(text)
    print(f"{name}: {len(requests_log)} 回呼び出し")
