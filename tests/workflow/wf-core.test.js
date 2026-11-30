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

finish();
