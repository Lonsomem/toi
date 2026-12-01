// case-note.html 의 <script id="db-core"> (데이터 모양 전담 모듈, docs/adr/0001) 테스트
// 사용: node tests/case-note/db-core.test.js      (브라우저·npm 패키지 불필요, Node 16+)
const fs = require('fs'), path = require('path'), vm = require('vm');
const html = fs.readFileSync(path.resolve(__dirname, '..', '..', 'case-note.html'), 'utf8');
const m = html.match(/<script id="db-core">([\s\S]*?)<\/script>/);

let fails = 0;
const ok = (c, msg) => { if (!c) { fails++; console.log('FAIL', msg); } else console.log('ok  ', msg); };
const clone = x => JSON.parse(JSON.stringify(x));
// 키 순서는 데이터가 아니므로 정렬 후 비교
const canon = x => Array.isArray(x) ? x.map(canon) : (x && typeof x === 'object' ? Object.keys(x).sort().reduce((o, k) => (o[k] = canon(x[k]), o), {}) : x);
const same = (a, b) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));
const finish = () => { console.log(fails ? `\n${fails}건 실패` : '\n전부 통과'); process.exit(fails ? 1 : 0); };

if (!m) { ok(false, '<script id="db-core"> 블록 존재'); finish(); }
const code = m[1];
const ctx = vm.createContext({ btoa, atob, console });
vm.runInContext(code, ctx);
const D = ctx.DBCore;
const NOW = '2026-11-24 10:00';
const decodeDBin = b64 => vm.runInContext('decodeDB', ctx)(b64);

// ---- 오프라인: 네트워크 접근 코드 없음
ok(!/\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon|https?:\/\//.test(code), '오프라인: db-core 에 네트워크 접근 코드 없음');

// ---- S1: 기본 정규화 — 빠진 것만 채우고, 모르는 속성은 보존, 멱등
{
  const raw = {
    version: 4, savedAt: '2026-11-01 09:00', futureTopLevel: { keep: true },
    template: { checklist: ['기록 검토'], forms: [], customFields: [], myTplExtra: 1 },
    cases: [{ id: 'c1', caseNumber: '2026-1', status: '수사중', title: '사기', futureField: '보존',
              checklist: [{ text: '고소인 조사', done: false, myItemExtra: 'x' }] }]
  };
  const db = D.normalizeDB(clone(raw), { now: NOW });
  const c = db.cases[0];
  ok(db.version === 4 && db.savedAt === '2026-11-01 09:00', 'S1 version/savedAt 유지');
  ok(Array.isArray(db.ddayTrackers), 'S1 ddayTrackers 기본값');
  ok(db.futureTopLevel && db.futureTopLevel.keep === true, 'S1 모르는 최상위 속성 보존');
  ok(db.template.myTplExtra === 1 && c.futureField === '보존' && c.checklist[0].myItemExtra === 'x', 'S1 모르는 템플릿/사건/항목 속성 보존');
  ok(c.charge === '' && c.crimeFact === '' && c.reference === '' && c.overview === '' && c.remarks === '', 'S1 사건 문자열 필드 기본값');
  ok(Array.isArray(c.schedules) && Array.isArray(c.forms) && Array.isArray(c.autoLoadedFormIds) && typeof c.customValues === 'object', 'S1 사건 배열/객체 기본값');
  ok(!!c.checklist[0].id && c.checklist[0].text === '고소인 조사', 'S1 체크리스트 id 생성, 내용 유지');
  ok(c.people.filter(p => p.role === 'case').length === 1, 'S1 사건공통 관계인 1명 보장');
  ok(db.template.statusOptions.length === 7 && db.template.statusOptions.find(o => o.value === '종결').closedTab === true, 'S1 상태 설정 기본 7종');
  ok(Array.isArray(db.template.chargeFactExamples) && Array.isArray(db.template.globalForms) && db.template.globalForms.length > 0, 'S1 예문함 [] / 공통서식 기본값');
  ok(['case', 'complainant', 'accused', 'witness'].every(r => Array.isArray(db.template.personRoleFields[r])), 'S1 관계인 역할 필드 4종');
  const again = D.normalizeDB(clone(db), { now: '2030-01-01 00:00' });
  ok(same(again, db), 'S1 멱등: 두 번 정규화 = 한 번');
  ok(same(raw.cases[0].checklist[0], { text: '고소인 조사', done: false, myItemExtra: 'x' }), 'S1 입력 객체를 변경하지 않음');
}

// ---- S2: 구버전 마이그레이션(평면 변수 → 사건관계인) + 저장 전 검증 인코딩
{
  const raw = { version: 4, template: { variables: [{ id: 'v1', name: '피해금액', defaultValue: '' }] },
    cases: [{ id: 'c1', variableValues: { v1: '300만원' }, extraVariables: [{ id: 'x1', name: '계좌', value: '국민 123' }] }] };
  const db = D.normalizeDB(raw, { now: NOW });
  const cp = db.cases[0].people.find(p => p.role === 'case');
  ok(db.template.personRoleFields.case.some(f => f.id === 'v1') && !('variables' in db.template), 'S2 template.variables → 사건공통 역할 필드');
  ok(cp.fieldValues.v1 === '300만원' && cp.extraFields.some(f => f.id === 'x1') && !('variableValues' in db.cases[0]), 'S2 사건 평면 변수 → 사건공통 관계인');
  const kdb = D.normalizeDB({ version: 4, template: {}, cases: [{ id: 'k', crimeFact: '피의자는 ○○○에게 “돈”을 — 😀 편취하였다.\n줄바꿈' }] }, { now: NOW });
  const b64 = D.encodeVerified(kdb);
  ok(same(decodeDBin(b64), kdb), 'S2 한글·특수문자·이모지 인코딩 왕복 일치');
  ok(same(decodeDBin(D.encodeVerified({ v: '짝 없는 서로게이트 \uD800' })), { v: '짝 없는 서로게이트 \uD800' }), 'S2 깨진 유니코드도 손실 없이 왕복');
  // 인코더가 데이터를 망가뜨리는 상황을 흉내 → 검증이 막아야 함
  const realEncode = ctx.encodeDB;
  ctx.encodeDB = obj => realEncode(JSON.parse(JSON.stringify(obj).replace('편취', '????')));
  let threw = false; try { D.encodeVerified(kdb); } catch (e) { threw = true; }
  ctx.encodeDB = realEncode;
  ok(threw, 'S2 인코딩 결과가 원본과 다르면 예외 → 파일 쓰지 않음');
}

// ---- S3: 공유 JSON 덮어쓰기 — 파일에 있는 섹션만 교체, 없는 섹션은 현재 것 유지 (유실 버그 재현)
{
  const cur = D.normalizeDB({ version: 4, template: {
      statusOptions: [{ id: 's1', value: '내사중', group: 'active' }, { id: 's2', value: '종결', group: 'done' }],
      chargeFactExamples: [{ id: 'e1', charge: '사기', title: '중고거래', content: '피의자는 OO' }],
      personRoleFields: { case: [{ id: 'f1', name: '일시' }], complainant: [], accused: [], witness: [] },
      checklist: ['기록 검토'], forms: [{ id: 'fm1', title: '수사보고', content: '...' }] },
    cases: [{ id: 'c1', status: '내사중' }] }, { now: NOW });
  // (a) 오래된 파일: checklist 만 있음 → 나머지 섹션은 현재 것 유지
  const oldFile = { version: 1, template: { checklist: ['새 항목'] }, cases: [{ id: 'n1', status: '진행중' }] };
  const r1 = D.applyShareJson(cur, clone(oldFile), 'replace', { now: NOW }).db;
  ok(same(r1.template.statusOptions, cur.template.statusOptions), 'S3a 파일에 없는 상태 설정 유지');
  ok(same(r1.template.chargeFactExamples, cur.template.chargeFactExamples), 'S3a 파일에 없는 범죄사실 예문 유지');
  ok(same(r1.template.personRoleFields, cur.template.personRoleFields), 'S3a 파일에 없는 관계인 역할 필드 유지');
  ok(same(r1.template.forms, cur.template.forms), 'S3a 파일에 없는 기본 서식 유지');
  ok(same(r1.template.checklist, ['새 항목']), 'S3a 파일에 있는 섹션은 교체');
  ok(r1.cases.length === 1 && r1.cases[0].id === 'n1' && r1.cases[0].status === '수사중', 'S3a 사건 교체 + 구버전 상태 별칭(진행중→수사중)');
  // (b) 왕복: 내보내기 → 덮어쓰기 가져오기 = 동일
  const share = D.toShareJson(cur, { scope: 'all', caseIds: ['c1'], exportedAt: NOW });
  ok(share.version === 1 && share.exportedAt === NOW, 'S3b 공유 JSON version 1');
  const blank = D.normalizeDB({ version: 4, template: {}, cases: [] }, { now: NOW });
  const r2 = D.applyShareJson(blank, JSON.parse(JSON.stringify(share)), 'replace', { now: NOW }).db;
  ok(same(r2.cases, cur.cases), 'S3b 왕복: 사건 동일');
  ok(same(r2.template, cur.template), 'S3b 왕복: 템플릿 동일(상태 설정·예문·관계인 포함)');
  // (c) 사용자 정의 상태가 별칭과 이름이 같으면 바꾸지 않음
  const cur2 = D.normalizeDB({ version: 4, template: { statusOptions: [{ id: 'a', value: '진행중' }] }, cases: [] }, { now: NOW });
  const r3 = D.applyShareJson(cur2, { version: 1, cases: [{ id: 'z', status: '진행중' }] }, 'replace', { now: NOW }).db;
  ok(r3.cases[0].status === '진행중', 'S3c 설정에 있는 상태 이름은 별칭 변환 안 함');
}

// ---- S4: 공유 JSON 병합 — 추가만, 기존 항목은 그대로
{
  const cur = D.normalizeDB({ version: 4, template: {
      statusOptions: [{ id: 's1', value: '수사중', emoji: '🔵' }],
      chargeFactExamples: [{ id: 'e1', charge: '사기', title: '중고거래', content: '본문A' }] },
    cases: [{ id: 'c1', title: '기존', status: '수사중' }] }, { now: NOW });
  const file = { version: 1, template: {
      statusOptions: [{ id: 'x1', value: '수사중', emoji: '🟥' }, { id: 'x2', value: '내사중' }],
      chargeFactExamples: [{ id: 'other', charge: '사기', title: '중고거래', content: '본문A' }, { id: 'e2', charge: '횡령', title: '업무상', content: '본문B' }] },
    cases: [{ id: 'c1', title: '파일쪽 같은 id' }, { id: 'c2', title: '새 사건', status: '진행중' }] };
  const { db, summary } = D.applyShareJson(cur, clone(file), 'merge', { now: NOW });
  const st = db.template.statusOptions;
  ok(st.length === 2 && st[0].emoji === '🔵' && st.some(o => o.value === '내사중'), 'S4 상태: 같은 이름은 기존 유지, 새 이름만 추가');
  const ex = db.template.chargeFactExamples;
  ok(ex.length === 2 && ex.some(e => e.id === 'e2'), 'S4 예문: 같은 죄명+제목+본문은 건너뛰고 새 예문만 추가');
  ok(db.cases.length === 2 && db.cases.find(c => c.id === 'c1').title === '기존', 'S4 사건: 같은 id 는 건너뜀(기존 유지)');
  ok(db.cases.find(c => c.id === 'c2').status === '수사중', 'S4 새 사건 상태 별칭 적용');
  ok(summary.addedCases === 1 && summary.skippedCases === 1 && summary.addedTpl === 2, `S4 결과 요약 ${JSON.stringify(summary)}`);
  ok(cur.template.statusOptions.length === 1 && cur.cases.length === 1, 'S4 현재 DB 객체는 변경하지 않음');
  let threw = false; try { D.applyShareJson(cur, { hello: 1 }, 'merge'); } catch (e) { threw = true; }
  ok(threw, 'S4 사건/템플릿 없는 파일은 거부');
}

// ---- S5: 새 사건 만들기(makeCase) — 새 사건 버튼·외부 목록 가져오기가 같은 규칙 사용
{
  const tpl = D.normalizeDB({ version: 4, template: { statusOptions: [{ value: '내사중' }, { value: '종결' }],
    checklist: ['기록 검토', '고소인 조사'], forms: [{ id: 'f1', title: '수사보고', content: '본문' }] }, cases: [] }, { now: NOW }).template;
  const c = D.makeCase(tpl, { now: NOW });
  ok(c.status === '내사중', 'S5 상태 = 설정의 첫 번째 상태');
  ok(c.createdAt === '2026-11-24' && c.updatedAt === NOW && /^\d{4}-\d{6}$/.test(c.caseNumber), 'S5 날짜·임시 사건번호');
  ok(c.checklist.map(x => x.text).join() === '기록 검토,고소인 조사' && c.checklist.every(x => x.id && x.done === false), 'S5 템플릿 체크리스트 복사');
  ok(c.forms.length === 1 && c.forms[0] !== tpl.forms[0] && c.forms[0].content === '본문', 'S5 템플릿 서식은 복제(공유 안 함)');
  ok(c.people.some(p => p.role === 'case') && Array.isArray(c.schedules), 'S5 정식 사건 모양');
  ok(same(D.normalizeCase(clone(c), tpl, 'x'), c), 'S5 makeCase 결과는 이미 정규화됨');
  const e = D.makeCase(tpl, { now: NOW, fields: { caseNumber: '2026-777', title: '외부', charge: '사기' } });
  ok(e.caseNumber === '2026-000777' && e.title === '외부' && e.charge === '사기' && e.status === '내사중', 'S5 지정 값 우선(외부 가져오기용)');
  ok(D.makeCase(tpl, { now: NOW, fields: { status: '송치' } }).status === '송치결정', 'S5 외부 값의 구버전 상태 이름은 별칭 적용');
  ok(D.makeCase(tpl, { now: NOW, fields: { status: '종결' } }).status === '종결', 'S5 설정에 있는 상태는 그대로');
}

// ---- S6: 사건번호 형식 'YYYY-NNNNNN'(formatCaseNumber) + 숫자 비교(caseNumberKey) — 2026-11-30
{
  const f = D.formatCaseNumber;
  ok(f('2026011111') === '2026-011111' && f(2026000001) === '2026-000001' && f('2026123456') === '2026-123456', 'S6 10자리 → YYYY-6자리(자르지 않음)');
  ok(f('2026-00001') === '2026-000001' && f('2026-1') === '2026-000001' && f(' 2026-000001 ') === '2026-000001', 'S6 짧은 번호는 6자리로 채움');
  ok(f('abc') === 'abc' && f(null) === '' && f('20261') === '20261' && f('2026-12-01') === '2026-12-01', 'S6 다른 형식은 그대로');
  ok(D.formatExternalCaseNumber === f, 'S6 예전 이름 유지');
  const k = D.caseNumberKey;
  ok(k('2026-000001') === k('2026-00001') && k('2026-00001') === k('2026000001') && k('2026-000001') !== k('2027-000001') && k('2026-000010') !== k('2026-000001'), 'S6 숫자 비교');
  ok(D.normalizeCase({ caseNumber: '2026-00001' }, D.normalizeTemplate({}), NOW).caseNumber === '2026-000001', 'S6 기존 사건번호도 6자리로 표시');
}

// ---- S7: 외부 목록 한 건 반영(applyExternalCase) — 새 사건 / 기존 사건 빈 칸만 / 분류 자동(ADR-0002) / 같은 사람 판정
{
  const tpl = D.normalizeTemplate({});
  ok(D.classifyPersonLabel(tpl, '고소인') === 'complainant' && D.classifyPersonLabel(tpl, '피고소인') === 'accused' && D.classifyPersonLabel(tpl, '참고인') === 'witness'
     && D.classifyPersonLabel(tpl, '진정인') === null && D.classifyPersonLabel(tpl, '피진정인') === null, 'S7 기존 분류 이름과 글자까지 같을 때만 그 분류(하위 분류 합치기 없음)');
  ok(D.classifyPersonLabel(tpl, '피의자') === null && D.classifyPersonLabel(tpl, '피해자') === null && D.classifyPersonLabel(tpl, '사건공통') === null
     && D.classifyPersonLabel(tpl, '') === null, 'S7 낱말 추측 없음(피의자·피해자는 새 분류), 사건공통은 대상 아님');
  const tplBefore = JSON.stringify(tpl);

  const inc = { fields: { caseNumber: '2026-11111', crimeFact: '범죄사실', reference: '메모', caseFields: { 접수일시: '2026-01-01' } },
    people: [{ label: '피의자', values: { 이름: '불상', 연락처: '010-1111-1111', 주민번호: '820101-1234567' } },
             { label: '피의자', values: { 이름: '불상', 연락처: '010-2222-2222' } },
             { label: '참고인', values: { 이름: '김목격', 주민번호: '900101-1000000' } },
             { label: '', values: { 이름: '구분없음' } }] };
  const r = D.applyExternalCase(tpl, null, clone(inc), { now: NOW, fieldNames: ['이름', '연락처', '주민번호'] });
  const t1 = r.template, c = r.case;
  const nameOf = (t, p, n) => { const f = t.personRoleFields[p.role].find(x => x.name === n); return f ? p.fieldValues[f.id] : (p.extraFields.find(x => x.name === n) || {}).value; };
  ok(JSON.stringify(tpl) === tplBefore, 'S7 입력 템플릿은 바꾸지 않음');
  ok(r.templateChanged && t1.customRoles.map(x => x.label).join() === '피의자,미분류', 'S7 새 분류 생성(피의자, 빈 구분값은 미분류): ' + t1.customRoles.map(x => x.label));
  const sus = t1.customRoles[0];
  ok(same(t1.personRoleFields[sus.id].map(f => f.name), ['이름', '연락처', '주민번호']), 'S7 새 분류 기본 필드 = 매핑한 필드');
  const accs = c.people.filter(p => p.role === sus.id);
  ok(r.isNew && c.caseNumber === '2026-011111' && c.crimeFact === '범죄사실' && c.title === '' && c.forms.length === 0, 'S7 새 사건 + 값 반영');
  ok(accs.length === 2 && accs[0].slug === '피의자1' && accs[1].slug === '피의자2' && accs[0].label === '피의자' && accs[0].subLabel === '피의자', 'S7 같은 이름(불상)·다른 번호 2명은 따로, 식별자 분류명+번호');
  ok(nameOf(t1, accs[0], '연락처') === '010-1111-1111' && nameOf(t1, accs[0], '주민번호') === '820101-1234567' && nameOf(t1, accs[1], '연락처') === '010-2222-2222', 'S7 각 필드가 제 위치에');
  const w = c.people.find(p => p.role === 'witness');
  ok(w && nameOf(t1, w, '주민번호') === '900101-1000000' && t1.personRoleFields.witness.some(f => f.name === '주민번호') && !w.extraFields.length, 'S7 분류에 없는 필드는 그 분류의 기본 필드로 추가');
  ok(!t1.personRoleFields.accused.some(f => f.name === '주민번호' && f.id.indexOf('pf_acc') === -1), 'S7 값이 안 온 분류엔 필드 추가 안 함');
  const cp = c.people.find(p => p.role === 'case');
  ok(nameOf(t1, cp, '접수일시') === '2026-01-01', 'S7 사건 키 case:필드 → 사건공통 필드');
  ok(same(D.normalizeCase(clone(c), t1, 'x'), c) && same(D.normalizeTemplate(clone(t1)), t1), 'S7 결과는 이미 정규화됨');

  // 기존 사건: 작성된 칸 유지, 빈 칸만. 같은 사람 판정: 주민번호 → 연락처 → 이름 (같은 분류 안에서만)
  const ex = clone(c); ex.crimeFact = '손으로 쓴 범죄사실'; ex.charge = '';
  const fPhone = t1.personRoleFields[sus.id].find(x => x.name === '연락처').id;
  ex.people.find(p => p.slug === '피의자2').fieldValues[fPhone] = '010-2222-2222';
  const inc2 = { fields: { caseNumber: '2026-11111', crimeFact: '새 범죄사실', charge: '사기', status: '종결' },
    people: [{ label: '피의자', values: { 이름: '홍길동', 주민번호: '8201011234567', 주소: '서울' } },      // 주민번호 같음(하이픈 무시) → 피의자1
             { label: '피의자', values: { 이름: '불상', 연락처: '01022222222' } },                          // 연락처 같음 → 피의자2
             { label: '피의자', values: { 이름: '불상', 주민번호: '820101-1******', 연락처: '010-3333-3333' } }, // 가린 주민번호 무시, 연락처 다름 → 새 사람
             { label: '고소인', values: { 이름: '김목격' } },                                                // 다른 분류의 같은 이름 → 합치지 않음
             { label: '진정인', values: { 이름: '홍길동' } }] };
  const before = JSON.stringify(ex);
  const r2 = D.applyExternalCase(t1, ex, inc2, { now: NOW, fieldNames: ['이름'] });
  const t2 = r2.template, c2 = r2.case;
  const s1 = c2.people.find(p => p.slug === '피의자1'), sAll = c2.people.filter(p => p.role === sus.id);
  ok(JSON.stringify(ex) === before, 'S7 입력 사건은 바꾸지 않음');
  ok(!r2.isNew && c2.crimeFact === '손으로 쓴 범죄사실' && c2.charge === '사기' && c2.status === c.status, 'S7 기존 사건: 작성된 칸 유지, 빈 칸만 채움(상태 유지)');
  ok(nameOf(t2, s1, '이름') === '불상' && nameOf(t2, s1, '주소') === '서울', 'S7 주민번호 일치 → 같은 사람(이름 유지, 빈 칸만)');
  ok(sAll.length === 3 && sAll[2].slug === '피의자3' && nameOf(t2, sAll[2], '연락처') === '010-3333-3333', 'S7 연락처 일치 → 같은 사람, 다른 번호 → 새 사람(가린 주민번호는 비교 안 함)');
  const comps = c2.people.filter(p => p.role === 'complainant'), jin = t2.customRoles.find(x => x.label === '진정인');
  ok(comps.length === 1 && jin && c2.people.filter(p => p.role === jin.id).length === 1 && c2.people.filter(p => p.role === 'witness').length === 1, 'S7 다른 분류의 같은 이름은 합치지 않음, 진정인은 별도 분류');
  ok(r2.addedPeople === 3 && r2.filledPeople === 1 && r2.filledFields === 1, 'S7 건수 반환: ' + [r2.addedPeople, r2.filledPeople, r2.filledFields]);
  // isSamePerson 단독: 주민번호 다르면 연락처가 같아도 다른 사람
  const pp = c2.people.find(p => p.slug === '피의자1');
  ok(!D.isSamePerson(pp, t2, { 주민번호: '000000-0000000', 연락처: nameOf(t2, pp, '연락처'), 이름: '불상' }) && D.isSamePerson(pp, t2, { 주민번호: '820101-1234567' })
     && D.isSamePerson(pp, t2, { 이름: '불상' }) && !D.isSamePerson(pp, t2, {}), 'S7 주민번호가 둘 다 있으면 주민번호로만 판정');
}

// ---- S7b: 분류가 달라도 기존 관계인과 주민번호·연락처가 같으면 그 사람으로(기존 분류·값 유지, 빈 칸만, 2026-11-30)
{
  const tpl = D.normalizeTemplate({});
  // 손으로 입력한 고소인·피고소인 (기존 분류)
  const base = D.applyExternalCase(tpl, null, { fields: { caseNumber: '2026-22222' }, people: [
    { label: '고소인', values: { 이름: '홍길동', 연락처: '010-1234-5678' } },
    { label: '피고소인', values: { 이름: '김철수', 주민번호: '800101-1000000' } }] }, { now: NOW }).case;
  const comp = base.people.find(p => p.role === 'complainant'), acc = base.people.find(p => p.role === 'accused');
  const inc = { fields: { caseNumber: '2026-22222' },
    people: [{ label: '피해자', values: { 이름: '홍길동(외부)', 연락처: '01012345678', 주소: '부산' } },   // 연락처 같음 → 고소인에 합침
             { label: '피의자', values: { 이름: '김철수', 주민번호: '8001011000000', 연락처: '010-9999-9999' } }, // 주민번호 같음 → 피고소인에 합침
             { label: '피해자', values: { 이름: '김철수', 주민번호: '800101-1000000' } },                // 쌍방: 같은 사람 다시 → 또 합침
             { label: '피해자', values: { 이름: '홍길동' } }] };                                        // 이름만 같음 → 합치지 않음
  const r = D.applyExternalCase(tpl, base, inc, { now: NOW, fieldNames: ['이름'] });
  const c = r.case, t = r.template;
  const val = (p, n) => { const x = t.personRoleFields[p.role].find(y => y.name === n); return x ? p.fieldValues[x.id] : undefined; };
  const comp2 = c.people.find(p => p.id === comp.id), acc2 = c.people.find(p => p.id === acc.id);
  ok(val(comp2, '이름') === '홍길동' && val(comp2, '주소') === '부산' && comp2.role === 'complainant', 'S7b 연락처 일치 → 분류 달라도 기존 고소인에 합침(이름 유지, 빈 칸만)');
  ok(val(acc2, '연락처') === '010-9999-9999' && acc2.role === 'accused', 'S7b 주민번호 일치 → 기존 피고소인에 합침');
  const p1 = c.people.find(p => p.role === 'complainant');
  ok(D.isSamePerson(p1, t, { 연락처: '010.1234.5678' }, true) && D.isSamePerson(p1, t, { 연락처: '(010) 1234 5678' }, true)
     && D.isSamePerson(p1, t, { 연락처: '+82 10-1234-5678' }, true) && !D.isSamePerson(p1, t, { 연락처: '010-1234-567*' }, true), 'S7b 번호는 숫자만 비교(하이픈·점·괄호·공백·+82 무시, 가린 번호는 비교 안 함)');
  ok(D.isSamePerson(acc2, t, { 주민번호: '800101 1000000' }, true) && D.isSamePerson(acc2, t, { 주민번호: '8001011000000' }, true), 'S7b 주민번호 가운데 - 없어도 같은 사람');
  ok(!t.customRoles.some(x => x.label === '피의자'), 'S7b 합쳐진 사람 때문에 새 분류를 만들지 않음');
  const vic = t.customRoles.find(x => x.label === '피해자');
  ok(vic && c.people.filter(p => p.role === vic.id).length === 1, 'S7b 쌍방(같은 사람 두 번)은 한 명에 합치고, 이름만 같은 사람은 따로');
}

// ---- S7c: 같은 뜻의 필드 이름 — 주민번호=주민등록번호, 연락처=휴대전화번호 (2026-11-30)
{
  const tpl = D.normalizeTemplate({});
  tpl.personRoleFields.complainant = tpl.personRoleFields.complainant.filter(f => f.name !== '주민번호' && f.name !== '연락처')
    .concat([{ id: 'pf_x_rrn', name: '주민등록번호', defaultValue: '' }, { id: 'pf_x_tel', name: '휴대전화번호', defaultValue: '' }]);
  const t0 = D.normalizeTemplate(tpl);
  const base = D.applyExternalCase(t0, null, { fields: { caseNumber: '2026-33333' }, people: [
    { label: '고소인', values: { 이름: '홍길동', 주민등록번호: '800101-1000000' } },
    { label: '고소인', values: { 이름: '이영희', 휴대전화번호: '010-5555-6666' } }] }, { now: NOW }).case;
  const r = D.applyExternalCase(t0, base, { fields: { caseNumber: '2026-33333' }, people: [
    { label: '피해자', values: { 이름: '홍길동', 주민번호: '8001011000000', 연락처: '010-1111-2222' } },   // 주민등록번호 칸과 비교 → 합침, 연락처 → 휴대전화번호 칸
    { label: '고소인', values: { 이름: '이영희(외부)', 연락처: '01055556666', 주민번호: '900101-2000000' } }] }, { now: NOW, fieldNames: ['이름'] });
  const c = r.case, t = r.template;
  const comps = c.people.filter(p => p.role === 'complainant');
  ok(comps.length === 2 && !t.customRoles.some(x => x.label === '피해자'), 'S7c 주민번호 = 주민등록번호 칸으로 같은 사람 판정(분류 달라도 합침)');
  ok(comps[0].fieldValues.pf_x_tel === '010-1111-2222' && comps[1].fieldValues.pf_x_rrn === '900101-2000000', 'S7c 연락처 → 휴대전화번호 칸, 주민번호 → 주민등록번호 칸에 채움');
  ok(!t.personRoleFields.complainant.some(f => f.name === '주민번호' || f.name === '연락처') && comps.every(p => !p.extraFields.length), 'S7c 같은 뜻의 칸이 있으면 새 칸을 만들지 않음');
}

// ---- S7d: 기존 사건 제목은 불러온 제목으로 바꿈(다른 칸은 빈 칸만) / 공통 서식 보관함만 내보내기·불러오기 (2026-11-30)
{
  const tpl = D.normalizeTemplate({});
  const base = D.applyExternalCase(tpl, null, { fields: { caseNumber: '2026-44444', title: '손으로 쓴 제목', crimeFact: '기존 범죄사실' }, people: [] }, { now: NOW }).case;
  const r = D.applyExternalCase(tpl, base, { fields: { caseNumber: '2026-44444', title: '[고소] 사기 - 홍길동 / 김철수', crimeFact: '새 범죄사실' }, people: [] }, { now: NOW });
  ok(r.case.title === '[고소] 사기 - 홍길동 / 김철수' && r.case.crimeFact === '기존 범죄사실' && r.filledFields === 1, 'S7d 제목만 불러온 값으로 바꿈(범죄사실은 유지)');
  const r2 = D.applyExternalCase(tpl, r.case, { fields: { caseNumber: '2026-44444', title: '' }, people: [] }, { now: NOW });
  ok(r2.case.title === '[고소] 사기 - 홍길동 / 김철수' && r2.filledFields === 0, 'S7d 불러온 제목이 비면 기존 제목 유지, 같은 제목이면 변경 없음');

  const db = D.normalizeDB({ template: tpl, cases: [base] }, { now: NOW });
  db.template.globalForms = [{ id: 'g1', title: '출석요구', content: '{{사건번호}} 출석' }];
  const out = D.toShareJson(db, { scope: 'globalForms', exportedAt: NOW });
  ok(out.version === 1 && same(Object.keys(out.template), ['globalForms']) && out.template.globalForms[0].title === '출석요구' && !('cases' in out), 'S7d 공통 서식만 내보내기(template.globalForms 하나, cases 없음)');
  const db2 = clone(db); db2.template.globalForms = [{ id: 'g2', title: '다른 서식', content: 'x' }]; db2.template.checklist = ['유지될 항목'];
  const rep = D.applyShareJson(db2, clone(out), 'replace', { now: NOW }).db;
  ok(rep.cases.length === 1 && same(rep.template.globalForms.map(g => g.id), ['g1']) && same(rep.template.checklist, ['유지될 항목']), 'S7d 덮어쓰기로 불러오면 공통 서식만 교체(사건·다른 설정 유지)');
  const tplOnly = D.toShareJson(db, { scope: 'template', exportedAt: NOW });
  const rep2 = D.applyShareJson(db2, clone(tplOnly), 'replace', { now: NOW }).db;
  ok(Array.isArray(tplOnly.cases) && !tplOnly.cases.length && rep2.cases.length === 1 && same(rep2.template.globalForms.map(g => g.id), ['g1']), 'S7d 서식·템플릿만 파일(cases: [])을 덮어쓰기로 불러와도 사건 목록 유지');
  const mer = D.applyShareJson(db2, clone(out), 'merge', { now: NOW }).db;
  ok(mer.cases.length === 1 && same(mer.template.globalForms.map(g => g.id), ['g2', 'g1']), 'S7d 병합으로 불러오면 공통 서식 추가만');
}

// ---- S8: 외부 목록 키 설정(importKeys) — 처음 값·매핑·제목 조합('불상')·참고사항 이어붙이기·창에서 바꾼 매핑 반영 (8절 9)
{
  const tpl = D.normalizeTemplate({});
  ok(tpl.importMapping === undefined && tpl.importPeopleMap === undefined && tpl.importRoleMap === undefined, 'S8 예전 매핑 속성 없음');
  ok(tpl.importKeys.caseKeys.length === 9 && same(tpl.importKeys.peopleKeys.map(r => r.key + '=' + r.field), ['trprSe=구분', 'kornNm=이름', 'mtelno=연락처', 'enrrn=주민번호', 'dwlRoadAddr=주소', 'dwlRoadBun=주소', 'dwlRoadHo=주소', 'vtmDaddr=주소']), 'S8 키 설정 처음 값 = 기본 매핑');
  const keys = ['rno', 'rcptCivPvsCd', 'susInfo', 'victInfo', 'caseMemoCn', 'etcCd', 'detail.data.caseInfoVo.caseRltnEncn',
    'detail.data.caseInfoVo.dclrEncn', 'detail.data.caseInfoVo.rcptCrmeName', 'detail.data.objpnInfoVo'];
  const kinds = { 'detail.data.objpnInfoVo': 'list' };
  const init = D.externalMappingFor(keys, kinds, tpl);
  ok(init.mapping.rno === 'caseNumber' && init.mapping.rcptCivPvsCd === 'titleClue' && init.mapping.susInfo === 'titleSuspect'
     && init.mapping.victInfo === 'titleVictim' && init.mapping['detail.data.caseInfoVo.rcptCrmeName'] === 'charge'
     && init.mapping['detail.data.caseInfoVo.caseRltnEncn'] === 'crimeFact' && init.mapping.caseMemoCn === 'reference'
     && init.mapping['detail.data.caseInfoVo.dclrEncn'] === 'reference' && init.mapping['detail.data.objpnInfoVo'] === 'people'
     && init.mapping.etcCd === 'skip', 'S8 키 설정대로 매핑');
  ok(init.missing.length === 0, 'S8 빠진 키 없음');
  ok(D.externalMappingFor(['rno', 'caseMemoCn'], {}, tpl).missing.length === 7, 'S8 파일에 없는 설정 키 목록');
  ok(D.externalMappingFor(['detail.data.objpnInfoVo'], {}, tpl).mapping['detail.data.objpnInfoVo'] === 'skip', 'S8 값 키에는 사람 목록 매핑 안 함');
  ok(same(D.externalPeopleMappingFor(['trprSe', 'kornNm', 'addrNm'], tpl), { trprSe: '구분', kornNm: '이름', addrNm: 'skip' }), 'S8 사람 키 매핑 = 설정, 나머지 사용 안 함');

  const row = { rno: '2026011111', rcptCivPvsCd: '진정', susInfo: null, victInfo: '홍길동', caseMemoCn: '메모',
    'detail.data.caseInfoVo.caseRltnEncn': '범죄사실', 'detail.data.caseInfoVo.dclrEncn': '사건개요', 'detail.data.caseInfoVo.rcptCrmeName': '사기' };
  const f = D.buildExternalFields(init.mapping, k => row[k], tpl);
  ok(f.title === '[진정] 사기 - 불상 / 홍길동', 'S8 제목 조합, null 은 불상: ' + f.title);
  ok(same(f.caseFields, { 접수단서: '진정' }), 'S8 접수단서는 사건공통 필드 접수단서에도 저장');
  const ex = D.applyExternalCase(tpl, null, { fields: Object.assign({ caseNumber: '2026-055555' }, f), people: [] }, { now: NOW });
  const cp = ex.case.people.find(p => p.role === 'case'), cf = ex.template.personRoleFields.case.find(x => x.name === '접수단서');
  ok(cf && cp.fieldValues[cf.id] === '진정' && D.resolveTemplateText('{{사건.접수단서}}', ex.case, ex.template) === '진정', 'S8 접수단서 → {{사건.접수단서}}');
  ok(f.charge === '사기' && f.crimeFact === '범죄사실' && f.reference === '사건개요\n\n메모' && f.caseNumber === undefined, 'S8 죄명·범죄사실·참고사항(사건개요→빈 줄→메모, 키 이름 없음)');
  const f2 = D.buildExternalFields(init.mapping, k => (k === 'rno' ? '1' : undefined), tpl);
  ok(f2.title === '[불상] 불상 - 불상 / 불상' && f2.charge === undefined && f2.reference === undefined && f2.caseFields === undefined, 'S8 값이 전부 없으면 제목만 불상, 다른 칸은 비움');
  ok(D.composeExternalTitle({ clue: ' ', charge: '절도' }) === '[불상] 절도 - 불상 / 불상', 'S8 빈 문자열도 불상');
  const f3 = D.buildExternalFields({ a: 'case:접수일시', b: 'case:접수일시' }, k => k.toUpperCase(), tpl);
  ok(same(f3.caseFields, { 접수일시: 'A\n\nB' }), 'S8 case:필드 → caseFields(빈 줄로 이어붙임)');

  // 창에서 바꾼 매핑 → 설정 반영 (새 템플릿 반환, 입력 불변)
  const t0 = clone(tpl);
  t0.importKeys.caseKeys[0].memo = '사건번호 10자리';
  const changed = Object.assign({}, init.mapping, { etcCd: 'case:기타코드', caseMemoCn: 'skip', rno: 'caseNumber' });
  const t2 = D.rememberExternalMapping(t0, changed, { trprSe: '구분', kornNm: '이름', addrInfo_roadAddr: '주소', mtelno: 'skip' });
  ok(t0.importKeys.caseKeys.length === 9, 'S8 입력 템플릿 불변');
  const ck = t2.importKeys.caseKeys;
  ok(ck.find(r => r.key === 'etcCd').target === 'case:기타코드' && !ck.some(r => r.key === 'caseMemoCn') && ck.find(r => r.key === 'rno').memo === '사건번호 10자리', 'S8 사건 키: 추가·삭제(사용 안 함)·메모 유지');
  const pk = t2.importKeys.peopleKeys;
  ok(pk.find(r => r.key === 'addrInfo_roadAddr').field === '주소' && !pk.some(r => r.key === 'mtelno') && pk.some(r => r.key === 'enrrn'), 'S8 사람 키: 추가·삭제, 파일에 없던 키는 유지');
  ok(D.externalMappingFor(['etcCd'], {}, t2).mapping.etcCd === 'case:기타코드', 'S8 다음 가져오기에 반영');
}

// ---- S9: 사용자 분류(customRoles)·키 설정 정규화·예전 설정 이전·공유 JSON (ADR-0002)
{
  const old = D.normalizeTemplate({ importMapping: { etcCd: 'remarks', caseMemoCn: 'skip' }, importPeopleMap: { mtelno: 'skip', trprSe: 'skip' }, importRoleMap: { 피의자: 'accused' } });
  const ck = old.importKeys.caseKeys;
  ok(ck.find(r => r.key === 'etcCd').target === 'remarks' && !ck.some(r => r.key === 'caseMemoCn'), 'S9 예전 사건 키 매핑은 키 설정으로 이전');
  ok(old.importKeys.peopleKeys.find(r => r.key === 'mtelno').field === '연락처' && old.importKeys.peopleKeys.find(r => r.key === 'trprSe').field === '구분'
     && old.importRoleMap === undefined && old.importPeopleMap === undefined, 'S9 예전 사람 키 매핑·대응표는 초기화(기본 4개 다시 적용)');
  ok(same(D.normalizeTemplate(clone(old)), old), 'S9 멱등');
  const t = D.normalizeTemplate({ customRoles: [{ id: 'role_a', label: ' 피의자 ' }, { id: 'complainant', label: '가짜' }, { label: '' }, 'x'],
    importKeys: { caseKeys: [{ key: 'rno', target: 'caseNumber' }, { key: '', target: 'charge' }, { key: 'z', target: '엉뚱' }, { key: 'rno', target: 'charge' }],
                  peopleKeys: [{ key: 'kornNm', field: '이름', memo: '성명' }, { key: 'q', field: '' }] } });
  ok(t.customRoles.length === 1 && t.customRoles[0].label === '피의자' && t.customRoles[0].icon && same(t.personRoleFields.role_a, []), 'S9 사용자 분류 정규화(빈·중복·기본 키 제외, 필드 목록 생성)');
  ok(t.importKeys.caseKeys.length === 1 && t.importKeys.peopleKeys.length === 5 && t.importKeys.peopleKeys[0].memo === '성명', 'S9 키 설정 정규화(빈 키·잘못된 대상·중복 제외, 메모 유지)');
  ok(D.roleOrder(t).join() === 'case,complainant,accused,witness,role_a' && D.roleInfo(t, 'role_a').label === '피의자' && D.roleInfo(t, 'nope') === null, 'S9 roleOrder/roleInfo');
  ok(D.slugBase('피의자(법인)') === '피의자법인' && D.slugBase('()') === '관계인', 'S9 식별자 이름은 한글·영문·숫자·밑줄만');
  // 사용자 분류 관계인이 있는 사건: 정규화·공유 JSON 왕복에서 유지
  const db = D.normalizeDB({ template: t, cases: [{ id: 'c1', people: [{ role: 'role_a', fieldValues: {} }] }] }, { now: NOW });
  ok(db.cases[0].people.find(p => p.role === 'role_a').slug === '피의자1', 'S9 사용자 분류 관계인 식별자 기본값');
  const share = D.toShareJson(db, { exportedAt: NOW });
  const back = D.applyShareJson(D.normalizeDB({}, { now: NOW }), JSON.parse(JSON.stringify(share)), 'merge', { now: NOW }).db;
  ok(back.template.customRoles.some(r => r.id === 'role_a') && Array.isArray(back.template.personRoleFields.role_a) && back.cases[0].people.some(p => p.role === 'role_a'), 'S9 공유 JSON 병합에 사용자 분류 포함');
}

// ---- S10: 서식 변수 치환(resolveTemplateText) — 기존 변수·분류 전체·반복 블록·|기본값 (15절)
{
  const t = D.normalizeTemplate({ customRoles: [{ id: 'role_s', label: '피의자' }, { id: 'role_v', label: '피해자' }] });
  t.personRoleFields.role_s = [{ id: 'f_n', name: '이름', defaultValue: '' }, { id: 'f_t', name: '연락처', defaultValue: '' }, { id: 'f_a', name: '주소', defaultValue: '' }];
  const P = (role, slug, n, tel, addr) => ({ id: slug, role, slug, subLabel: '', label: '', fieldValues: { f_n: n, f_t: tel, f_a: addr || '' }, removedFieldIds: [], extraFields: [] });
  const c = D.normalizeCase({ caseNumber: '2026-1', charge: '사기', people: [
    { role: 'case', slug: '사건', fieldValues: { pf_case_datetime: '2026-10-01' } },
    P('role_s', '피의자1', '홍길동', '010-1', '서울'), P('role_s', '피의자2', '김철수', '', '')] }, t, NOW);
  const R = x => D.resolveTemplateText(x, c, t);
  ok(R('{{사건번호}} {{죄명}} {{비고}}|') === '2026-000001 사기 |' && R('{{비고|없음}}') === '없음', 'S10 사건 칸(빈 값은 빈칸, |기본값)');
  ok(R('{{피의자1.이름}}/{{피의자2.연락처}}/{{피의자2.주소|불상}}/{{사건.일시}}') === '홍길동/OO/불상/2026-10-01', 'S10 식별자.필드(빈 값 OO, |기본값)');
  ok(R('{{피의자9.이름}}|{{피의자1.없는필드}}|{{모름.이름}}') === '{{피의자9.이름}}|{{피의자1.없는필드}}|{{모름.이름}}', 'S10 없는 식별자·필드·분류는 그대로');
  ok(R('{{피의자.이름}}/{{피의자.연락처}}/{{피의자.수}}/{{피해자.수}}/{{피해자.이름|없음}}') === '홍길동, 김철수/010-1/2/0/없음', 'S10 분류 전체: 이어붙임·수·빈 분류');
  ok(R('{{#피의자}}\n{{순번}}. {{이름}} ({{연락처|연락처 불상}}) {{죄명}} {{없는필드}}\n{{/피의자}}') === '1. 홍길동 (010-1) 사기 OO\n2. 김철수 (연락처 불상) 사기 OO', 'S10 반복 블록: 사람마다, 순번, |기본값, 사건 칸');
  ok(R('앞{{#피해자}}x{{/피해자}}뒤') === '앞뒤' && R('{{#모름}}x{{/모름}}') === '{{#모름}}x{{/모름}}', 'S10 사람 없는 블록은 비움, 없는 분류 블록은 그대로');
  ok(R('') === '' && D.resolveTemplateText('{{사건번호}}', null, t) === '{{사건번호}}', 'S10 빈 입력·사건 없음');
}

// ---- S11: 관계인 주소 — 여러 키를 한 줄로(null 제외), 기존 설정엔 주소 키 1회만 추가 (2026-11-30)
{
  const tpl = D.normalizeTemplate({});
  const sub = D.externalPeopleMappingFor(['vtmDaddr', 'trprSe', 'kornNm', 'dwlRoadHo', 'dwlRoadBun', 'dwlRoadAddr'], tpl);
  const r = D.buildExternalPersonValues(sub, { trprSe: '피해자', kornNm: '김가상', dwlRoadAddr: '서울특별시 가상구 테스트로', dwlRoadBun: '12', dwlRoadHo: null, vtmDaddr: '101동 202호' }, tpl);
  ok(r.label === '피해자' && r.values.이름 === '김가상' && r.values.주소 === '서울특별시 가상구 테스트로 12 101동 202호', 'S11 주소 한 줄(설정 순서, null 제외): ' + r.values.주소);
  const r2 = D.buildExternalPersonValues(sub, { trprSe: '피의자', kornNm: '불상', dwlRoadAddr: null, dwlRoadBun: null, dwlRoadHo: null, vtmDaddr: ' ' }, tpl);
  ok(r2.values.주소 === undefined, 'S11 주소 값이 전부 없으면 주소 안 넣음');
  const old = D.normalizeTemplate({ importKeys: { caseKeys: [{ key: 'rno', target: 'caseNumber' }], peopleKeys: [{ key: 'kornNm', field: '이름' }] } });
  ok(same(old.importKeys.peopleKeys.map(x => x.key), ['kornNm', 'dwlRoadAddr', 'dwlRoadBun', 'dwlRoadHo', 'vtmDaddr']) && old.importKeys.addressKeysAdded === true, 'S11 기존 설정에 주소 키 추가');
  old.importKeys.peopleKeys = old.importKeys.peopleKeys.filter(x => x.key !== 'vtmDaddr');
  ok(!D.normalizeTemplate(old).importKeys.peopleKeys.some(x => x.key === 'vtmDaddr'), 'S11 사용자가 지운 주소 키는 다시 안 넣음');
}

// ---- S12: 사건 흐름(워크플로) — 선택 속성: 노트 묶음은 객체만, 사건 선택은 {id, stageId} (docs/workflow.md 11절)
{
  const t = D.normalizeTemplate({ workflowBundle: 'x', workflowNoStatusSuggest: 'yes' });
  ok(!('workflowBundle' in t) && t.workflowNoStatusSuggest === false, 'S12 묶음이 객체가 아니면 삭제, 상태 제안 끔 설정은 true 일 때만 true');
  const t2 = D.normalizeTemplate({ workflowBundle: { workflows: [], keep: 1 }, workflowNoStatusSuggest: true });
  ok(same(t2.workflowBundle, { workflows: [], keep: 1 }) && t2.workflowNoStatusSuggest === true && !('workflowBundle' in D.normalizeTemplate({})), 'S12 묶음 객체는 그대로 보존(속 모양은 wf-core), 없으면 안 만듦');
  const n = (w) => D.normalizeCase({ workflow: w, checklist: [{ text: 'a', wf: { wfId: 'w', stageId: 's', key: 'chk:a' } }] }, t2, NOW);
  const a = n({ id: 'wf_1', extra: 1 }), b = n({ stageId: 's' }), c = n('wf_1');
  ok(same(a.workflow, { id: 'wf_1', stageId: '', extra: 1 }) && !('workflow' in b) && !('workflow' in c), 'S12 사건 워크플로: id 없거나 객체 아니면 삭제, stageId 기본 빈 값');
  ok(!('workflow' in D.normalizeCase({}, t2, NOW)) && same(a.checklist[0].wf, { wfId: 'w', stageId: 's', key: 'chk:a' }), 'S12 없으면 안 만듦, 넣은 항목의 출처(wf) 보존');
  const share = D.toShareJson({ template: t2, cases: [a] }, { exportedAt: NOW });
  const back = D.applyShareJson(D.normalizeDB({}, { now: NOW }), share, 'replace', { now: NOW }).db;
  ok(same(back.template.workflowBundle, t2.workflowBundle) && back.cases[0].workflow.id === 'wf_1', 'S12 전체 백업 JSON 에 묶음·사건 선택 포함, 되살아남');
  ok(!('workflowBundle' in D.toShareJson({ template: t2, cases: [] }, { scope: 'globalForms' }).template), 'S12 공통 서식만 백업에는 묶음 없음');
}

// ---- S13: 한글(HWP) 표 서식 — 원문 보관·원본 가리키기·고정·치환(주석 안까지) (docs/rich-forms.md)
{
  const HWP = '<html><head><style><!-- P.a{} --></style></head><body><!--StartFragment--><!--<HWPDATA><CHAR>{{사건번호}}</CHAR><CHAR>{{피고소인.이름}}</CHAR></HWPDATA>--><table><tr><td onclick="x()">{{사건번호}}<img src="file:///a.png"></td><td>{{피고소인.주소}}</td></tr></table><!--EndFragment--></body></html>';
  const t = D.normalizeTemplate({ globalForms: [{ id: 'g1', title: '표', content: '{{사건번호}}', kind: 'hwp', html: HWP }, { id: 'g2', kind: 'hwp', title: '깨짐' }] });
  ok(D.isHwpForm(t.globalForms[0]) && !D.isHwpForm(t.globalForms[1]) && !('html' in t.globalForms[1]), 'S13 원문 없는 한글 표 서식은 글자 서식으로');
  const ref = D.caseFormFromGlobal(t.globalForms[0]);
  ok(ref.kind === 'hwp' && !ref.html && ref.ref.globalId === 'g1' && ref.content === '{{사건번호}}', 'S13 사건엔 원본을 가리키기만(원문 복사 안 함)');
  ok(!('kind' in D.caseFormFromGlobal({ id: 'x', title: 'a', content: 'b' })), 'S13 글자 서식은 그대로 복사');
  const c = D.normalizeCase({ caseNumber: '2026-000001', forms: [ref, { kind: 'hwp', ref: {} }], people: [
    { role: 'accused', fieldValues: { pf_acc_name: '홍<길>동&', pf_acc_address: '서울\n가상로 1' } }] }, t, NOW);
  ok(c.forms[0].ref.globalId === 'g1' && !D.isHwpForm(c.forms[1]), 'S13 정규화: 가리킴 유지, 빈 가리킴은 글자 서식');
  ok(D.hwpFormHtml(c.forms[0], t) === HWP && D.hwpFormHtml(c.forms[0], D.normalizeTemplate({})) === '', 'S13 원문 찾기(공통 서식), 없으면 빈 값');
  const tw = Object.assign({}, t, { workflowBundle: { forms: [{ id: 'w1', kind: 'hwp', html: 'WF' }] } });
  ok(D.hwpFormHtml({ kind: 'hwp', ref: { wfFormId: 'w1', globalId: 'g1' } }, tw) === 'WF', 'S13 워크플로 서식 먼저, 없으면 공통 서식');

  const r = D.resolveHwpHtml(HWP, c, t);
  ok(r.includes('<CHAR>2026-000001</CHAR><CHAR>홍&lt;길&gt;동&amp;</CHAR>'), 'S13 주석 안(한글 자체 데이터)까지 치환, 태그 형식이면 값의 <>& 바꿈: ' + r);
  ok(r.includes('<td onclick="x()">2026-000001') && r.includes('<td>서울 가상로 1</td>'), 'S13 보이는 HTML 도 치환, 줄바꿈은 공백');
  ok(D.resolveHwpHtml('<!--plain {{사건번호}}-->', { caseNumber: 'a--b<c', people: [] }, t) === '<!--plain a- -b<c-->', 'S13 태그 없는 주석: 값 그대로(주석 끝 표시 -- 만 피함)');
  const pv = D.hwpPreviewHtml(r);
  ok(!/<img|onclick/i.test(pv) && pv.includes('<table>'), 'S13 미리보기용: 이미지·이벤트 속성 제거');

  const cases = [clone(c)];
  const after = Object.assign({}, t, { globalForms: [] });
  ok(D.pinHwpForms(cases, t, after) === 1 && cases[0].forms[0].html === HWP && !cases[0].forms[0].ref, 'S13 원본이 없어지기 전 사건 서식에 원문 고정');
  ok(D.pinHwpForms([clone(c)], t, t) === 0, 'S13 원본이 남으면 고정 안 함');
  const db = D.normalizeDB({ template: t, cases: [c] }, { now: NOW });
  const out = D.applyShareJson(db, { version: 1, template: { globalForms: [] } }, 'replace', { now: NOW }).db;
  ok(out.cases[0].forms[0].html === HWP, 'S13 공유 JSON 덮어쓰기로 공통 서식이 바뀌어도 남는 사건은 원문 고정');
  const two = Object.assign({}, c, { people: c.people.concat([D.normalizeCase({ people: [{ role: 'accused', fieldValues: { pf_acc_name: '김' } }] }, t, NOW).people.find(p => p.role === 'accused')]) });
  ok(D.resolveTemplateText('{{#피고소인}}{{이름}}{{/피고소인}}', two, t, { escape: x => '[' + x + ']', joiner: '|' }) === '[홍<길>동&]|[김]', 'S13 resolveTemplateText escape·joiner 옵션');
}

finish();
