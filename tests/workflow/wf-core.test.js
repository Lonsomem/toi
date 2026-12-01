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

// 예시 데이터: case-note 예시 노트(사건 4건) + 예시 워크플로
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

// ---- W10: 한글(HWP) 표 서식 — 가져오기·비교·사건에 넣기(원본 가리킴)·미리보기
{
  const H = '<table><tr><td>{{사건번호}}</td></tr></table><!--<D>{{사건번호}}</D>-->';
  const from = W.formsFromCaseNote({ template: { globalForms: [{ id: 'g1', title: '표', content: '{{사건번호}}', kind: 'hwp', html: H }, { id: 'g2', title: '글', content: 'x' }] } });
  ok(from[0].kind === 'hwp' && from[0].html === H && !('kind' in from[1]), 'W10 공통 서식 가져오기: 한글 표 원문 포함');
  const b = W.applyFormDiff(W.emptyBundle(), W.diffForms(W.emptyBundle(), from), []);
  const f = b.forms.find(x => x.sourceId === 'g1');
  ok(W.isHwp(f) && W.normalizeBundle(b).forms.find(x => x.sourceId === 'g1').html === H, 'W10 묶음에 보관(정규화해도 유지)');
  const changed = clone(from); changed[0].html = H.replace('<td>', '<td class="x">');
  const d = W.diffForms(b, changed);
  ok(d.changed.length === 1 && d.same === 1, 'W10 글자는 같고 표 원문만 바뀌어도 "바뀜"');
  ok(W.applyFormDiff(b, d, [d.changed[0].id]).forms.find(x => x.id === f.id).html.includes('class="x"'), 'W10 고르면 표 원문도 교체');
  const wfb = { forms: b.forms, workflows: [{ id: 'w', stages: [{ id: 's', formIds: [f.id] }] }] };
  const c = clone(caseOf('2026-000101'));
  const item = W.stageItems(wfb, 'w', 's', c, '2026-12-01')[0];
  const made = W.makeCaseItem(item, 'w', 's', c, T);
  ok(made.item.kind === 'hwp' && !made.item.html && made.item.ref.wfFormId === f.id && made.item.ref.globalId === 'g1' && made.item.content === '{{사건번호}}', 'W10 사건엔 원본을 가리키기만(크기), 글자는 원문');
  const pv = W.previewHwpHtml(f, c, T);
  ok(pv.includes('<td>2026-000101</td>') && pv.includes('<D>2026-000101</D>') && W.previewHwpHtml(f, null, T) === H && W.previewHwpHtml({ content: 'x' }, c, T) === '', 'W10 미리보기: 사건 값 채움(없으면 원문)');
}

finish();
