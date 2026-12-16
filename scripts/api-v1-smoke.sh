#!/usr/bin/env bash
# 일기 API(/api/v1/diaries) 스모크 — 로컬 dev 서버에 실제 요청을 보내 단계별로 PASS/FAIL을 찍는다.
#
#   bash scripts/api-v1-smoke.sh 2025-03-03
#   PHOTO=/path/small.jpg bash scripts/api-v1-smoke.sh 2025-03-03
#
# 환경 변수
#   BASE   서버 주소 (기본 http://localhost:3000)
#   TOKEN  API 토큰(필수)
#   DATE   일기가 없는 과거 날짜(YYYY-MM-DD). 첫 인자로 줘도 된다. 기본값 없음.
#   PHOTO  작은 jpg 경로(선택). 없으면 사진 단계는 사진 없이 보내고 사진 확인은 SKIP.
#          13단계는 이 사진을 5장 보내므로 다섯 장 합이 4.5MB 미만이어야 한다.
#
# 로컬 테스트 계정 토큰으로만 돌린다. 실계정·운영 주소에 쓰지 않는다. 토큰은 출력하지 않는다.
set -u

BASE="${BASE:-http://localhost:3000}"
TOKEN="${TOKEN:-}"
DATE="${1:-${DATE:-}}"
PHOTO="${PHOTO:-}"

if [ -z "$TOKEN" ]; then echo "TOKEN 환경 변수가 필요해요"; exit 2; fi
if [ -z "$DATE" ]; then echo "DATE가 필요해요: bash scripts/api-v1-smoke.sh YYYY-MM-DD"; exit 2; fi
if [ -n "$PHOTO" ] && [ ! -f "$PHOTO" ]; then echo "PHOTO 파일이 없어요: $PHOTO"; exit 2; fi
command -v jq >/dev/null || { echo "jq가 필요해요"; exit 2; }

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
BODY="$TMP/body.json"
RUN="smoke-$(date +%s)-$RANDOM"
FAILS=0

pass() { echo "PASS $1"; }
fail() { echo "FAIL $1"; echo "     응답: $(head -c 400 "$BODY")"; FAILS=$((FAILS + 1)); }
skip() { echo "SKIP $1 (PHOTO unset)"; }
check() { # check <step> <조건 설명> <참/거짓 명령...>
  local step="$1" what="$2"; shift 2
  if "$@"; then pass "$step $what"; else fail "$step $what"; fi
}
j() { jq -r "$1" "$BODY" 2>/dev/null; }

# get → $STATUS, $BODY
get() {
  STATUS="$(curl -s -o "$BODY" -w '%{http_code}' -H "Authorization: Bearer $TOKEN" \
    "$BASE/api/v1/diaries/$DATE")"
}
# post <추가 curl 인자...> → $STATUS, $BODY. 글자 필드는 --form-string으로 넣는다.
post() {
  STATUS="$(curl -s -o "$BODY" -w '%{http_code}' -H "Authorization: Bearer $TOKEN" \
    -X POST "$BASE/api/v1/diaries" --form-string "dateKey=$DATE" "$@")"
}
photo_args() { # photo_args <장수>
  local n="$1" i
  PHOTO_ARGS=()
  if [ -n "$PHOTO" ]; then
    for ((i = 0; i < n; i++)); do PHOTO_ARGS+=(-F "photos=@$PHOTO;type=image/jpeg"); done
  fi
}
eq() { [ "$1" = "$2" ]; }

echo "BASE=$BASE DATE=$DATE PHOTO=${PHOTO:-(없음)} RUN=$RUN"

# 1. 빈 날
get
check 1 "GET → 200 exists:false" eq "$STATUS/$(j .exists)" "200/false"

# 2. 제목 공백으로 create → 400
post --form-string "mode=create" --form-string "title=   " --form-string "content=본문" \
  --form-string "idempotencyKey=$RUN-k0"
check 2 "create 제목 공백 → 400 INVALID_INPUT" eq "$STATUS/$(j .code)" "400/INVALID_INPUT"

# 3. create (사진 1장)
photo_args 1
K1=(--form-string "mode=create" --form-string "title=스모크 제목" \
  --form-string "content=스모크 본문. 오늘은 공원에 갔다." --form-string "idempotencyKey=$RUN-k1")
post "${K1[@]}" ${PHOTO_ARGS[@]+"${PHOTO_ARGS[@]}"}
check 3 "create → 200 created" eq "$STATUS/$(j .result)" "200/created"
DIARY_ID="$(j .diaryId)"
IMG1="$(j .imageCount)"
if [ -n "$PHOTO" ]; then
  check 3 "create imageCount=1" eq "$IMG1" "1"
else
  skip "3 create imageCount=1"
fi

# 4. 같은 키 재전송 → 같은 응답
post "${K1[@]}" ${PHOTO_ARGS[@]+"${PHOTO_ARGS[@]}"}
check 4 "같은 K1 재전송 → 200 같은 diaryId·imageCount" \
  eq "$STATUS/$(j .diaryId)/$(j .imageCount)" "200/$DIARY_ID/$IMG1"

# 5. 다른 키로 create → 409 DIARY_EXISTS (+ 기존 제목)
post --form-string "mode=create" --form-string "title=두 번째" --form-string "content=두 번째 본문" \
  --form-string "idempotencyKey=$RUN-k2"
check 5 "create 다시 → 409 DIARY_EXISTS (title=스모크 제목)" \
  eq "$STATUS/$(j .code)/$(j .title)" "409/DIARY_EXISTS/스모크 제목"

# 6. 버전 U1
get
U1="$(j .updatedAt)"
check 6 "GET → updatedAt U1 받음" eq "$STATUS/$( [ -n "$U1" ] && [ "$U1" != null ] && echo ok)" "200/ok"

# 7. append 메모
post --form-string "mode=append" --form-string "content=저녁엔 떡볶이" --form-string "idempotencyKey=$RUN-k3"
check 7 "append → 200 appended" eq "$STATUS/$(j .result)" "200/appended"

# 8. 메모 1개, 버전 그대로
get
N1="$(j '.notes[0].id')"
check 8 "GET → notes 1개(저녁엔 떡볶이), updatedAt=U1" \
  eq "$(j '.notes | length')/$(j '.notes[0].text')/$(j .updatedAt)" "1/저녁엔 떡볶이/$U1"

# 9. replace (메모 안 합침)
post --form-string "mode=replace" --form-string "content=합친 본문 1" \
  --form-string "baseUpdatedAt=$U1" --form-string "idempotencyKey=$RUN-k4"
check 9 "replace(base=U1) → 200 replaced" eq "$STATUS/$(j .result)" "200/replaced"

# 10. 메모는 그대로, 새 버전 U2
get
U2="$(j .updatedAt)"
check 10 "GET → notes 1개(N1), content 바뀜, updatedAt U2≠U1" \
  eq "$(j '.notes | length')/$(j '.notes[0].id')/$(j .content)/$( [ "$U2" != "$U1" ] && echo new)" \
  "1/$N1/합친 본문 1/new"

# 11. replace + 메모 합치기 (모르는 id는 무시)
post --form-string "mode=replace" --form-string "content=합친 본문 2. 저녁엔 떡볶이를 먹었다." \
  --form-string "baseUpdatedAt=$U2" \
  --form-string "foldNoteIds=[\"$N1\",\"00000000-0000-0000-0000-000000000000\"]" \
  --form-string "idempotencyKey=$RUN-k5"
check 11 "replace(base=U2, foldNoteIds=[N1, 모르는 id]) → 200 replaced" eq "$STATUS/$(j .result)" "200/replaced"
get
check 11 "GET → notes 0개" eq "$(j .exists)/$(j '.notes | length')" "true/0"
IMG_BEFORE12="$(j .imageCount)"
CONTENT_BEFORE12="$(j .content)"

# 12. 옛 버전으로 replace → 409, 아무것도 안 바뀜
photo_args 1
post --form-string "mode=replace" --form-string "content=옛 버전 본문" \
  --form-string "baseUpdatedAt=$U1" --form-string "idempotencyKey=$RUN-k6" \
  ${PHOTO_ARGS[@]+"${PHOTO_ARGS[@]}"}
check 12 "replace(base=U1 옛값) → 409 DIARY_CHANGED" eq "$STATUS/$(j .code)" "409/DIARY_CHANGED"
get
check 12 "GET → imageCount·content 그대로" \
  eq "$(j .exists)/$(j .imageCount)/$(j .content)" "true/$IMG_BEFORE12/$CONTENT_BEFORE12"

# 13. 사진만 5장 덧붙이기
if [ -n "$PHOTO" ]; then
  photo_args 5
  post --form-string "mode=append" --form-string "content=" --form-string "idempotencyKey=$RUN-k7" \
    "${PHOTO_ARGS[@]}"
  check 13 "append(빈 content, 사진 5장) → 200 imageCount +5" \
    eq "$STATUS/$(j .result)/$(j .imageCount)" "200/appended/$((IMG_BEFORE12 + 5))"
else
  skip "13 append 사진 5장"
fi

# 14. 토큰 없이 → 401
STATUS="$(curl -s -o "$BODY" -w '%{http_code}' -X POST "$BASE/api/v1/diaries" \
  --form-string "dateKey=$DATE" --form-string "mode=create" --form-string "title=x" \
  --form-string "content=x" --form-string "idempotencyKey=$RUN-k8")"
check 14 "Authorization 없이 POST → 401 UNAUTHORIZED" eq "$STATUS/$(j .code)" "401/UNAUTHORIZED"

# 15. 월별 목록 — 이 날짜 항목 1개
MONTH="${DATE:0:7}"
STATUS="$(curl -s -o "$BODY" -w '%{http_code}' -H "Authorization: Bearer $TOKEN" \
  "$BASE/api/v1/diaries?month=$MONTH")"
check 15 "GET ?month=$MONTH → 200, diaries에 $DATE 1개" \
  eq "$STATUS/$(jq -r --arg d "$DATE" '[.diaries[] | select(.dateKey == $d)] | length' "$BODY" 2>/dev/null)" "200/1"

# 16. 잘못된 month → 400
STATUS="$(curl -s -o "$BODY" -w '%{http_code}' -H "Authorization: Bearer $TOKEN" \
  "$BASE/api/v1/diaries?month=2026-13")"
check 16 "GET ?month=2026-13 → 400 INVALID_INPUT" eq "$STATUS/$(j .code)" "400/INVALID_INPUT"

# 17. 그날 사진 주소
STATUS="$(curl -s -o "$BODY" -w '%{http_code}' -H "Authorization: Bearer $TOKEN" \
  "$BASE/api/v1/diaries/$DATE/photos")"
if [ -n "$PHOTO" ]; then
  get
  IMG_COUNT="$(j .imageCount)"
  STATUS="$(curl -s -o "$BODY" -w '%{http_code}' -H "Authorization: Bearer $TOKEN" \
    "$BASE/api/v1/diaries/$DATE/photos")"
  check 17 "GET photos → 200, photos 길이 == imageCount($IMG_COUNT)" \
    eq "$STATUS/$(j '.photos | length')" "200/$IMG_COUNT"
  FIRST_URL="$(j '.photos[0].url')"
  IMG_STATUS="$(curl -s -o /dev/null -w '%{http_code}' "$FIRST_URL")"
  check 17 "첫 사진 url → 200" eq "$IMG_STATUS" "200"
else
  check 17 "GET photos → 200, photos 길이 0 (PHOTO 없음)" eq "$STATUS/$(j '.photos | length')" "200/0"
  skip "17 사진 url 받기"
fi

echo "diaryId=${DIARY_ID:-} url=$BASE/diary/${DIARY_ID:-}"
if [ "$FAILS" -gt 0 ]; then echo "FAIL 총 $FAILS개"; exit 1; fi
echo "모두 통과"
