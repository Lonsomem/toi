// workflow-builder.html 화면 테스트 (실제 파일 입력·다운로드). docs/workflow.md 10절
// Playwright 필요: PLAYWRIGHT_DIR=~/.cache/toi-test LANG=C.UTF-8 node tests/workflow/builder-ui.test.js
const fs = require('fs'), os = require('os'), path = require('path');
const pwDir = process.env.PLAYWRIGHT_DIR;
const { chromium } = require(pwDir ? path.join(pwDir, 'node_modules', 'playwright') : 'playwright');
const root = path.resolve(__dirname, '..', '..');
const file = p => path.join(root, p);

let fails = 0;
const ok = (c, msg) => { if (!c) { fails++; console.log('FAIL', msg); } else console.log('ok  ', msg); };

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wfui-'));
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ acceptDownloads: true });
  const page = await ctx.newPage();
  const errors = [], external = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('request', r => { if (!r.url().startsWith('file:') && !r.url().startsWith('blob:') && !r.url().startsWith('data:')) external.push(r.url()); });
  let nextPrompt = '';   // prompt 창에 넣을 글자(부품 이름 등)
  page.on('dialog', d => d.type() === 'prompt' ? d.accept(nextPrompt) : d.accept());
  await page.goto('file://' + file('workflow-builder.html'));
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  const st = () => page.evaluate(() => JSON.parse(JSON.stringify(UI.state.bundle)));

  // U1 공통 서식 불러오기 (새 서식 9건 → 비교 창 → 반영)
  await page.setInputFiles('header label:has-text("공통 서식") input', file('samples/case-note-sample.json'));
  await page.waitForSelector('#diffModal.open');
  await page.click('#diffModal button:has-text("반영")');
  ok((await st()).forms.length === 9 && (await page.textContent('#formLib')).includes('사건 접수 보고'), 'U1 공통 서식 9건 불러옴(분류별 목록)');

  // U2 워크플로 열기(예시) → 목록·흐름도
  await page.setInputFiles('header label:has-text("워크플로 열기") input', file('samples/workflow-sample.json'));
  await page.waitForTimeout(100);
  let b = await st();
  ok(b.workflows.length === 2 && (await page.$$('#flow .node')).length === 8, 'U2 예시 워크플로 열림, 흐름도 8단계');
  ok((await page.textContent('#problems')).includes('문제 없음'), 'U2 점검: 문제 없음');

  // U3 시험 실행: 피의자 불상 사건 → 고소인 조사 단계에서 '피의자 특정 수사' 추천(흐름도 주황)
  await page.setInputFiles('#testBody >> xpath=.. >> input[type=file]', file('samples/case-note-sample.json'));
  await page.waitForTimeout(100);
  ok((await page.textContent('#testBody')).includes('⭐ 고소·고발 사건 기본'), 'U3 고소 사건 → 고소·고발 워크플로 추천');
  const case102 = await page.evaluate(() => UI.state.test.db.cases.find(c => c.caseNumber === '2026-000102').id);
  await page.selectOption('#testBody select', case102);
  await page.click('#flow .node:has-text("고소인 조사")');
  ok((await page.textContent('#testBody')).includes('⭐ 피의자 불상 → 피의자 특정 수사'), 'U3 불상 사건 → "피의자 특정 수사" 추천');
  ok((await page.$$('#flow .node.rec')).length === 1 && (await page.$$('#flow path.edge.hot')).length === 1, 'U3 흐름도에 추천 단계·화살표 강조');
  await page.click('#stageEditor .chip a >> nth=0');
  const prev = await page.textContent('#preview');
  ok(prev.includes('아자차') && prev.includes('시험 사건 2026-000102'), 'U3 서식 미리보기에 시험 사건 값 채움');

  // U4 새 워크플로 편집: 이름·조건·단계·서식·할 일·화살표
  await page.click('button:has-text("+ 워크플로")');
  await page.fill('#wfEditor input >> nth=0', '테스트 흐름'); await page.press('#wfEditor input >> nth=0', 'Tab');
  await page.selectOption('#wfEditor .cond select >> nth=0', 'all');
  await page.fill('#wfEditor .cond-row input:not([type=checkbox]) >> nth=0', '인지'); await page.press('#wfEditor .cond-row input:not([type=checkbox]) >> nth=0', 'Tab');
  const formId = (await st()).forms[0].id;
  await page.selectOption('#stageEditor select >> nth=0', formId);
  await page.fill('#stageEditor textarea', '할 일 A\n\n할 일 B'); await page.press('#stageEditor textarea', 'Tab');
  await page.click('#wfEditor button:has-text("+ 단계")');
  b = await st();
  const w = b.workflows.find(x => x.name === '테스트 흐름');
  ok(w && JSON.stringify(w.appliesWhen) === JSON.stringify({ all: [{ type: 'clue', op: 'eq', value: '인지' }] }), 'U4 추천 조건 편집: ' + JSON.stringify(w && w.appliesWhen));
  ok(w.stages.length === 2 && w.stages[0].formIds[0] === formId && w.stages[0].checklist.join() === '할 일 A,할 일 B' && w.stages[0].next[0].to === w.stages[1].id, 'U4 단계: 서식·할 일·새 단계로 화살표 자동 연결');
  ok((await page.textContent('#testBody')).includes('⭐ 테스트 흐름') === false && (await page.textContent('#dirtyMark')).includes('변경'), 'U4 고소 사건엔 인지 조건 워크플로 추천 안 함, 변경 표시');

  // U5 저장소 자동 보관 → 새로고침 후 복원
  await page.reload();
  ok((await st()).workflows.some(x => x.name === '테스트 흐름'), 'U5 새로고침해도 작업 유지(브라우저 저장소)');

  // U6 내보내기 → 파일 검증(rev: 예시 워크플로는 안 바뀜, 새 워크플로는 1)
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('button:has-text("내보내기")')]);
  const out = path.join(tmp, 'wf.json'); await dl.saveAs(out);
  const raw = fs.readFileSync(out, 'utf8');
  const exported = JSON.parse(raw.replace(/^﻿/, ''));
  ok(raw.charCodeAt(0) === 0xFEFF && /^워크플로_\d{8}\.json$/.test(dl.suggestedFilename()), 'U6 파일 이름·BOM');
  ok(exported.format === 'toi-workflow' && exported.workflows.length === 3 && exported.workflows.find(x => x.id === 'wf_complaint').rev === 1
     && exported.workflows.find(x => x.name === '테스트 흐름').rev === 1, 'U6 내보낸 묶음(rev 유지)');
  ok(!(await page.textContent('#dirtyMark')), 'U6 내보낸 뒤 변경 표시 없어짐');

  // U7 예시 워크플로 수정 후 내보내기 → rev +1
  await page.click('#wfList button:has-text("고소·고발")');
  await page.fill('#wfEditor input >> nth=1', '메모 수정'); await page.press('#wfEditor input >> nth=1', 'Tab');
  const [dl2] = await Promise.all([page.waitForEvent('download'), page.click('button:has-text("내보내기")')]);
  const out2 = path.join(tmp, 'wf2.json'); await dl2.saveAs(out2);
  const ex2 = JSON.parse(fs.readFileSync(out2, 'utf8').replace(/^﻿/, ''));
  ok(ex2.workflows.find(x => x.id === 'wf_complaint').rev === 2 && ex2.workflows.find(x => x.name === '테스트 흐름').rev === 1, 'U7 바뀐 워크플로만 rev +1');

  // U8 공통 서식 다시 불러오기: 바뀐 1건 → 체크 해제하면 유지
  const note = JSON.parse(fs.readFileSync(file('samples/case-note-sample.json'), 'utf8').replace(/^﻿/, ''));
  note.template.globalForms[0].content += '\n(수정됨)';
  const notePath = path.join(tmp, 'note.json'); fs.writeFileSync(notePath, JSON.stringify(note));
  await page.setInputFiles('header label:has-text("공통 서식") input', notePath);
  await page.waitForSelector('#diffModal.open');
  ok((await page.$$('.diffAccept')).length === 1, 'U8 바뀐 서식 1건 표시');
  await page.uncheck('.diffAccept');
  await page.click('#diffModal button:has-text("반영")');
  ok(!(await st()).forms.some(f => f.content.includes('(수정됨)')), 'U8 체크 해제한 서식은 기존 내용 유지');

  // U9 단계 삭제 시 들어오는 화살표도 삭제 · 쓰는 서식은 목록에서 삭제 불가
  await page.click('#wfList button:has-text("고소·고발")');
  await page.click('#flow .node:has-text("수사중지")');
  await page.click('#stageEditor h3 button.danger');
  b = await st();
  const wc = b.workflows.find(x => x.id === 'wf_complaint');
  ok(!wc.stages.some(s => s.name === '수사중지') && !wc.stages.some(s => s.next.some(n => n.to === 'st_stop')), 'U9 단계 삭제 + 들어오는 화살표 삭제');
  const usedId = wc.stages[0].formIds[0];
  await page.evaluate(id => UI.deleteForm(id), usedId);
  ok((await st()).forms.some(f => f.id === usedId), 'U9 쓰는 서식은 삭제 안 됨');

  // U11 서식 편집: 고치기(제목·본문)·실시간 미리보기·변수 넣기·새 서식·복사 · 고친 서식은 다시 불러올 때 덮어쓰기 기본 꺼짐
  const f0 = (await st()).forms[0];
  await page.click(`#formLib a:has-text("${f0.title}")`);
  await page.fill('#fmContent', '원문 {{사건번호}}');
  ok(await page.textContent('#fmPreview') === '원문 {{사건번호}}', 'U11 시험 사건이 없으면 미리보기는 원문');
  await page.setInputFiles('#testBody >> xpath=.. >> input[type=file]', file('samples/case-note-sample.json'));
  await page.waitForTimeout(100);
  await page.selectOption('#testBody select', await page.evaluate(() => UI.state.test.db.cases.find(c => c.caseNumber === '2026-000102').id));
  await page.fill('#fmTitle', '고친 제목'); await page.press('#fmTitle', 'Tab');
  await page.fill('#fmContent', '사건 {{사건번호}} 처리');
  ok((await page.textContent('#fmPreview')).includes('사건 2026-000102 처리'), 'U11 입력 중 미리보기에 시험 사건 값');
  await page.press('#fmContent', 'Tab');
  let f1 = (await st()).forms.find(f => f.id === f0.id);
  ok(f1.title === '고친 제목' && f1.content === '사건 {{사건번호}} 처리' && !!f1.editedAt, 'U11 제목·본문 저장 + 고침 표시');
  ok((await page.textContent('#formLib')).includes('✏️'), 'U11 목록에 ✏️');
  await page.evaluate(() => { const t = document.getElementById('fmContent'); t.focus(); t.setSelectionRange(3, 3); });
  await page.click('#preview .var-chips button:has-text("{{죄명}}")');
  f1 = (await st()).forms.find(f => f.id === f0.id);
  ok(f1.content === '사건 {{죄명}}{{사건번호}} 처리', 'U11 변수 넣기는 커서 위치에: ' + f1.content);
  const n0 = (await st()).forms.length;
  await page.click('button:has-text("+ 새 서식")');
  const nf = (await st()).forms;
  ok(nf.length === n0 + 1 && nf[n0].title === '새 서식' && nf[n0].sourceId === '' && await page.$eval('#fmTitle', el => el.value) === '새 서식', 'U11 새 서식 만들기(공통 서식과 연결 없음)');
  await page.click('#preview button:has-text("복사")');
  ok((await st()).forms.length === n0 + 2 && (await st()).forms[n0 + 1].title === '새 서식 (복사)', 'U11 서식 복사');
  const note2 = JSON.parse(fs.readFileSync(file('samples/case-note-sample.json'), 'utf8').replace(/^﻿/, ''));
  const g = note2.template.globalForms.find(x => x.id === f0.sourceId);
  g.content += '\n(노트에서 바뀜)';
  const notePath2 = path.join(tmp, 'note2.json'); fs.writeFileSync(notePath2, JSON.stringify(note2));
  await page.setInputFiles('header label:has-text("공통 서식") input', notePath2);
  await page.waitForSelector('#diffModal.open');
  ok(await page.$eval(`.diffAccept[value="${f0.id}"]`, el => !el.checked) && (await page.textContent('#diffBody')).includes('이 편집기에서 고친 서식'), 'U11 다시 불러오기: 고친 서식은 덮어쓰기 기본 꺼짐 + 안내');
  await page.click('#diffModal button:has-text("반영")');
  ok((await st()).forms.find(f => f.id === f0.id).title === '고친 제목', 'U11 그대로 반영하면 고친 내용 유지');

  // U12 조건 나무 편집: 묶음 안 묶음·아님·새 조건 종류·조건 부품으로 저장(연결)
  await page.click('#wfList button:has-text("고소·고발")');
  const root = '#wfEditor .cond-group.root';
  await page.click(`${root} > .cond-add button:has-text("+ 묶음")`);
  let aw = (await st()).workflows.find(x => x.id === 'wf_complaint').appliesWhen;
  const k = aw.any.length - 1;
  ok(aw.any[k].all && aw.any[k].all[0].type === 'clue', 'U12 묶음 안에 묶음 추가');
  const inner = () => page.locator(`${root} > .cond-row`).nth(k);
  const leafSel = i => inner().locator('.cond-leaf select').nth(i), leafIn = i => inner().locator('.cond-leaf input').nth(i);
  await leafSel(0).selectOption('field');
  await leafIn(1).fill('피해금액합계'); await leafIn(1).press('Tab');
  await leafSel(1).selectOption('gte');
  await leafIn(2).fill('100만'); await leafIn(2).press('Tab');
  await inner().locator(':scope > label.neg input').check();
  aw = (await st()).workflows.find(x => x.id === 'wf_complaint').appliesWhen;
  ok(JSON.stringify(aw.any[k]) === JSON.stringify({ not: { all: [{ type: 'field', role: '사건', field: '피해금액합계', op: 'gte', value: '100만' }] } }), 'U12 필드 숫자 조건 + 묶음 아님: ' + JSON.stringify(aw.any[k]));
  ok((await page.textContent('#wfEditor .cond-text')).includes('아님(사건.피해금액합계 100만 이상)'), 'U12 조건 문장');
  nextPrompt = '금액 작음';
  await inner().locator(':scope > .cond-acts button:has-text("🧩")').click();
  b = await st();
  aw = b.workflows.find(x => x.id === 'wf_complaint').appliesWhen;
  const lib0 = b.conditions.find(x => x.name === '금액 작음');
  ok(lib0 && aw.any[k].type === 'ref' && aw.any[k].id === lib0.id && lib0.cond.not, 'U12 조건 부품으로 저장 → 그 자리는 부품 부르기');
  ok((await page.textContent('#libBody')).includes('금액 작음') && (await page.textContent('#wfEditor .cond-text')).includes('「금액 작음」'), 'U12 조건 부품 목록·문장');
  await page.locator('#libBody .lib-edit .cond-group.root > .cond-row').first().locator(':scope > label.neg input').click();   // 부품을 고치면(아님 해제) 부르는 곳에 반영
  ok(!(await st()).conditions.find(x => x.id === lib0.id).cond.all[0].not && (await page.textContent('#wfEditor .cond-text')).includes('「금액 작음」'), 'U12 조건 부품 고치기(연결)');
  await page.evaluate(id => UI.deleteLib(id), lib0.id);
  ok((await st()).conditions.some(x => x.id === lib0.id), 'U12 쓰는 곳이 있는 조건 부품은 안 지워짐');

  // U13 단계 부품: 고른 단계 → 부품, 다른 워크플로에 넣기(시작·끝 연결), 원본 고치면 다시 맞추기
  const wc2 = (await st()).workflows.find(x => x.id === 'wf_complaint');
  const susq = wc2.stages.find(s => s.name === '피의자 조사'), warr = wc2.stages.find(s => s.name === '영장 신청');
  await page.click(`#wfEditor .stage-line:has-text("피의자 조사") input`);
  await page.click(`#wfEditor .stage-line:has-text("영장 신청") input`);
  nextPrompt = '조사~영장';
  await page.click('#wfEditor button:has-text("고른 단계를 부품으로")');
  b = await st();
  const pt = b.parts.find(x => x.name === '조사~영장');
  ok(pt && pt.stages.length === 2 && pt.rev === 1 && pt.startStageId === susq.id && (await page.textContent('#partsBody')).includes('조사~영장'), 'U13 고른 단계를 부품으로');
  await page.click('#wfList button:has-text("인지 사건")');
  await page.click('#flow .node:has-text("인지·입건")');
  await page.click(`#partsBody .lib-item:has-text("조사~영장") button:has-text("넣기")`);
  await page.waitForSelector('#partModal.open');
  await page.selectOption('#partBody select.ipEnd', 'st_c3');
  await page.click('#partModal button:has-text("확인")');
  b = await st();
  const wcog = b.workflows.find(x => x.id === 'wf_cognize');
  const got = wcog.stages.filter(s => s.fromPart);
  const nS = got.find(s => s.fromPart.originStageId === susq.id), nW = got.find(s => s.fromPart.originStageId === warr.id);
  ok(got.length === 2 && wcog.stages.find(s => s.id === 'st_c1').next.some(n => n.to === nS.id) && nW.next.some(n => n.to === 'st_c3'), 'U13 넣기: 고른 단계 → 부품 시작, 끝 단계 → 고른 단계');
  ok((await page.textContent('#stageEditor')).includes('원본과 같음') && (await page.textContent('#flow')).includes('피의자 조사'), 'U13 넣은 단계에 부품 표시');
  // 원본 부품 다시 저장(같은 이름 → rev 2)
  await page.click('#wfList button:has-text("고소·고발")');
  await page.click('#flow .node:has-text("영장 신청")');
  await page.fill('#stageEditor .row input >> nth=0', '영장 신청(개정)'); await page.press('#stageEditor .row input >> nth=0', 'Tab');
  await page.click(`#wfEditor .stage-line:has-text("피의자 조사") input`);
  await page.click(`#wfEditor .stage-line:has-text("영장 신청") input`);
  nextPrompt = '조사~영장';
  await page.click('#wfEditor button:has-text("고른 단계를 부품으로")');
  ok((await st()).parts.find(x => x.id === pt.id).rev === 2, 'U13 같은 이름으로 다시 저장 → 덮어쓰기(rev 2)');
  await page.click('#wfList button:has-text("인지 사건")');
  await page.click('#flow .node:has-text("피의자 조사") >> nth=1');
  ok((await page.textContent('#stageEditor')).includes('부품 원본이 바뀜'), 'U13 원본이 바뀌면 표시');
  await page.click('#stageEditor button:has-text("다시 맞추기")');
  const wcog2 = (await st()).workflows.find(x => x.id === 'wf_cognize');
  const nW2 = wcog2.stages.find(s => s.id === nW.id);
  ok(nW2.name === '영장 신청(개정)' && nW2.next.some(n => n.to === 'st_c3') && !(await page.textContent('#stageEditor')).includes('원본이 바뀜'), 'U13 다시 맞추기: 원본 내용, 바깥 화살표 유지');
  // 다른 파일에서 부품 가져오기
  const [dl3] = await Promise.all([page.waitForEvent('download'), page.click('button:has-text("내보내기")')]);
  const out3 = path.join(tmp, 'wf3.json'); await dl3.saveAs(out3);
  const ex3 = JSON.parse(fs.readFileSync(out3, 'utf8').replace(/^﻿/, ''));
  ok(ex3.parts.length === 1 && ex3.conditions.length === 1, 'U13 내보낸 파일에 부품·조건 부품 포함');
  await page.click('header button:has-text("새로")');
  await page.setInputFiles('#partsBody >> xpath=.. >> input[type=file]', out3);
  await page.waitForSelector('#partModal.open');
  await page.click('#partModal button:has-text("확인")');
  b = await st();
  ok(b.parts.length === 1 && b.forms.length === new Set(ex3.parts[0].stages.flatMap(s => s.formIds)).size, 'U13 다른 파일에서 부품 + 쓰는 서식 가져오기');

  ok(errors.length === 0, 'U10 페이지 오류 없음 ' + errors.join(' | '));
  ok(external.length === 0, 'U10 외부 요청 0건 ' + external.join(' '));
  await page.setViewportSize({ width: 1500, height: 900 });
  await page.screenshot({ path: path.join(tmp, 'builder.png') });
  console.log('스크린샷:', path.join(tmp, 'builder.png'));
  await browser.close();
  console.log(fails ? `\n${fails}건 실패` : '\n전부 통과');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
