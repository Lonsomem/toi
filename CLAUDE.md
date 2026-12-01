# toi — 저장소 안내 (Claude 가 코드를 읽거나 수정하기 전에 먼저 읽을 것)

사용자: 경찰 수사관. **내부망(오프라인)** 에서 쓰는 도구들. 외부 CDN/웹폰트/외부 JS·CSS·이미지 **절대 금지**.
사용자 선호: **설명은 간단하고 명료하게**, 한국어. PR 은 사용자가 요청할 때만. 개발 브랜치: `master` (2026-11-24부터 로컬 PC(WSL)에서 `master` 에 직접 커밋·푸시. 예전 클라우드 세션 브랜치 `ccr-4ca3e7c9-6uwh9u` 는 더 이상 쓰지 않음).
**여러 플랫폼(Claude Code 로컬/웹, 다른 AI 도구 등)에서 번갈아 수정함** → 어떤 환경이든 작업 전 이 파일과 해당 `docs/*.md` 를 읽고, 작업 후 결정 사항·이유를 해당 문서와 커밋 메시지에 남겨 다음 환경이 같은 기준으로 이어받게 할 것.

## 구성
| 파일 | 설명 | 상세 문서 |
|---|---|---|
| `case-note.html` | 사건 관리 노트 (단일 HTML, 자기 자신을 덮어쓰는 Quine 구조). **📥 외부 사건목록 가져오기** 모달 내장. (2026-11-19) 사건 상태를 템플릿 설정에서 자유롭게 추가·이름변경·삭제 가능. (2026-11-24, 1차) **깃허브 스타일 대시보드 전면 개편은 롤백**하고 원래 디자인(겨울 시즌 리디자인)으로 복귀. 사건개요/비고 입력칸을 **사건별 캘린더**로 교체, 메인 화면 좌측 패널에 **할 일/캘린더 탭**(전체 사건 일정 통합 + D-day 카운터) 추가, 기본 정렬은 사건번호순. (2026-11-24, 2차) **'공통 템플릿 항목' 기능 제거**(데이터는 보존, UI만 삭제), 목록에 **진행중/종결 탭** 추가, 사건을 종결로 바꾸면 **서식을 공통 서식 보관함에 복사할지 확인 모달**, 기본 사건 상태를 **수사중/영장신청/불송치(불입건)결정/송치결정/이송판단/수사중지(관리미제)/종결** 7종으로 개편. (2026-11-24, 3차) 진행중/종결 탭 분류를 전용 `closedTab` 플래그로 재작성(**"종결"로 분류된 사건만** 종결 탭에 들어감 — 불송치/송치결정/이송판단은 더 이상 자동으로 안 들어감, 템플릿 설정에서 상태별 체크박스로 조정; 상단 "종결 사건" 통계도 이 플래그 기준으로 맞춤), 오늘 할 일 패널에 그날 등록된 캘린더 일정도 함께 표시. (2026-11-24, 4차) **죄명별 범죄사실 예문 보관함**을 공통 서식 보관함과 완전히 분리해서 신설(`#chargeFactModal`, 헤더의 "📖 범죄사실 예문" 버튼) — 사건 상세 범죄사실란의 "📖 예문 불러오기"로 현재 죄명과 일치하는 예문을 자동으로 찾아 삽입(0/1/다건 매칭에 따라 다르게 동작). (2026-11-24, 5차) 범죄사실란 아래 **미입력 표시줄**(`OO`/`○○`/남은 `{{...}}` 개수·위치 선택, 복사 시 경고 — 13절) (2026-11-24, 6차) **db-core 연결**: 로드·백업 복구·JSON 가져오기/내보내기·새 사건이 전부 `<script id="db-core">` 경유 — JSON 덮어쓰기 유실 버그 해결, 손상된 내장 DB 는 샘플 대신 읽기 전용+백업 복구 제안(14절). 화면 코드의 `ensure*`/지연 보정은 삭제됨 — 화면 코드는 데이터가 정식 모양이라고 가정하므로 데이터를 새로 만들거나 통째로 바꿀 땐 `DBCore.*` 경유. '기본 템플릿 복원'은 범죄사실 예문·공통 서식을 유지. (2026-11-26) 외부 목록 가져오기: 사건번호 10자리→`YYYY-NNNNN`, 중첩 JSON 경로 펼침, 사람 목록→사건관계인(구분값→고소인/피고소인/참고인 대응표 `template.importRoleMap`), 같은 사건번호는 **빈 칸만 채우는 병합**(`DBCore.applyExternalCase`, 8절). (2026-11-27) 사용자 내부 시스템 키 **기본 매핑 자동 선택**(나머지 키 숨김), 제목 = `[접수단서] 죄명 - 피의자 / 피해자`(빈 값은 제목 안에서만 '불상'), 참고사항은 값만 빈 줄로 이어붙임, 바꾼 매핑은 `template.importMapping`/`importPeopleMap` 에 기억(8절 7). (2026-11-27, 2차) `caseRltnEncn`=범죄사실, `dclrEncn`=사건개요→참고사항 맨 앞으로 정정, 사람 키는 `trprSe`/`kornNm`/`mtelno`/`enrrn`→구분/이름/연락처/주민번호만 자동 매핑·나머지 숨김(8절 8). (2026-11-29) **관계인 분류 = 기본 4종 + 사용자 분류**(`template.customRoles`, ADR-0002): 구분값이 기존 분류와 글자까지 같을 때만 그 분류, 아니면 새 분류 자동 생성(낱말 추측·대응표 삭제). 같은 사람 판정은 같은 분류 안에서 주민번호→연락처→이름. 템플릿 설정 4번 **외부 가져오기 키 설정**(`template.importKeys`, 사건 키·사람 키·메모)이 유일한 매핑 기준(예전 `importMapping` 이전, `importPeopleMap`/`importRoleMap` 초기화). 화면 코드는 `PERSON_ROLES` 대신 `DBCore.roleOrder/roleInfo` 사용(8절 9). (2026-11-29, 2차) 서식 변수 치환은 `DBCore.resolveTemplateText`: 분류 전체 `{{피의자.이름}}`/`{{피의자.수}}`, 반복 블록 `{{#피의자}}…{{/피의자}}`, `|기본값`, 서식 편집의 **🔖 변수 넣기**. 사건 화면은 사람이 있는 분류만 표시, 하위 분류(진정인→고소인) 합치기 삭제(15절). (2026-11-30) 외부 목록: 관계인 **주소** = `dwlRoadAddr`+`dwlRoadBun`+`dwlRoadHo`+`vtmDaddr` 한 줄(null 제외, 같은 필드 여러 키는 빈칸으로 합침), **사건번호 `YYYY-NNNNNN`(6자리) 통일·숫자 일치**(`2026-00001`=`2026-000001`, 기존 사건도 6자리로 표시)(8절 10). (2026-11-30, 2차) 관계인 **분류가 달라도 기존 관계인과 주민번호·연락처가 같으면 기존 사람에 합침**(기존 분류·값 유지·빈 칸만, 이름만 같으면 따로)(8절 11). (2026-11-30, 3차) 상세 배치 변경(1열 사건 일정+**메모**(=`remarks`), 2열 체크보드(스크롤)+범죄사실, 3열 참고사항+관계인), 서식 퀵 런처는 **[📝 서식·양식] 팝업**(`#caseFormsModal`), 외부 목록 **제목은 불러온 값으로 교체**(유일한 덮어쓰기), **공통 서식 보관함만 JSON 백업**(`scope:'globalForms'`, 워크플로 파일 원천)(16절). (2026-12-01) **🧭 워크플로 연동**: 📦 창에서 워크플로 파일 불러오기(`template.workflowBundle`, 통째 교체), 사건 화면 [🧭] 팝업(고르기·흐름도·항목별 넣기·📍 현재 위치 `case.workflow`·상태 제안), 넣은 항목에 출처 `wf` + 꼬리표. `<script id="wf-core">` 는 빌드가 복사(직접 수정 금지) | `docs/case-note.md`, `docs/workflow.md` 11절 |
| `tests/case-note/*.test.js` | `case-note.html` 테스트(저장소 포함, `node` 로 실행 — 방법은 파일 상단). `db-core.test.js` 는 Node 만으로 실행, `missing-slots.test.js`·`entry-points.test.js`(진입점→db-core 연결, 손상 DB 읽기 전용) 는 Playwright 필요 | `docs/case-note.md` 13·14·15절 |
| `docs/adr/*.md` | 되돌리기 어려운 설계 결정 기록(ADR). **재검토 전 반드시 읽을 것** — 0001: 데이터 모양은 `db-core` 단일 모듈, 0002: 관계인 분류 사용자 추가(고정 4종 → 4종+사용자 분류), 0003: 워크플로 = 추천 지도(강제 안 함)·편집 도구 분리, 0004: 워크플로 조건 확장(본문·필드·날짜 등, 나무 모양) + 조건 부품(연결)·단계 부품(복사) | — |
| `samples/case-note-sample.json` | case-note 공유 JSON(v1) 예시 — 가상 사건 5건(고소·피의자 불상·인지·고발/종결·폭행 고소/처벌불원), 사건공통 `접수단서`, 단계별 공통 서식 9건(category=단계). 📦 JSON 백업 창에서 불러오기 / 워크플로 도구 시험 사건·서식 원천용. DBCore 로 생성 | `docs/workflow.md` |
| `workflow-builder.html` | 사건 흐름(워크플로) 편집 도구. **빌드 산출물**. (2026-12-01) 핵심 규칙 `wf-core`(조건·추천·검증·서식 불러오기/비교·rev·흐름도 배치·case-note 넣기 규칙) + **편집 화면**(목록 편집·흐름도·시험 실행·자동 보관·**서식 편집**(새 서식·고치기·변수 넣기, 고친 서식은 공통 서식 다시 불러오기 때 덮어쓰기 기본 꺼짐)·**조건 나무 편집**(상태·글자 칸·필드·날짜·넣은 단계, 비교 10가지)·**🧩 조건 부품(연결)/단계 부품(복사·다시 맞추기·다른 파일에서 가져오기)**, ADR-0004). case-note 🧭 연동 완료 | `docs/workflow.md` 9~12절 |
| `workflow-tools/src/*`, `workflow-tools/build.py` | 위 파일 소스. 빌드가 `case-note.html` 의 `db-core` 를 복사해 넣고, 반대로 `wf-core.js` 를 `case-note.html` 의 `<script id="wf-core">` 에 복사함 | 〃 |
| `tests/workflow/*.test.js` | `wf-core.test.js`(Node 만, 빌드 최신 여부·case-note 사본 일치도 검사), `builder-ui.test.js`(Playwright, 화면). case-note 🧭 팝업은 `tests/case-note/workflow-popup.test.js`(Playwright) | 〃 |
| `samples/workflow-sample.json` | 워크플로 묶음 예시(예시 노트의 공통 서식 9건 + 워크플로 2개) | 〃 |
| `samples/workflow-sample-full.json` | (2026-12-01) **전체 기능 예시 묶음** — 워크플로 4개(사기 고소·피의자 불상·폭행 고소·인지), 조건 부품 4개, 단계 부품 1개(두 워크플로에 넣음), 새 조건 종류 전부, 서식 13건(9건+새 4건). 예시 노트 사건 5건(101 피해금액 6,000만원·105 폭행 추가)과 짝. `wf-core.test.js` W13 이 추천 결과 검사 | 〃 |
| `samples/external-import-sample.json` | 외부 사건목록 가져오기 직접 테스트용 예시 파일(가상 데이터, 사용자 내부 시스템 키 형식) | `docs/case-note.md` 8절 9 |
| `qr-receiver.html` | QR 수신기(폰/웹캠 PC). **빌드 산출물**. (송신은 별도 파일 없이 `pdf-manual-search.html` 의 [📡 QR로 전송] 에 내장 — `qr-sender.html` 은 제거됨) | `docs/qr-transfer.md` |
| `qr-tools/src/*` | 수신기 소스 + **공유 코어**(`core.js` QX, `qr-encoder.js`: 검색기 빌드도 사용). 수정 후 `python3 qr-tools/build.py` | 〃 |
| `pdf-manual-search.html` | 다중 PDF 매뉴얼 검색기(PDF.js 내장, 표 인식). **빌드 산출물** | `docs/pdf-search.md` |
| `pdf-tools/src/*`, `pdf-tools/vendor/*` | 위 파일의 소스·내장 PDF.js (수정 후 `python3 pdf-tools/build.py`) | 〃 |
| `qr-tools/tests/*` | 수동 실행 테스트 스크립트 | `qr-tools/tests/README.md` |
| `case-import.html` | (보류) 사건목록 가져오기 범용 버전 — URL fetch/클립보드 자동 붙여넣기/사건별 상세조회/정규식 값 변환까지 갖춘 독립 도구였으나, 사용자가 "다 집어치우고 단순하게"라고 요청(2026-11-19)해 **`case-note.html`에 내장된 단순 버전으로 대체**. 파일은 남겨뒀지만 현재 권장 경로 아님 | `docs/case-import.md` |
| `clipboard-check.html` | (진단용, 2026-12-01) 한글(HWP) 표를 복사했을 때 브라우저가 받는 형식(HTML 유무·표·쪼개진 변수) 확인 + 다시 복사해 한글에 표로 들어가는지 확인. 서식 편집기를 표 유지(HTML)로 바꿀지 결정용 | `docs/rich-forms.md` |
| `json-viewer.html` | 범용 JSON 트리 뷰어(붙여넣기/파일/URL). 특정 기능에 종속되지 않는 독립 도구 — 트리로 펼쳐보기·검색·경로/값 복사 | `docs/json-viewer.md` |
| (미구현) 내부망 로컬 LLM | QR 전송 대신 내부망 PC에 경량 LLM(Qwen) + RAG 로 매뉴얼 질의. 모델 선택·반입 절차만 검토됨, 코드 없음 | `docs/local-llm.md` |

## 절대 규칙
1. **`qr-receiver.html`/`pdf-manual-search.html` 을 직접 수정하지 말 것.** `qr-tools/src`(→ `python3 qr-tools/build.py`) 또는 `pdf-tools/src`(→ `python3 pdf-tools/build.py`) 수정. `pdf-tools/build.py` 는 `qr-tools/src/core.js`(QX)와 `qr-encoder.js` 를 가져다 쓰므로 이 둘을 바꾸면 **두 빌드를 모두 재실행**. `workflow-builder.html` 도 같음(`workflow-tools/src` → `python3 workflow-tools/build.py`). **`case-note.html` 의 `db-core` 또는 `workflow-tools/src/wf-core.js` 를 바꾸면 워크플로 빌드 재실행**(빌드가 case-note 의 `<script id="wf-core">` 도 갱신 — 그 블록은 직접 수정 금지, `tests/workflow/wf-core.test.js` B0 가 검사).
2. `case-note.html` 의 데이터 모양(기본값·마이그레이션·가져오기/내보내기 규칙)은 **`<script id="db-core">` 에만** 둔다(ADR-0001, `docs/case-note.md` 14절). `case-note.html` 은 단일 파일. 새 동적 영역(innerHTML 로 그리는 컨테이너·카운터 span)을 추가하면 `buildCleanHtmlDocumentString()` 의 `dynamicContainerIds` 에 id 추가.
3. 데이터 변경 후에는 반드시 `this.onStateChanged()`. 스키마 속성 추가 시 기본값은 `db-core` 의 `normalizeTemplate`/`normalizeCase` 에(+ `tests/case-note/db-core.test.js`). 저장은 반드시 `app.encodeForSave()`(검증 인코딩) 경유 — 내장 DB 가 손상돼 열린 경우 `app.readOnly` 로 저장이 막힘(ADR-0001).
4. 공유 JSON(version 1) 형식은 깨지 않는다 (기존 환경 호환). 새 속성은 선택(optional)으로.
5. 한글 데이터 무결성이 최우선: 파일 내용은 바이트로만 다루고, 텍스트는 항상 UTF-8.
6. QR 도구·PDF 검색기 UI 코드는 **구형 Chrome/Edge 호환 문법만** (`?.`, `??`, `catch {}` 등 금지 — 점검: `grep -nE '\?\.|\?\?|catch \{' qr-tools/src/*.js pdf-tools/src/*.js`). PDF.js 는 legacy 빌드.
7. 테스트는 사용자 PC/폰이 아니라 이 컨테이너(headless Chromium)에서만 가능. **실제 폰 카메라 동작, 사용자의 실제 PDF(HWP 변환본 등)에서의 추출 품질은 검증된 적 없음** — 단정적으로 말하지 말 것. (PDF 검색기는 합성 PDF 로만 검증)
8. PDF.js(Apache-2.0)는 `pdf-tools/vendor` 에 원문 그대로 두고 LICENSE 유지. 외부 요청 0건을 유지(`e2e.test.js` 가 검사).

## 작업 흐름
- 수정 → (QR 도구면 build) → 해당 테스트 실행 → `git add`/commit → `git push origin master`.
- 로컬 테스트 환경(WSL): Playwright 는 저장소 밖 `~/.cache/toi-test` 에 설치됨 → `PLAYWRIGHT_DIR=~/.cache/toi-test LANG=C.UTF-8 node tests/case-note/missing-slots.test.js`.
- 커밋 메시지는 한국어, 끝에 시스템이 지정한 Co-Authored-By / Claude-Session 줄.
- 사용자는 "코드 작성 전에 먼저 이야기하자"를 자주 요청함 → 그 경우 설계·질문만 하고 코드는 쓰지 않는다.

## 목표·미구현 항목
**`docs/roadmap.md`** 에 모아 둠(2026-12-01 CLAUDE.md 에서 이동). 원칙: 편집 도구는 별도 파일 → JSON, case-note 는 불러와서 보기·넣기만. 현재 진행: **사건 흐름(워크플로) — 핵심 규칙·편집 화면·case-note 🧭 연동 완료(2026-12-01), 사용해 보고 고칠 것 받는 중** — `docs/workflow.md`(7·9·10·11절), ADR-0003.

## Agent skills

### Issue tracker

이슈는 GitHub `Lonsomem/toi` 저장소의 Issues 에서 관리한다 (`gh` CLI 사용). 자세한 내용은 `docs/agents/issue-tracker.md`.

### Triage labels

기본 라벨 그대로 사용: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. 자세한 내용은 `docs/agents/triage-labels.md`.

### Domain docs

single-context: 저장소 루트에 `GLOSSARY.md` 하나와 `docs/adr/` 하나. 자세한 내용은 `docs/agents/domain.md`.
