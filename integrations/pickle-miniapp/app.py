"""피클 플랫폼이 실행하는 얇은 Flask 앱. 로직은 전부 memoism_client.py에 있다."""
import datetime
import json
import os
import sqlite3
import uuid

from flask import Flask, jsonify, request, send_from_directory

from memoism_client import MemoismClient, Outbox, diary_detail

HERE = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = os.path.join(HERE, "data")
UPLOAD_DIR = os.path.join(DATA_DIR, "uploads")
DB_PATH = os.path.join(DATA_DIR, "miniapp.db")
os.makedirs(UPLOAD_DIR, exist_ok=True)

app = Flask(__name__)
outbox = Outbox(DB_PATH)


def _settings_db():
    db = sqlite3.connect(DB_PATH)
    db.execute("CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
    return db


def get_setting(key):
    with _settings_db() as db:
        row = db.execute("SELECT value FROM settings WHERE key = ?", (key,)).fetchone()
    return row[0] if row else None


def set_settings(values):
    with _settings_db() as db:
        for k, v in values.items():
            db.execute("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)", (k, v))


def make_client():
    base_url, token = get_setting("baseUrl"), get_setting("token")
    if not base_url or not token:
        return None
    return MemoismClient(base_url, token, outbox=outbox)


def not_connected():
    return jsonify({"code": "NOT_CONNECTED", "error": "먼저 메모이즘과 연결해 주세요"}), 400


@app.get("/")
def index():
    return send_from_directory(HERE, "index.html")


@app.post("/api/setup")
def setup():
    body = request.get_json(silent=True) or {}
    base_url = (body.get("baseUrl") or "").strip()
    token = (body.get("token") or "").strip()
    if not base_url or not token:
        return jsonify({"code": "INVALID_INPUT", "error": "주소와 토큰을 모두 넣어 주세요"}), 400
    today = datetime.date.today().isoformat()
    result = MemoismClient(base_url, token).read(today)
    if "exists" not in result:
        return jsonify(result), 400
    set_settings({"baseUrl": base_url, "token": token})
    return jsonify({"ok": True})


@app.post("/api/read")
def read():
    client = make_client()
    if client is None:
        return not_connected()
    retried = client.retry_pending()
    body = request.get_json(silent=True) or {}
    return jsonify({**client.read(body.get("dateKey", "")), "retried": retried})


@app.get("/api/diaries")
def diaries():
    client = make_client()
    if client is None:
        return not_connected()
    return jsonify(client.list_month(request.args.get("month", "")))


@app.get("/api/diary/<date_key>")
def diary(date_key):
    client = make_client()
    if client is None:
        return not_connected()
    return jsonify(diary_detail(client, date_key))


@app.post("/api/save")
def save():
    client = make_client()
    if client is None:
        return not_connected()
    uploaded = []
    if request.is_json:
        data = request.get_json(silent=True) or {}
        photo_paths = data.get("photoPaths") or []
    else:
        data = request.form.to_dict()
        photo_paths = []
        for f in request.files.getlist("photos"):
            name = os.path.basename(f.filename or "photo.jpg")
            path = os.path.join(UPLOAD_DIR, f"{uuid.uuid4().hex}-{name}")
            f.save(path)
            photo_paths.append(path)
            uploaded.append(path)
    fold = data.get("foldNoteIds")
    if isinstance(fold, str):
        fold = json.loads(fold) if fold else None
    retried = client.retry_pending()
    result = client.save(
        data.get("dateKey", ""),
        data.get("mode", ""),
        data.get("title", ""),
        data.get("content", ""),
        photo_paths,
        data.get("baseUpdatedAt"),
        fold,
    )
    if not result.get("queued"):
        for path in uploaded:
            try:
                os.remove(path)
            except OSError:
                pass
    return jsonify({**result, "retried": retried})


@app.post("/api/retry")
def retry():
    client = make_client()
    if client is None:
        return not_connected()
    return jsonify({"retried": client.retry_pending(), "pending": len(outbox.pending())})


@app.get("/api/status")
def status():
    return jsonify(
        {
            "connected": make_client() is not None,
            "pending": len(outbox.pending()),
        }
    )


if __name__ == "__main__":
    app.run(host="127.0.0.1", port=int(os.environ.get("PORT", "5000")))
