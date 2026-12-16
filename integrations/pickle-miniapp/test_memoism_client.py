import io
import json
import os
import re
import tempfile
import unittest
import urllib.error

from memoism_client import MemoismClient, Outbox, chunk_photos, diary_detail


class FakeResponse:
    def __init__(self, body):
        self._body = json.dumps(body).encode("utf-8")

    def read(self):
        return self._body

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


def http_error(code, body):
    return urllib.error.HTTPError(
        "http://x", code, "err", {}, io.BytesIO(json.dumps(body).encode("utf-8"))
    )


class FakeOpener:
    """responses: 순서대로 쓰는 응답. dict면 200 본문, Exception이면 raise."""

    def __init__(self, responses=None):
        self.responses = list(responses or [])
        self.calls = []

    def __call__(self, req, timeout=None):
        body = req.data.decode("utf-8", "replace") if req.data else ""
        self.calls.append(
            {
                "url": req.full_url,
                "method": req.get_method(),
                "auth": req.get_header("Authorization"),
                "body": body,
                "timeout": timeout,
            }
        )
        item = self.responses.pop(0) if self.responses else {"ok": True}
        if isinstance(item, Exception):
            raise item
        return FakeResponse(item)


def field(body, name):
    m = re.search(
        r'name="%s"\r\n\r\n(.*?)\r\n--' % re.escape(name), body, re.S
    )
    return m.group(1) if m else None


def photo_count(body):
    return len(re.findall(r'name="photos"; filename=', body))


class ClientTestBase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.outbox = Outbox(os.path.join(self.tmp.name, "outbox.db"))

    def make_photos(self, n):
        paths = []
        for i in range(n):
            p = os.path.join(self.tmp.name, f"p{i}.jpg")
            with open(p, "wb") as f:
                f.write(b"\xff\xd8fake" + bytes([i]))
            paths.append(p)
        return paths

    def client(self, opener):
        return MemoismClient("https://m.example/", "mem_x", opener=opener, outbox=self.outbox)


class ChunkPhotosTest(unittest.TestCase):
    def test_chunk_photos(self):
        self.assertEqual(
            chunk_photos([f"p{i}" for i in range(9)]),
            [["p0", "p1", "p2", "p3"], ["p4", "p5", "p6", "p7"], ["p8"]],
        )
        self.assertEqual(chunk_photos([]), [[]])


class SaveTest(ClientTestBase):
    def test_save_sends_bearer_and_unique_keys(self):
        op = FakeOpener([{"ok": True}, {"ok": True}])
        c = self.client(op)
        c.save("2026-12-15", "create", "제목", "본문", [])
        c.save("2026-12-16", "create", "제목", "본문", [])
        self.assertEqual(op.calls[0]["auth"], "Bearer mem_x")
        self.assertEqual(op.calls[1]["auth"], "Bearer mem_x")
        self.assertEqual(op.calls[0]["url"], "https://m.example/api/v1/diaries")
        k1 = field(op.calls[0]["body"], "idempotencyKey")
        k2 = field(op.calls[1]["body"], "idempotencyKey")
        self.assertTrue(k1 and k2)
        self.assertNotEqual(k1, k2)
        self.assertEqual(field(op.calls[0]["body"], "title"), "제목")
        self.assertEqual(op.calls[0]["timeout"], 30)

    def test_revert_is_one_request_with_base_version(self):
        op = FakeOpener([{"ok": True, "result": "reverted"}])
        r = self.client(op).save(
            "2026-12-16", "revert", "", "", [], "2026-12-16T07:50:00.123Z"
        )
        self.assertEqual(r["result"], "reverted")
        self.assertEqual(len(op.calls), 1)
        self.assertEqual(field(op.calls[0]["body"], "mode"), "revert")
        self.assertEqual(field(op.calls[0]["body"], "baseUpdatedAt"), "2026-12-16T07:50:00.123Z")
        self.assertEqual(photo_count(op.calls[0]["body"]), 0)

    def test_save_splits_photos_into_append(self):
        op = FakeOpener([{"ok": True}, {"ok": True}])
        c = self.client(op)
        c.save("2026-12-15", "create", "제목", "본문", self.make_photos(6))
        self.assertEqual(len(op.calls), 2)
        self.assertEqual(field(op.calls[0]["body"], "mode"), "create")
        self.assertEqual(photo_count(op.calls[0]["body"]), 4)
        self.assertEqual(field(op.calls[1]["body"], "mode"), "append")
        self.assertEqual(field(op.calls[1]["body"], "content"), "")
        self.assertEqual(photo_count(op.calls[1]["body"]), 2)
        self.assertNotEqual(
            field(op.calls[0]["body"], "idempotencyKey"),
            field(op.calls[1]["body"], "idempotencyKey"),
        )

    def test_network_error_queues_and_retry_reuses_key(self):
        op = FakeOpener([urllib.error.URLError("down"), {"ok": True, "result": "created"}])
        c = self.client(op)
        r = c.save("2026-12-15", "create", "제목", "본문", [])
        self.assertEqual(r, {"queued": True, "message": "저장 못 했어요, 다시 보낼게요"})
        self.assertEqual(len(self.outbox.pending()), 1)
        results = c.retry_pending()
        self.assertEqual(len(op.calls), 2)
        self.assertEqual(
            field(op.calls[0]["body"], "idempotencyKey"),
            field(op.calls[1]["body"], "idempotencyKey"),
        )
        self.assertEqual(
            results,
            [{"dateKey": "2026-12-15", "mode": "create", "result": {"ok": True, "result": "created"}}],
        )
        self.assertEqual(self.outbox.pending(), [])

    def test_5xx_queues(self):
        op = FakeOpener([http_error(500, {"code": "INTERNAL", "error": "x"})])
        r = self.client(op).save("2026-12-15", "create", "t", "c", [])
        self.assertTrue(r.get("queued"))
        self.assertEqual(len(self.outbox.pending()), 1)

    def test_4xx_returns_server_error_and_not_queued(self):
        body = {"code": "DIARY_EXISTS", "error": "이미 이 날 일기가 있어요. 읽어 와서 합쳐 다시 쓸게요."}
        op = FakeOpener([http_error(409, body)])
        r = self.client(op).save("2026-12-15", "create", "t", "c", [])
        self.assertEqual(r, body)
        self.assertEqual(self.outbox.pending(), [])

    def test_split_save_stops_on_4xx_first_chunk(self):
        body = {"code": "DIARY_EXISTS", "error": "e"}
        op = FakeOpener([http_error(409, body)])
        r = self.client(op).save("2026-12-15", "create", "t", "c", self.make_photos(9))
        self.assertEqual(r, body)
        self.assertEqual(len(op.calls), 1)
        self.assertEqual(self.outbox.pending(), [])

    def test_queued_first_chunk_queues_rest_and_retry_in_order(self):
        op = FakeOpener(
            [urllib.error.URLError("down"), {"ok": True}, {"ok": True}, {"ok": True}]
        )
        c = self.client(op)
        r = c.save("2026-12-15", "create", "t", "c", self.make_photos(9))
        self.assertTrue(r.get("queued"))
        self.assertEqual(len(op.calls), 1)
        self.assertEqual(len(self.outbox.pending()), 3)
        keys = [field(op.calls[0]["body"], "idempotencyKey")]
        c.retry_pending()
        self.assertEqual(len(op.calls), 4)
        sent = [field(x["body"], "idempotencyKey") for x in op.calls[1:]]
        self.assertEqual(sent[0], keys[0])
        self.assertEqual(
            [field(x["body"], "mode") for x in op.calls[1:]],
            ["create", "append", "append"],
        )
        self.assertEqual(len(set(sent)), 3)
        self.assertEqual(self.outbox.pending(), [])

    def test_retry_stops_at_first_retryable_and_collects_4xx(self):
        op = FakeOpener([urllib.error.URLError("d")])
        c = self.client(op)
        # 서로 다른 저장 3건이 보관함에 (첫 건만 실제로 보냈다가 실패, 나머지는 뒤에 줄 섬)
        c.save("2026-12-14", "create", "t", "c", [])
        c.save("2026-12-15", "create", "t", "c", [])
        c.save("2026-12-16", "create", "t", "c", [])
        # 재전송: 첫 건 4xx(제거·수집), 둘째 건 네트워크 오류(중단)
        err = {"code": "DIARY_EXISTS", "error": "e"}
        op.responses = [http_error(409, err), urllib.error.URLError("d")]
        results = c.retry_pending()
        self.assertEqual([r["result"] for r in results], [err])
        self.assertEqual(results[0]["dateKey"], "2026-12-14")
        self.assertEqual(
            [p["dateKey"] for p in self.outbox.pending()], ["2026-12-15", "2026-12-16"]
        )
        self.assertEqual(len(op.calls), 1 + 2)  # 처음 1회 + 재전송 2회, 셋째는 보내지 않음

    def test_split_save_success_keeps_first_result_and_last_image_count(self):
        first = {"ok": True, "diaryId": "d1", "url": "https://m.example/diary/d1",
                 "result": "created", "imageCount": 4}
        second = {**first, "result": "appended", "imageCount": 6}
        op = FakeOpener([first, second])
        r = self.client(op).save("2026-12-15", "create", "t", "c", self.make_photos(6))
        self.assertEqual(r, {**first, "imageCount": 6})

    def test_later_chunk_4xx_after_first_success_returns_partial(self):
        first = {"ok": True, "diaryId": "d1", "url": "https://m.example/diary/d1",
                 "result": "created", "imageCount": 4}
        full = {"code": "STORAGE_FULL", "error": "저장 공간이 가득 찼어요."}
        op = FakeOpener([first, http_error(413, full), {"ok": True}])
        r = self.client(op).save("2026-12-15", "create", "t", "c", self.make_photos(9))
        self.assertEqual(len(op.calls), 2)  # 셋째 묶음은 보내지 않음
        self.assertEqual(self.outbox.pending(), [])
        self.assertEqual(r["diaryId"], "d1")
        self.assertEqual(r["url"], "https://m.example/diary/d1")
        self.assertEqual(r["result"], "created")
        self.assertTrue(r["partial"])
        self.assertEqual(
            r["message"],
            "글과 사진 4장은 저장했어요. 나머지 사진 5장은 저장하지 못했어요: 저장 공간이 가득 찼어요.",
        )
        # 실패로 읽히는 키를 주지 않는다 — 글은 이미 저장됐다
        self.assertNotIn("code", r)
        self.assertNotIn("error", r)
        self.assertNotIn("queued", r)

    def test_later_chunk_5xx_after_first_success_queues_rest_and_returns_partial(self):
        first = {"ok": True, "diaryId": "d1", "url": "https://m.example/diary/d1",
                 "result": "created", "imageCount": 4}
        op = FakeOpener([first, http_error(503, {"code": "INTERNAL", "error": "x"})])
        c = self.client(op)
        r = c.save("2026-12-15", "create", "t", "c", self.make_photos(9))
        self.assertEqual(len(op.calls), 2)
        self.assertEqual(r["diaryId"], "d1")
        self.assertEqual(r["result"], "created")
        self.assertTrue(r["partial"])
        self.assertTrue(r["queued"])
        self.assertEqual(r["message"], "글과 사진 4장은 저장했어요. 나머지 사진 5장은 다시 보낼게요")
        self.assertNotIn("저장 못 했어요", r["message"])
        pending = self.outbox.pending()
        self.assertEqual([p["mode"] for p in pending], ["append", "append"])
        self.assertEqual([len(p["photos"]) for p in pending], [4, 1])
        self.assertEqual([p["content"] for p in pending], ["", ""])
        # 실패한 묶음은 같은 멱등 키로 보관
        self.assertEqual(
            pending[0]["idempotencyKey"], field(op.calls[1]["body"], "idempotencyKey")
        )

    def test_partial_message_without_text_says_photos_only(self):
        first = {"ok": True, "diaryId": "d1", "result": "appended", "imageCount": 7}
        op = FakeOpener([first, http_error(422, {"code": "IMAGE_REJECTED", "error": "손상"})])
        r = self.client(op).save("2026-12-15", "append", "", "", self.make_photos(6))
        self.assertEqual(r["message"], "사진 4장은 저장했어요. 나머지 사진 2장은 저장하지 못했어요: 손상")

    def test_retry_drops_rest_of_group_after_4xx(self):
        op = FakeOpener([urllib.error.URLError("d")])
        c = self.client(op)
        c.save("2026-12-15", "create", "t", "c", self.make_photos(9))  # 묶음 3개 보관
        c.save("2026-12-16", "create", "t2", "c2", [])  # 다른 저장, 뒤에 줄 섬
        self.assertEqual(len(self.outbox.pending()), 4)
        err = {"code": "DIARY_EXISTS", "error": "e"}
        op.responses = [http_error(409, err), {"ok": True, "result": "created"}]
        results = c.retry_pending()
        retry_calls = op.calls[1:]
        # 15일 저장의 첫 묶음만 보내고, 거절되자 남은 사진 묶음 2개는 보내지 않는다
        self.assertEqual(len(retry_calls), 2)
        self.assertEqual(
            [field(x["body"], "dateKey") for x in retry_calls], ["2026-12-15", "2026-12-16"]
        )
        self.assertEqual(
            [(r["dateKey"], r["mode"]) for r in results],
            [("2026-12-15", "create"), ("2026-12-15", "append"),
             ("2026-12-15", "append"), ("2026-12-16", "create")],
        )
        self.assertEqual(results[0]["result"], err)
        self.assertEqual(
            [r["result"] for r in results[1:3]],
            [
                {"code": "NOT_SENT", "error": "같은 저장의 앞 요청이 거절돼서 나머지 사진 4장은 보내지 않았어요"},
                {"code": "NOT_SENT", "error": "같은 저장의 앞 요청이 거절돼서 나머지 사진 1장은 보내지 않았어요"},
            ],
        )
        self.assertEqual(results[3]["result"], {"ok": True, "result": "created"})
        self.assertEqual(self.outbox.pending(), [])

    def test_retry_drops_group_rest_even_across_a_stop(self):
        # 다른 저장이 사이에 끼어 있고 거기서 멈춰도, 거절된 저장의 남은 묶음은 지운다
        c = self.client(FakeOpener())
        group = {"groupId": "g", "dateKey": "2026-12-15", "title": "", "content": "",
                 "photos": []}
        self.outbox.add({**group, "idempotencyKey": "g0", "mode": "create", "content": "c", "title": "t"})
        self.outbox.add({"idempotencyKey": "h0", "groupId": "h", "dateKey": "2026-12-16",
                         "mode": "create", "title": "t", "content": "c", "photos": []})
        self.outbox.add({**group, "idempotencyKey": "g1", "mode": "append"})
        c.opener.responses = [http_error(409, {"code": "DIARY_EXISTS", "error": "e"}),
                              urllib.error.URLError("d")]
        results = c.retry_pending()
        self.assertEqual(len(c.opener.calls), 2)  # g0, h0 — g1은 보내지 않음
        self.assertEqual([r["result"].get("code") for r in results], ["DIARY_EXISTS", "NOT_SENT"])
        self.assertEqual([p["idempotencyKey"] for p in self.outbox.pending()], ["h0"])
        c.opener.responses = [{"ok": True}]
        c.retry_pending()
        self.assertEqual(
            [field(x["body"], "idempotencyKey") for x in c.opener.calls], ["g0", "h0", "h0"]
        )


    def test_new_save_queues_behind_pending_entries(self):
        op = FakeOpener([urllib.error.URLError("d")])
        c = self.client(op)
        c.save("2026-12-14", "create", "a", "b", [])
        r = c.save("2026-12-15", "create", "c", "d", [])
        self.assertTrue(r.get("queued"))
        self.assertEqual(len(op.calls), 1)  # 두 번째 저장은 보내지 않음
        self.assertEqual(
            [p["dateKey"] for p in self.outbox.pending()], ["2026-12-14", "2026-12-15"]
        )


class ReadTest(ClientTestBase):
    def test_read_gets_date(self):
        op = FakeOpener([{"dateKey": "2026-12-15", "exists": False}])
        r = self.client(op).read("2026-12-15")
        self.assertEqual(r["exists"], False)
        self.assertEqual(op.calls[0]["method"], "GET")
        self.assertEqual(op.calls[0]["url"], "https://m.example/api/v1/diaries/2026-12-15")
        self.assertEqual(op.calls[0]["auth"], "Bearer mem_x")


class ListMonthTest(ClientTestBase):
    def test_list_month_gets_month_with_bearer(self):
        payload = {"month": "2026-12", "diaries": [{"dateKey": "2026-12-15"}]}
        op = FakeOpener([payload])
        r = self.client(op).list_month("2026-12")
        self.assertEqual(r, payload)
        self.assertEqual(op.calls[0]["method"], "GET")
        self.assertEqual(op.calls[0]["url"], "https://m.example/api/v1/diaries?month=2026-12")
        self.assertEqual(op.calls[0]["auth"], "Bearer mem_x")

    def test_list_month_client_error_passthrough(self):
        err = {"code": "INVALID_INPUT", "error": "month는 YYYY-MM 형식이어야 해요"}
        r = self.client(FakeOpener([http_error(400, err)])).list_month("bad")
        self.assertEqual(r, err)

    def test_list_month_network_error(self):
        r = self.client(FakeOpener([urllib.error.URLError("down")])).list_month("2026-12")
        self.assertEqual(r["code"], "NETWORK")
        self.assertEqual(self.outbox.pending(), [])

    def test_photos_gets_date_photos(self):
        payload = {"dateKey": "2026-12-15", "photos": []}
        op = FakeOpener([payload])
        r = self.client(op).photos("2026-12-15")
        self.assertEqual(r, payload)
        self.assertEqual(op.calls[0]["url"], "https://m.example/api/v1/diaries/2026-12-15/photos")
        self.assertEqual(op.calls[0]["auth"], "Bearer mem_x")


class DiaryDetailTest(ClientTestBase):
    def test_merges_photos(self):
        photos = [{"id": "a", "url": "https://s/a", "expiresAt": "x"}]
        op = FakeOpener(
            [{"dateKey": "2026-12-15", "exists": True, "content": "본문"},
             {"dateKey": "2026-12-15", "photos": photos}]
        )
        r = diary_detail(self.client(op), "2026-12-15")
        self.assertEqual(r["photos"], photos)
        self.assertEqual(r["content"], "본문")

    def test_photos_5xx_keeps_content(self):
        op = FakeOpener(
            [{"dateKey": "2026-12-15", "exists": True, "content": "본문"},
             http_error(500, {"code": "INTERNAL", "error": "서버 오류"})]
        )
        r = diary_detail(self.client(op), "2026-12-15")
        self.assertEqual(r["photos"], [])
        self.assertEqual(r["content"], "본문")
        self.assertEqual(r["photosError"], "서버 오류")

    def test_not_exists_skips_photos(self):
        op = FakeOpener([{"dateKey": "2026-12-15", "exists": False}])
        r = diary_detail(self.client(op), "2026-12-15")
        self.assertEqual(r["photos"], [])
        self.assertEqual(len(op.calls), 1)

    def test_read_error_returned_as_is(self):
        op = FakeOpener([urllib.error.URLError("down")])
        r = diary_detail(self.client(op), "2026-12-15")
        self.assertEqual(r["code"], "NETWORK")
        self.assertNotIn("photos", r)


if __name__ == "__main__":
    unittest.main()
