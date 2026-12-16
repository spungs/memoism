"""메모이즘 일기 API 클라이언트 (표준 라이브러리만 사용).

저장 한 건마다 uuid4 멱등 키를 만들고, 네트워크 오류·5xx면 보관함(Outbox)에 넣어
같은 키로 다시 보낸다. 4xx는 서버 {code, error}를 그대로 돌려주고 보관하지 않는다.

사진이 많아 여러 요청으로 나눠 보낸 저장은 같은 groupId로 묶는다. 앞 묶음이 이미
저장된 뒤 뒤 묶음이 실패하면 "글과 사진 N장은 저장했어요"를 함께 알려(partial) 같은 글을
다시 저장하지 않게 한다.
"""
import json
import mimetypes
import os
import sqlite3
import threading
import urllib.error
import urllib.parse
import urllib.request
import uuid

TIMEOUT_SECONDS = 30
QUEUED_MESSAGE = "저장 못 했어요, 다시 보낼게요"


def _photo_total(requests):
    return sum(len(r.get("photos") or []) for r in requests)


def _partial_message(first_request, saved_photos, rest_photos, tail):
    """앞 묶음은 저장됐고 뒤 묶음 사진은 못 넣었을 때의 안내."""
    saved = f"글과 사진 {saved_photos}장" if first_request.get("content") else f"사진 {saved_photos}장"
    return f"{saved}은 저장했어요. 나머지 사진 {rest_photos}장은 {tail}"


def chunk_photos(paths, first=4, rest=4):
    """첫 묶음은 글과 함께, 나머지는 append 사진 전용 묶음."""
    paths = list(paths)
    chunks = [paths[:first]]
    for i in range(first, len(paths), rest):
        chunks.append(paths[i : i + rest])
    return chunks


class Outbox:
    """재전송 대기 요청. 사진은 파일 경로로 보관한다."""

    def __init__(self, db_path):
        self._lock = threading.Lock()
        self._db = sqlite3.connect(db_path, check_same_thread=False)
        self._db.execute(
            "CREATE TABLE IF NOT EXISTS outbox ("
            "id INTEGER PRIMARY KEY AUTOINCREMENT, "
            "idempotency_key TEXT UNIQUE NOT NULL, "
            "payload TEXT NOT NULL)"
        )
        self._db.commit()

    def add(self, request):
        with self._lock:
            self._db.execute(
                "INSERT OR IGNORE INTO outbox (idempotency_key, payload) VALUES (?, ?)",
                (request["idempotencyKey"], json.dumps(request, ensure_ascii=False)),
            )
            self._db.commit()

    def pending(self):
        with self._lock:
            rows = self._db.execute("SELECT payload FROM outbox ORDER BY id").fetchall()
        return [json.loads(r[0]) for r in rows]

    def remove(self, idempotency_key):
        with self._lock:
            self._db.execute(
                "DELETE FROM outbox WHERE idempotency_key = ?", (idempotency_key,)
            )
            self._db.commit()


def _multipart(request):
    """요청 dict를 multipart/form-data 본문으로 직접 조립한다."""
    boundary = "----memoism" + uuid.uuid4().hex
    parts = []

    def text(name, value):
        parts.append(
            (
                f"--{boundary}\r\n"
                f'Content-Disposition: form-data; name="{name}"\r\n\r\n'
                f"{value}\r\n"
            ).encode("utf-8")
        )

    text("dateKey", request["dateKey"])
    text("mode", request["mode"])
    text("title", request.get("title") or "")
    text("content", request.get("content") or "")
    if request.get("baseUpdatedAt"):
        text("baseUpdatedAt", request["baseUpdatedAt"])
    if request.get("foldNoteIds"):
        text("foldNoteIds", json.dumps(request["foldNoteIds"]))
    text("idempotencyKey", request["idempotencyKey"])
    for path in request.get("photos", []):
        ctype = mimetypes.guess_type(path)[0] or "image/jpeg"
        filename = os.path.basename(path).replace('"', "")
        with open(path, "rb") as f:
            data = f.read()
        parts.append(
            (
                f"--{boundary}\r\n"
                f'Content-Disposition: form-data; name="photos"; filename="{filename}"\r\n'
                f"Content-Type: {ctype}\r\n\r\n"
            ).encode("utf-8")
            + data
            + b"\r\n"
        )
    parts.append(f"--{boundary}--\r\n".encode("utf-8"))
    return b"".join(parts), f"multipart/form-data; boundary={boundary}"


class MemoismClient:
    def __init__(self, base_url, token, opener=urllib.request.urlopen, outbox=None):
        self.base_url = base_url.rstrip("/")
        self.token = token
        self.opener = opener
        self.outbox = outbox if outbox is not None else Outbox(":memory:")

    def _call(self, req):
        """('ok'|'client_error'|'retry', dict|None)"""
        try:
            with self.opener(req, timeout=TIMEOUT_SECONDS) as resp:
                return "ok", json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            try:
                body = json.loads(e.read().decode("utf-8"))
            except Exception:
                body = {"code": "INTERNAL", "error": "서버 응답을 읽지 못했어요"}
            if e.code >= 500:
                return "retry", body
            return "client_error", body
        except (urllib.error.URLError, OSError, TimeoutError):
            return "retry", None

    def _auth(self):
        return {"Authorization": f"Bearer {self.token}"}

    def _get(self, path):
        req = urllib.request.Request(
            f"{self.base_url}{path}",
            headers=self._auth(),
            method="GET",
        )
        status, body = self._call(req)
        if status == "retry":
            return body or {"code": "NETWORK", "error": "메모이즘에 연결하지 못했어요"}
        return body

    def read(self, date_key):
        return self._get(f"/api/v1/diaries/{date_key}")

    def list_month(self, month):
        return self._get(f"/api/v1/diaries?month={urllib.parse.quote(month)}")

    def photos(self, date_key):
        return self._get(f"/api/v1/diaries/{urllib.parse.quote(date_key)}/photos")

    def _send(self, request):
        try:
            data, ctype = _multipart(request)
        except OSError:
            return "client_error", {
                "code": "INVALID_INPUT",
                "error": "사진 파일을 찾을 수 없어요",
            }
        req = urllib.request.Request(
            f"{self.base_url}/api/v1/diaries",
            data=data,
            headers={**self._auth(), "Content-Type": ctype},
            method="POST",
        )
        return self._call(req)

    def save(
        self,
        date_key,
        mode,
        title,
        content,
        photo_paths,
        base_updated_at=None,
        fold_note_ids=None,
    ):
        chunks = chunk_photos(photo_paths or [])
        group_id = str(uuid.uuid4())  # 한 저장의 묶음들 — 재전송 때 함께 버리거나 보낸다
        requests = [
            {
                "idempotencyKey": str(uuid.uuid4()),
                "groupId": group_id,
                "dateKey": date_key,
                "mode": mode if i == 0 else "append",
                "title": title if i == 0 else "",
                "content": content if i == 0 else "",
                "baseUpdatedAt": base_updated_at if i == 0 else None,
                "foldNoteIds": fold_note_ids if i == 0 else None,
                "photos": chunk,
            }
            for i, chunk in enumerate(chunks)
        ]
        if self.outbox.pending():
            # 앞선 대기 건이 남아 있으면 새 저장이 앞지르지 않도록 뒤에 줄 세운다.
            for pending in requests:
                self.outbox.add(pending)
            return {"queued": True, "message": QUEUED_MESSAGE}
        saved = None
        for i, request in enumerate(requests):
            status, body = self._send(request)
            if status == "ok":
                # 첫 묶음 응답(diaryId·url·result)을 유지하고 사진 수만 마지막 응답으로 갱신한다.
                if saved is None:
                    saved = body
                elif "imageCount" in body:
                    saved = {**saved, "imageCount": body["imageCount"]}
                continue
            if saved is None:
                # 아무것도 저장되지 않았다.
                if status == "client_error":
                    return body
                for pending in requests[i:]:
                    self.outbox.add(pending)
                return {"queued": True, "message": QUEUED_MESSAGE}
            # 앞 묶음(글 포함)은 이미 저장됐다 — "저장 못 했어요"라고 하면 같은 글이 두 번 들어간다.
            saved_photos = _photo_total(requests[:i])
            rest_photos = _photo_total(requests[i:])
            if status == "client_error":
                reason = body.get("error")
                tail = f"저장하지 못했어요: {reason}" if reason else "저장하지 못했어요"
                return {
                    **saved,
                    "partial": True,
                    "message": _partial_message(requests[0], saved_photos, rest_photos, tail),
                }
            for pending in requests[i:]:
                self.outbox.add(pending)
            return {
                **saved,
                "partial": True,
                "queued": True,
                "message": _partial_message(requests[0], saved_photos, rest_photos, "다시 보낼게요"),
            }
        return saved

    def retry_pending(self):
        """보관함을 넣은 순서대로 재전송하고 {dateKey, mode, result} 목록을 돌려준다.

        - 성공·4xx는 보관함에서 지운다. 처음 재시도 가능한 실패(네트워크·5xx)에서 멈춘다.
        - 한 저장(groupId)의 묶음이 4xx를 받으면 그 저장의 남은 묶음은 보내지 않고 지우며,
          "보내지 않았어요" 결과로 알린다.
        """
        def entry(request, result):
            return {"dateKey": request["dateKey"], "mode": request["mode"], "result": result}

        pending = self.outbox.pending()
        dropped = set()
        results = []
        for i, request in enumerate(pending):
            key = request["idempotencyKey"]
            if key in dropped:
                continue
            status, body = self._send(request)
            if status == "retry":
                break
            self.outbox.remove(key)
            results.append(entry(request, body))
            if status == "client_error" and request.get("groupId"):
                for later in pending[i + 1 :]:
                    if later.get("groupId") != request["groupId"]:
                        continue
                    self.outbox.remove(later["idempotencyKey"])
                    dropped.add(later["idempotencyKey"])
                    count = len(later.get("photos") or [])
                    results.append(
                        entry(
                            later,
                            {
                                "code": "NOT_SENT",
                                "error": f"같은 저장의 앞 요청이 거절돼서 나머지 사진 {count}장은 보내지 않았어요",
                            },
                        )
                    )
        return results


def diary_detail(client, date_key):
    """일기 본문에 그날 사진을 합친다. 사진을 못 가져와도 본문은 그대로 준다."""
    read = client.read(date_key)
    if "exists" not in read:
        return read
    if not read["exists"]:
        return {**read, "photos": []}
    p = client.photos(date_key)
    if "photos" in p:
        return {**read, "photos": p["photos"]}
    return {**read, "photos": [], "photosError": p.get("error", "사진을 불러오지 못했어요")}
