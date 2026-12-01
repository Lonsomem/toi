// workflow-tools/src/wf-core.js (사건 흐름 핵심 규칙, docs/workflow.md · ADR-0003) 테스트
// 사용: node tests/workflow/wf-core.test.js      (브라우저·npm 패키지 불필요, Node 16+)
const fs = require('fs'), path = require('path'), vm = require('vm');
const root = path.resolve(__dirname, '..', '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');

let fails = 0;
const ok = (c, msg) => { if (!c) { fails++; console.log('FAIL', msg); } else console.log('ok  ', msg); };
const clone = x => JSON.parse(JSON.stringify(x));
const finish = () => { console.log(fails ? `\n${fails}건 실패` : '\n전부 통과'); process.exit(fails ? 1 : 0); };

const note = read('case-note.html');
const dbcore = note.match(/<script id="db-core">\n?([\s\S]*?)<\/script>/)[1];
const wfcore = read('workflow-tools/src/wf-core.js');
const wfui = read('workflow-tools/src/builder-ui.js');
const ctx = vm.createContext({ btoa, atob, console });
vm.runInContext(dbcore, ctx);
vm.runInContext(wfcore + '\nthis.WFCore = WFCore;', ctx);
const D = ctx.DBCore, W = ctx.WFCore;
const NOW = '2026-12-01 09:00';
const json = p => JSON.parse(read(p).replace(/^﻿/, ''));

// ---- B0: 빌드 산출물이 최신인지 (case-note 의 db-core · wf-core 와 같은지)
{
  const built = fs.existsSync(path.join(root, 'workflow-builder.html')) ? read('workflow-builder.html') : '';
  ok(built.includes(dbcore) && built.includes(wfcore) && built.includes(wfui), 'B0 workflow-builder.html 에 현재 db-core·wf-core·builder-ui 가 들어 있음 (아니면 python3 workflow-tools/build.py)');
  const inNote = (note.match(/<script id="wf-core">\n([\s\S]*?)<\/script>/) || [])[1];
  ok(inNote === wfcore, 'B0 case-note.html 의 <script id="wf-core"> 가 wf-core.js 와 같음 (아니면 python3 workflow-tools/build.py)');
  ok(!/\?\.|\?\?|catch \{/.test(wfcore + wfui), 'B0 wf-core·builder-ui 는 구형 브라우저 호환 문법만');
  ok(!/<(script|link|img|iframe)[^>]+(src|href)=["']?(https?:)?\/\//i.test(built) && !/url\(\s*['"]?(https?:)?\/\//i.test(built) && !/@import/i.test(built), 'B0 외부 자원 참조 없음(내부망 전용)');
}

// 예시 데이터: case-note 예시 노트(사건 5건) + 예시 워크플로
const noteDb = D.applyShareJson(D.normalizeDB({}, { now: NOW }), json('samples/case-note-sample.json'), 'replace', { now: NOW }).db;
const T = noteDb.template;
const caseOf = n => noteDb.cases.find(c => c.caseNumber === n);
const sample = json('samples/workflow-sample.json');

// ---- W1: 조건 정규화·평가·문장 (명세 패턴)
{
  ok(W.normalizeCondition(null) === null && W.normalizeCondition({ all: [] }) === null && W.normalizeCondition({ type: '모름' }) === null
     && W.normalizeCondition({ type: 'charge', value: ' ' }) === null, 'W1 빈·모르는 조건은 null(= 항상 참)');
  const n = W.normalizeCondition({ any: [{ type: 'clue', value: '고소', op: 'xx' }, { not: { type: 'roleCount', role: '피의자', value: '2' } }, { all: [] }] });
  ok(JSON.stringify(n) === JSON.stringify({ any: [{ type: 'clue', op: 'eq', value: '고소' }, { not: { type: 'roleCount', op: 'gte', role: '피의자', value: 2 } }] }), 'W1 정규화(잘못된 op 기본값, 숫자 변환, 빈 묶음 제거)');
  ok(JSON.stringify(W.normalizeCondition(n)) === JSON.stringify(n), 'W1 멱등');

  const c1 = W.caseContext(caseOf('2026-000101'), T), c2 = W.caseContext(caseOf('2026-000102'), T), c3 = W.caseContext(caseOf('2026-000103'), T);
  ok(c1.clue === '고소' && c1.charge === '사기' && c3.clue === '인지', 'W1 사건 값: 접수단서(사건공통 필드)·죄명');
  const ident = { type: 'suspectIdentified', roles: ['피의자', '피고소인'], value: true };
  ok(W.evalCondition(ident, c1) && !W.evalCondition(ident, c2) && W.evalCondition(ident, c3), 'W1 피의자 특정 여부(이름 불상 = 특정 안 됨)');
  ok(W.evalCondition({ type: 'charge', value: '사' }, c1) && !W.evalCondition({ type: 'charge', op: 'eq', value: '사' }, c1), 'W1 죄명 포함/같음');
  ok(W.evalCondition({ type: 'roleCount', role: '고소인', value: 1 }, c1) && !W.evalCondition({ type: 'roleCount', role: '고소인', value: 1 }, c3)
     && W.evalCondition({ type: 'roleCount', role: '고소인', op: 'eq', value: 0 }, c3), 'W1 분류(이름) 인원 수');
  ok(W.evalCondition({ all: [{ type: 'clue', value: '고소' }, { not: { type: 'clue', value: '인지' } }] }, c1)
     && !W.evalCondition({ any: [{ type: 'clue', value: '고발' }, { type: 'clue', value: '인지' }] }, c1), 'W1 그리고/또는/아님');
  const doneText = caseOf('2026-000101').checklist.find(i => i.done).text, todoText = caseOf('2026-000101').checklist.find(i => !i.done).text;
  ok(W.evalCondition({ type: 'checklistDone', text: doneText }, c1) && !W.evalCondition({ type: 'checklistDone', text: todoText }, c1)
     && W.evalCondition({ type: 'checklistDone', text: '없는 항목', value: false }, c1), 'W1 체크리스트 완료 여부(없는 항목 = 미완료)');
  ok(W.describeCondition(n) === '접수단서가 고소 또는 아님(피의자 2명 이상)' && W.describeCondition(null) === '조건 없음', 'W1 조건 문장: ' + W.describeCondition(n));
}

// ---- W2: 묶음 정규화·검증
{
  const b = W.normalizeBundle(sample);
  ok(b.format === 'toi-workflow' && b.version === 1 && b.forms.length === 9 && b.workflows.length === 2, 'W2 예시 워크플로 묶음 정규화');
  ok(JSON.stringify(W.normalizeBundle(clone(b))) === JSON.stringify(b), 'W2 멱등');
  ok(W.validateBundle(sample).length === 0, 'W2 예시 워크플로는 문제 없음');
  const extra = clone(sample); extra.workflows[0].custom = { keep: 1 }; extra.unknownTop = 'x';
  const ne = W.normalizeBundle(extra);
  ok(ne.workflows[0].custom.keep === 1 && ne.unknownTop === 'x', 'W2 모르는 속성 보존');
  const bad = clone(sample);
  bad.workflows[0].stages[0].formIds.push('없는서식');
  bad.workflows[0].stages[1].next.push({ to: '없는단계' });
  bad.workflows[0].stages.push({ id: 'st_orphan', name: '외딴 단계' });
  const probs = W.validateBundle(bad);
  ok(probs.filter(p => p.level === 'error').length === 2 && probs.some(p => p.level === 'warn' && p.stageId === 'st_orphan'), 'W2 없는 서식·없는 단계는 오류, 닿지 않는 단계는 경고: ' + probs.map(p => p.msg).join(' | '));
  const dup = W.normalizeBundle({ workflows: [{ id: 'a', stages: [{ id: 's' }, { id: 's' }], startStageId: 'none' }, { id: 'a' }] });
  ok(dup.workflows[0].id !== dup.workflows[1].id && dup.workflows[0].stages[0].id !== dup.workflows[0].stages[1].id && dup.workflows[0].startStageId === 's', 'W2 중복 id 새로 부여, 없는 시작 단계는 첫 단계');
  const st = W.normalizeBundle({ workflows: [{ stages: [{ dueDays: '-3', checklist: [' a ', '', 'b'], formIds: ['x', 'x'] }] }] }).workflows[0].stages[0];
  ok(st.dueDays === null && JSON.stringify(st.checklist) === '["a","b"]' && st.formIds.length === 1, 'W2 단계 값 정리(음수 기한 없음, 빈 할 일 제거, 서식 중복 제거)');
}

// ---- W3: 추천 (표시만)
{
  const r1 = W.recommendWorkflows(sample, caseOf('2026-000101'), T);
  const r3 = W.recommendWorkflows(sample, caseOf('2026-000103'), T);
  ok(r1[0].name === '고소·고발 사건 기본' && r1[0].matched && !r1[1].matched, 'W3 고소 사건 → 고소·고발 워크플로 추천');
  ok(r3[0].name === '인지 사건 기본' && r3[0].matched, 'W3 인지 사건 → 인지 워크플로 추천');
  const withGeneral = clone(sample); withGeneral.workflows.push({ id: 'wf_any', name: '조건 없음', stages: [{ id: 'x', name: 'x' }] });
  const r = W.recommendWorkflows(withGeneral, caseOf('2026-000103'), T);
  ok(r.map(x => x.id).join() === 'wf_cognize,wf_any,wf_complaint' && r[1].general, 'W3 순서: 조건 맞음 → 조건 없음 → 나머지');

  const wf = sample.workflows[0];
  const o1 = W.nextOptions(wf, 'st_comp', caseOf('2026-000101'), T), o2 = W.nextOptions(wf, 'st_comp', caseOf('2026-000102'), T);
  ok(o1.find(o => o.to === 'st_susq').recommended && !o1.find(o => o.to === 'st_find').recommended, 'W3 피의자 특정된 사건 → "피의자 조사" 추천');
  ok(o2.find(o => o.to === 'st_find').recommended && !o2.find(o => o.to === 'st_susq').recommended, 'W3 피의자 불상 사건 → "피의자 특정 수사" 추천');
  const o3 = W.nextOptions(wf, 'st_susq', caseOf('2026-000101'), T);
  ok(o3.length === 3 && o3.every(o => !o.recommended && o.condText === '조건 없음'), 'W3 조건 없는 화살표는 추천 표시 안 함(사람이 고름)');
  ok(W.nextOptions(wf, '없는단계', caseOf('2026-000101'), T).length === 0, 'W3 없는 단계는 빈 목록');
  const before = JSON.stringify(caseOf('2026-000101'));
  W.recommendWorkflows(sample, caseOf('2026-000101'), T); W.nextOptions(wf, 'st_comp', caseOf('2026-000101'), T);
  ok(JSON.stringify(caseOf('2026-000101')) === before, 'W3 추천은 사건을 바꾸지 않음');
}

// ---- W4: 서식 미리보기 = case-note 와 같은 변수 치환
{
  const form = sample.forms.find(f => f.title === '사건 접수 보고');
  const txt = W.previewForm(form, caseOf('2026-000101'), T);
  ok(txt.includes('2026-000101') && txt.includes('접수단서: 고소') && txt.includes('고소인: 마바사'), 'W4 미리보기 변수 치환');
  ok(txt === D.resolveTemplateText(form.content, caseOf('2026-000101'), T), 'W4 DBCore.resolveTemplateText 와 같은 결과');
}

// ---- W5: 공통 서식 불러오기(어댑터) · 다시 불러오기 비교
{
  const fromShare = W.formsFromCaseNote(json('samples/case-note-sample.json'));
  ok(fromShare.length === 9 && fromShare[0].sourceId === 'gf_wf_1' && fromShare[0].category === '접수', 'W5 전체 백업 파일에서 공통 서식');
  const onlyForms = D.toShareJson(noteDb, { scope: 'globalForms', exportedAt: NOW });
  ok(W.formsFromCaseNote(onlyForms).length === 9 && W.formsFromCaseNote(noteDb.template.globalForms).length === 9, 'W5 공통 서식만 백업 파일·배열도 됨');
  let threw = false; try { W.formsFromCaseNote({ cases: [] }); } catch (e) { threw = true; }
  ok(threw, 'W5 공통 서식이 없는 파일은 오류');

  const incoming = clone(fromShare);
  incoming[1].content += '\n(수정됨)';
  incoming[2].sourceId = ''; // 원본 id 가 없어도 제목+내용이 같으면 같은 서식
  incoming.push({ sourceId: 'gf_new', category: '기타', title: '새 서식', content: '새 내용' });
  const diff = W.diffForms(sample, incoming);
  ok(diff.added.length === 1 && diff.changed.length === 1 && diff.same === 8, 'W5 비교: 새 1 · 바뀜 1 · 같음 8');
  const kept = W.applyFormDiff(sample, diff, []), taken = W.applyFormDiff(sample, diff, [diff.changed[0].id]);
  const tgt = id => f => f.id === diff.changed[0].id;
  ok(kept.forms.length === 10 && !kept.forms.find(tgt()).content.includes('(수정됨)'), 'W5 바뀐 서식은 고른 것만 반영(안 고르면 유지), 새 서식은 추가');
  ok(taken.forms.find(tgt()).content.includes('(수정됨)') && taken.forms.find(tgt()).id === diff.changed[0].id, 'W5 반영해도 서식 id 유지(단계 참조 안 깨짐)');
  ok(W.validateBundle(taken).length === 0 && JSON.stringify(sample) === JSON.stringify(json('samples/workflow-sample.json')), 'W5 입력 묶음은 바꾸지 않음');
}

// ---- W6: 내보내기 수정 번호
{
  const prev = W.normalizeBundle(sample);
  const edited = clone(prev); edited.workflows[0].stages[0].checklist.push('새 할 일');
  const out = W.prepareExport(edited, prev, { exportedAt: NOW });
  ok(out.workflows[0].rev === prev.workflows[0].rev + 1 && out.workflows[1].rev === prev.workflows[1].rev && out.exportedAt === NOW, 'W6 바뀐 워크플로만 rev +1');
  const again = W.prepareExport(out, out, { exportedAt: NOW });
  ok(again.workflows[0].rev === out.workflows[0].rev, 'W6 바뀐 게 없으면 rev 그대로');
  const fresh = W.prepareExport(W.normalizeBundle({ workflows: [{ name: '새것' }] }), prev);
  ok(fresh.workflows[0].rev === 1, 'W6 새 워크플로는 rev 1');
}

// ---- W7: 흐름도 배치(편집 도구·case-note 공용)
{
  const w = W.normalizeBundle(sample).workflows[0];
  const L = W.layoutGraph(w);
  const ys = id => L.nodes[id].y;
  ok(Object.keys(L.nodes).length === w.stages.length && ys('st_recv') < ys('st_comp') && ys('st_comp') < ys('st_susq') && ys('st_susq') === ys('st_find'), 'W7 시작 단계에서 거리별로 줄(분기는 같은 줄)');
  ok(L.edges.length === w.stages.reduce((n, s) => n + s.next.length, 0) && L.edges.every(e => /^M[\d.]+,[\d.]+ [CL]/.test(e.d)), 'W7 화살표마다 경로');
  const back = L.edges.find(e => e.from === 'st_find' && e.to === 'st_susq');
  ok(back && back.d.indexOf(' L') !== -1 && L.width > 0 && L.height > 0, 'W7 같은 줄 화살표는 곧게');
  const lone = W.layoutGraph({ startStageId: 'a', stages: [{ id: 'a', next: [] }, { id: 'b', next: [{ to: 'a' }] }] });
  ok(lone.nodes.b.y > lone.nodes.a.y && /C/.test(lone.edges[0].d), 'W7 닿지 않는 단계는 아래 줄, 되돌아가는 화살표는 돌아감');
}

// ---- W8: case-note 불러오기 — 파일 판별·교체 영향
{
  ok(W.isBundle(sample) && W.isBundle({ workflows: [] }) && !W.isBundle(json('samples/case-note-sample.json')) && !W.isBundle({ format: 'x', workflows: [] }) && !W.isBundle(null), 'W8 워크플로 파일 판별(노트 JSON 과 구별)');
  const first = W.bundleImpact(null, sample, []);
  ok(first.added.length === 2 && first.workflows === 2 && first.forms === 9, 'W8 처음 불러오기: 새로 2개');
  const nb = clone(sample);
  nb.workflows[0].stages = nb.workflows[0].stages.filter(s => s.id !== 'st_find');
  nb.workflows[0].stages.forEach(s => { s.next = s.next.filter(n => n.to !== 'st_find'); });
  nb.workflows[0].rev = 2;
  nb.workflows.pop();
  const cases = [{ workflow: { id: 'wf_complaint', stageId: 'st_find' } }, { workflow: { id: 'wf_cognize', stageId: '' } }, { workflow: { id: 'wf_complaint', stageId: 'st_recv' } }, {}];
  const im = W.bundleImpact(sample, nb, cases);
  ok(im.changed.length === 1 && /rev 1→2/.test(im.changed[0]) && im.removed.length === 1 && im.same === 0, 'W8 바뀜(rev 표시)·없어짐');
  ok(im.casesLostWorkflow === 1 && im.casesLostStage === 1, 'W8 워크플로를 잃는 사건 1, 현재 위치 단계를 잃는 사건 1');
  ok(W.bundleImpact(sample, sample, cases).same === 2, 'W8 그대로');
}

// ---- W9: 🧭 팝업 — 사건 상태·넣을 항목·넣기
{
  const c = clone(caseOf('2026-000101'));
  ok(W.caseWorkflowState(sample, c).workflow === null, 'W9 워크플로 안 고른 사건');
  c.workflow = { id: 'wf_complaint', stageId: 'st_gone' };
  const st = W.caseWorkflowState(sample, c);
  ok(st.workflow.id === 'wf_complaint' && st.stage === null && st.missingStage, 'W9 없는 현재 위치 단계 알림');
  ok(W.caseWorkflowState(sample, { workflow: { id: 'nope' } }).missingWorkflow, 'W9 없는 워크플로 알림');

  const items = W.stageItems(sample, 'wf_complaint', 'st_recv', c, '2026-12-30');
  ok(items.map(i => i.kind).join() === 'form,checklist,checklist,due,status' && items.every(i => !i.inserted || i.kind === 'status'), 'W9 단계 항목: 서식·할 일·기한·상태 제안');
  const due = items.find(i => i.kind === 'due');
  ok(due.date === '2027-01-02' && due.title === '접수 기한', 'W9 기한 = 오늘 + N일(해 넘김), 제목 = 단계명 기한');
  ok(items.find(i => i.kind === 'status').current === (c.status === '수사중'), 'W9 상태 제안: 지금 상태와 같은지');

  const form = W.makeCaseItem(items[0], 'wf_complaint', 'st_recv', c, T);
  ok(form.target === 'forms' && form.item.content === W.previewForm(items[0].form, c, T) && form.item.wf.key === items[0].key, 'W9 서식 넣기 = 지금 사건 값으로 치환 + 출처');
  const chk = W.makeCaseItem(items[1], 'wf_complaint', 'st_recv', c, T), sch = W.makeCaseItem(due, 'wf_complaint', 'st_recv', c, T);
  ok(chk.target === 'checklist' && chk.item.done === false && sch.target === 'schedules' && sch.item.date === '2027-01-02', 'W9 할 일 → 체크보드, 기한 → 일정');
  ok(W.makeCaseItem(items[4], 'wf_complaint', 'st_recv', c, T) === null, 'W9 상태 제안은 넣기 대상 아님');

  c.forms.push(form.item); c.checklist.push(chk.item); c.schedules.push(sch.item);
  const after = W.stageItems(sample, 'wf_complaint', 'st_recv', c, '2026-12-30');
  ok(after[0].inserted && after[1].inserted && !after[2].inserted && after[3].inserted, 'W9 넣은 항목은 넣음 표시');
  ok(!W.stageItems(sample, 'wf_complaint', 'st_comp', c, '2026-12-30').some(i => i.inserted && i.kind !== 'status'), 'W9 다른 단계에는 영향 없음');
  c.checklist = c.checklist.filter(x => x.id !== chk.item.id);
  ok(!W.stageItems(sample, 'wf_complaint', 'st_recv', c, '2026-12-30')[1].inserted, 'W9 넣은 항목을 지우면 넣음 표시도 사라짐');
  ok(W.sourceStageName(sample, form.item.wf) === '접수' && W.sourceStageName(null, form.item.wf) === '' && W.sourceStageName(sample, { wfId: 'x' }) === '', 'W9 꼬리표 단계 이름');
  ok(W.stageItems(sample, 'wf_complaint', 'nope', c, '2026-12-30').length === 0, 'W9 없는 단계는 빈 목록');
}

// ---- W11: 조건 확장(ADR-0004) — 상태·글자 칸·필드·숫자·여러 값·비었음·날짜·넣은 단계·조건 부품
{
  const c = clone(caseOf('2026-000101'));
  c.crimeFact = '보이스피싱 조직의 전달책으로'; c.createdAt = '2026-11-01';
  const cp = c.people.find(p => p.role === 'case');
  const cf = D.effectivePersonFields(cp, T);
  const setCase = (name, v) => { const f = T.personRoleFields.case.find(x => x.name === name); if (f) cp.fieldValues[f.id] = v; else { cp.extraFields.push({ id: 'pfx_' + name, name, value: v }); } };
  setCase('피해금액합계', '285만원'); setCase('일시', '2026.10.18');
  c.checklist.push({ id: 'x1', text: 'a', done: false, wf: { wfId: 'w', stageId: 'st_warrant', key: 'chk:a' } });
  const lib = [{ id: 'k1', name: '피의자 특정됨', cond: { type: 'suspectIdentified', roles: ['피의자', '피고소인'], value: true } },
               { id: 'k2', name: '순환', cond: { type: 'ref', id: 'k3' } }, { id: 'k3', name: '순환2', cond: { type: 'ref', id: 'k2' } }];
  const ctx = W.caseContext(c, T, { today: '2026-12-01', lib });
  const E = x => W.evalCondition(x, ctx);
  ok(E({ type: 'status', value: '수사중' }) && !E({ type: 'status', op: 'ne', value: '수사중' }) && E({ type: 'status', op: 'in', value: '영장신청, 수사중' }), 'W11 상태: 같음·다름·여러 값 중 하나');
  ok(E({ type: 'text', field: 'crimeFact', value: '보이스피싱' }) && !E({ type: 'text', field: 'reference', op: 'startsWith', value: '보이스' }) && E({ type: 'text', field: 'remarks', op: 'empty' }) === !c.remarks, 'W11 사건 글자 칸: 포함·시작·비었음');
  ok(E({ type: 'field', role: '사건', field: '피해금액합계', op: 'gte', value: '100만' }) && !E({ type: 'field', role: '사건', field: '피해금액합계', op: 'gte', value: '1,000만' })
     && E({ type: 'field', role: '사건', field: '피해금액합계', op: 'numEq', value: '2,850,000' }), 'W11 필드 숫자 비교(만원·쉼표)');
  ok(W.parseNumber('1억 2천만원') === 120000000 && W.parseNumber('') === null && W.parseNumber('없음') === null, 'W11 숫자 읽기: 억·천만');
  const accName = (c.people.find(p => p.role === 'accused') || {});
  ok(E({ type: 'field', role: '피고소인', field: '이름', op: 'notEmpty' }) === !!W.caseContext(c, T).people.find(p => p.roleLabel === '피고소인' && p.name)
     && E({ type: 'field', role: '없는분류', field: '이름', op: 'empty' }), 'W11 관계인 필드: 그 분류 한 명이라도 / 사람이 없으면 빈 값');
  ok(E({ type: 'daysSince', field: 'createdAt', value: 30 }) && !E({ type: 'daysSince', field: 'createdAt', value: 31 }) && E({ type: 'daysSince', field: '사건.일시', op: 'gte', value: 44 })
     && E({ type: 'daysSince', field: 'updatedAt', op: 'lte', value: 0 }), 'W11 날짜 경과(생성일·사건공통 필드 날짜)');
  ok(E({ type: 'stageInserted', stageId: 'st_warrant' }) && E({ type: 'stageInserted', stageId: 'st_send', value: false }), 'W11 단계 항목 넣음(출처 표시)');
  ok(E({ type: 'ref', id: 'k1' }) === E(lib[0].cond) && !E({ type: 'ref', id: '없음' }) && E({ type: 'ref', id: 'k2' }) === false, 'W11 조건 부품 부르기, 없는 부품·순환은 거짓');
  ok(E({ all: [{ any: [{ type: 'clue', value: '고소' }, { type: 'clue', value: '고발' }] }, { not: { all: [{ type: 'roleCount', role: '피고소인', value: 2 }] } }] }), 'W11 묶음 안 묶음 + 아님');
  ok(W.normalizeCondition({ type: 'status', op: 'empty' }) !== null && W.normalizeCondition({ type: 'status', op: 'eq', value: '' }) === null && W.normalizeCondition({ type: 'field', role: '사건', value: 'x' }) === null, 'W11 정규화: 비었음은 값 없어도 됨, 필드 이름 필수');
  const d = W.describeCondition({ all: [{ type: 'ref', id: 'k1' }, { type: 'field', role: '사건', field: '피해금액합계', op: 'gte', value: '100만' }, { type: 'daysSince', field: 'createdAt', value: 30 }, { type: 'stageInserted', stageId: 's1' }] }, lib, id => id === 's1' ? '영장 신청' : '');
  ok(d === '「피의자 특정됨」 그리고 사건.피해금액합계 100만 이상 그리고 사건 생성일로부터 30일 이상 지남 그리고 단계 "영장 신청" 항목을 넣었음', 'W11 문장: ' + d);
  const b = W.normalizeBundle({ conditions: lib.concat([{ id: 'k4', name: '없는 것 부름', cond: { type: 'ref', id: 'zz' } }]), workflows: [{ id: 'w', appliesWhen: { type: 'ref', id: 'nope' }, stages: [{ id: 's' }] }] });
  const probs = W.validateBundle(b).map(p => p.msg).join(' | ');
  ok(/없는 조건 부품을 부릅니다\(nope\)/.test(probs) && /순환|돌고 돌아/.test(probs) && /\(zz\)/.test(probs), 'W11 점검: 없는 조건 부품·순환: ' + probs);
  const rec = W.recommendWorkflows({ conditions: lib, workflows: [{ id: 'a', name: 'A', appliesWhen: { type: 'ref', id: 'k1' }, stages: [] }] }, c, T);
  ok(rec[0].matched === E(lib[0].cond), 'W11 추천도 조건 부품 사용');
}

// ---- W12: 단계 부품(복사) — 만들기·넣기·다시 맞추기·다른 파일에서 가져오기
{
  const B = W.normalizeBundle(sample);
  const w = B.workflows[0];
  w.stages.find(s => s.id === 'st_find').next[0].when = { all: [{ type: 'stageInserted', stageId: 'st_find' }, { type: 'ref', id: 'k1' }] };
  B.conditions = [{ id: 'k1', name: '특정', cond: { type: 'suspectIdentified', roles: ['피의자'], value: true } }];
  const part = W.makePart(w, ['st_find', 'st_susq', 'st_stop'], { name: '피의자 특정 수사', now: '2026-12-01 10:00' });
  ok(part.startStageId === 'st_find' && part.stages.length === 3 && part.stages.find(s => s.id === 'st_susq').next.length === 0, 'W12 부품 만들기: 시작 = 안에서 들어오는 화살표 없는 단계, 바깥 화살표는 뺌');
  ok(W.partEnds(part).map(s => s.id).join() === 'st_susq,st_stop', 'W12 끝 단계');
  B.parts = [part];
  B.workflows.push({ id: 'w2', name: '새 흐름', stages: [{ id: 'a', name: 'A', next: [] }, { id: 'z', name: 'Z', next: [] }], startStageId: 'a' });
  const r = W.insertPart(B, 'w2', part.id, { fromStageId: 'a', endLinks: { st_susq: 'z' } });
  const w2 = r.bundle.workflows.find(x => x.id === 'w2');
  const ins = w2.stages.filter(s => s.fromPart);
  const nStart = r.startStageId, nFind = ins.find(s => s.fromPart.originStageId === 'st_find');
  ok(ins.length === 3 && w2.stages.find(s => s.id === 'a').next[0].to === nStart && nFind.id === nStart && !ins.some(s => ['st_find', 'st_susq', 'st_stop'].includes(s.id)), 'W12 넣기: 새 id 로 복사, 고른 단계 → 부품 시작 화살표');
  ok(ins.find(s => s.fromPart.originStageId === 'st_susq').next.some(n => n.to === 'z') && nFind.next.some(n => n.when && n.when.all[0].stageId === nFind.id && n.when.all[1].id === 'k1'), 'W12 끝 단계 → 이어질 단계, 조건 안 단계 참조도 새 id 로');
  ok(W.validateBundle(r.bundle).filter(p => p.level === 'error').length === 0 && JSON.stringify(B.workflows.find(x => x.id === 'w2').stages.length) === '2', 'W12 점검 오류 없음, 입력 묶음은 안 바뀜');
  let pi = W.partInstances(r.bundle, 'w2');
  ok(pi.length === 1 && pi[0].stageIds.length === 3 && !pi[0].outdated, 'W12 부품 묶음 표시(원본과 같음)');
  // 원본 부품 고침: 피의자 조사 이름 변경 + 수사중지 단계 빠짐
  const part2 = W.makePart(w, ['st_find', 'st_susq'], { name: '피의자 특정 수사', id: part.id, rev: 2, now: '2026-12-02 10:00' });
  part2.stages[1].name = '피의자 조사(개정)';
  const b2 = W.normalizeBundle(r.bundle); b2.parts = [part2];
  const stopId = ins.find(s => s.fromPart.originStageId === 'st_stop').id;
  b2.workflows.find(x => x.id === 'w2').stages.find(s => s.id === 'a').next.push({ to: stopId, label: '', when: null });
  pi = W.partInstances(b2, 'w2');
  ok(pi[0].outdated, 'W12 원본이 바뀌면 outdated');
  const b3 = W.resyncPartInstance(b2, 'w2', pi[0].instanceId);
  const w3 = b3.workflows.find(x => x.id === 'w2');
  const susq3 = w3.stages.find(s => s.fromPart && s.fromPart.originStageId === 'st_susq');
  ok(susq3.name === '피의자 조사(개정)' && susq3.next.some(n => n.to === 'z'), 'W12 다시 맞추기: 내용은 원본대로, 바깥 화살표 유지');
  ok(!w3.stages.some(s => s.id === stopId) && !w3.stages.find(s => s.id === 'a').next.some(n => n.to === stopId) && !W.partInstances(b3, 'w2')[0].outdated, 'W12 원본에서 빠진 단계·그리로 오는 화살표 삭제, 이제 원본과 같음');
  // 다른 파일에서 가져오기: 서식·조건 부품 함께, 같은 것은 다시 안 넣음
  const empty = W.normalizeBundle({ forms: [B.forms[0]] });
  const im = W.importParts(empty, B, [part.id]);
  const used = [...new Set(part.stages.flatMap(s => s.formIds))];
  ok(im.parts === 1 && im.conditions === 1 && im.bundle.forms.length === 1 + used.filter(id => id !== B.forms[0].id).length, 'W12 가져오기: 부품 + 쓰는 서식·조건 부품: ' + JSON.stringify({ p: im.parts, f: im.forms, c: im.conditions }));
  ok(W.importParts(im.bundle, B, [part.id]).parts === 0, 'W12 같은 부품은 다시 안 가져옴');
  const clash = W.normalizeBundle(im.bundle); clash.conditions[0].cond = { type: 'clue', value: '인지' };
  const im2 = W.importParts(W.normalizeBundle({ conditions: clash.conditions }), B, [part.id]);
  ok(im2.bundle.conditions.length === 2 && im2.bundle.parts[0].stages.find(s => s.id === 'st_find').next[0].when.all[1].id !== 'k1', 'W12 같은 id 인데 내용 다른 조건 부품은 새 id 로');
  ok(W.conditionUsers(B, 'k1').length === 2 && W.conditionUsers(W.normalizeBundle(r.bundle), 'k1').length === 3, 'W12 조건 부품 쓰는 곳(워크플로·부품)');
}

// ---- W13: 전체 기능 예시 묶음(samples/workflow-sample-full.json) — 예시 노트 사건 5건에서 의도한 추천이 나오는지
{
  const F = json('samples/workflow-sample-full.json');
  ok(W.isBundle(F) && W.validateBundle(F).length === 0, 'W13 예시 묶음 점검 문제 없음');
  ok(JSON.stringify(W.normalizeBundle(F)) === JSON.stringify(W.normalizeBundle(W.normalizeBundle(F))), 'W13 정규화 멱등');
  const wfOf = id => F.workflows.find(w => w.id === id);
  const matched = n => W.recommendWorkflows(F, caseOf(n), T).filter(x => x.matched).map(x => x.id).join(',');
  ok(matched('2026-000101') === 'wf_fraud' && matched('2026-000102') === 'wf_fraud,wf_unknown' && matched('2026-000103') === 'wf_cognize'
     && matched('2026-000104') === '' && matched('2026-000105') === 'wf_assault', 'W13 워크플로 추천(조건 부품·죄명·접수단서)');
  const rec = (wfId, stageId, c) => W.nextOptions(wfOf(wfId), stageId, c, T, F.conditions).filter(o => o.recommended).map(o => o.to).join(',');
  ok(rec('wf_fraud', 'a_comp', caseOf('2026-000101')) === 'a_susq' && rec('wf_fraud', 'a_comp', caseOf('2026-000102')) === 'a_p_tel', 'W13 피의자 특정 여부 분기(조건 부품 + 아님)');
  ok(rec('wf_fraud', 'a_susq', caseOf('2026-000101')) === 'a_warrant', 'W13 피해금액합계 6,000만원 ≥ 5000만 → 영장 검토');
  const c101 = clone(caseOf('2026-000101'));
  c101.checklist.push({ id: 'x1', text: '피의자 신문', done: true, date: '', wf: { workflowId: 'wf_fraud', stageId: 'a_susq' } });
  ok(rec('wf_fraud', 'a_susq', c101) === 'a_warrant,a_decide', 'W13 단계 항목 넣음 + 체크 완료 → 결정으로(stageInserted)');
  const c102 = clone(caseOf('2026-000102'));
  ok(rec('wf_unknown', 'b_p_judge', c102) === '', 'W13 불상 + 생성 직후 → 수사중지 추천 없음');
  c102.createdAt = '2026-08-01';
  ok(W.nextOptions(wfOf('wf_unknown'), 'b_p_judge', c102, T, F.conditions).length === 2
     && W.evalCondition(wfOf('wf_unknown').stages.find(s => s.id === 'b_p_judge').next[1].when, W.caseContext(c102, T, { lib: F.conditions, today: '2026-12-01' })), 'W13 불상 + 90일 경과 → 수사중지(daysSince)');
  ok(rec('wf_assault', 'c_comp', caseOf('2026-000105')) === 'c_nopunish', 'W13 폭행 + 참고사항 처벌불원 → 공소권없음');
  const c105 = clone(caseOf('2026-000105'));
  c105.reference = ''; c105.charge = '상해';
  ok(rec('wf_assault', 'c_comp', c105) === 'c_susq', 'W13 처벌불원 아님 → 피의자 조사');
  c105.checklist.find(i => i.text === '처벌불원서 접수').done = true;
  ok(rec('wf_assault', 'c_comp', c105) === '', 'W13 상해는 처벌불원이어도 공소권없음 추천 안 함(체크리스트로 처벌불원)');
  ok(W.partInstances(F, 'wf_fraud').length === 1 && W.partInstances(F, 'wf_unknown').length === 1 && !W.partInstances(F, 'wf_fraud')[0].outdated, 'W13 단계 부품이 두 워크플로에 들어가 있음');
  const im = W.importParts(W.emptyBundle(), F, ['part_find']);
  ok(im.parts === 1 && im.forms === 3, 'W13 부품 가져오기(서식 3건 함께)');
  ok(F.forms.slice(9).every(f => !/\{\{[^}]*\}\}/.test(W.previewForm(f, caseOf('2026-000105'), T))), 'W13 새 서식 변수는 모두 치환됨');
}

finish();
