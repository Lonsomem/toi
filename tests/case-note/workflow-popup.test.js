// case-note 🧭 사건 흐름(워크플로) 연동 테스트 (docs/workflow.md 11절, ADR-0003)
// 사용: PLAYWRIGHT_DIR=~/.cache/toi-test LANG=C.UTF-8 node tests/case-note/workflow-popup.test.js
// 예시 노트(samples/case-note-sample.json)를 내장 DB 로 넣은 사본을 임시 폴더에 만들어 연다(원본은 건드리지 않음).
const fs = require('fs');
const os = require('os');
const path = require('path');
const pwDir = process.env.PLAYWRIGHT_DIR;
const { chromium } = require(pwDir ? path.join(pwDir, 'node_modules', 'playwright') : 'playwright');
const root = path.resolve(__dirname, '..', '..');
const HTML = fs.readFileSync(path.join(root, 'case-note.html'), 'utf8');
const json = p => JSON.parse(fs.readFileSync(path.join(root, p), 'utf8').replace(/^﻿/, ''));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'case-note-wf-'));
const note = json('samples/case-note-sample.json');
const b64 = Buffer.from(JSON.stringify({ version: 4, savedAt: '2026-12-01 09:00:00', template: note.template, cases: note.cases }), 'utf8').toString('base64');
const page1 = path.join(TMP, 'note.html');
fs.writeFileSync(page1, HTML.replace(/(<script id="embedded-db-b64" type="text\/plain">)[\s\S]*?(<\/script>)/, (_, a, b) => a + b64 + b));
const WF = path.join(root, 'samples', 'workflow-sample.json');
// 다시 불러오기용: '고소인 조사' 단계를 뺀 새 버전
const changed = json('samples/workflow-sample.json');
changed.workflows[0].stages = changed.workflows[0].stages.filter(s => s.id !== 'st_comp');
changed.workflows[0].stages.forEach(s => { s.next = s.next.filter(n => n.to !== 'st_comp'); });
changed.workflows[0].rev = 2;
const WF2 = path.join(TMP, '워크플로_v2.json');
fs.writeFileSync(WF2, JSON.stringify(changed));

let fails = 0;
const ok = (c, m) => { if (!c) { fails++; console.log('FAIL', m); } else console.log('ok  ', m); };

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1500, height: 950 } });
  const p = await ctx.newPage();
  const errs = [], external = [];
  p.on('pageerror', e => errs.push(e.message));
  p.on('request', r => { if (!/^(file|data|blob|about):/.test(r.url())) external.push(r.url()); });
  await p.addInitScript(() => localStorage.clear());
  await p.goto('file://' + page1);
  const cur = () => p.evaluate(() => JSON.parse(JSON.stringify(app.getCurrentCase())));
  const confirmText = () => p.evaluate(() => document.getElementById('confirmModal').classList.contains('open') ? document.getElementById('confirmModalMessage').textContent : '');
  const okConfirm = async () => { await p.click('#confirmModalOkBtn'); await p.waitForTimeout(50); };
  const openCase = async (no) => { await p.evaluate(n => app.openCaseDetail(app.cases.find(c => c.caseNumber === n).id), no); };

  // ---- P1: 워크플로가 없을 때 — 버튼·팝업 안내
  await openCase('2026-000101');
  ok((await p.textContent('#workflowBtnLabel')).trim() === '워크플로', 'P1 사건 화면 [🧭 워크플로] 버튼');
  await p.click('#workflowBtn');
  ok(/불러온 워크플로가 없습니다/.test(await p.textContent('#workflowModalBody')), 'P1 불러온 워크플로가 없으면 안내');
  await p.keyboard.press('Escape');
  ok(!(await p.evaluate(() => document.getElementById('workflowModal').classList.contains('open'))), 'P1 Esc 로 닫힘');

  // ---- P2: 📦 JSON 창에서 워크플로 파일 불러오기 → 확인 → 노트에 저장
  await p.evaluate(() => app.openBackupModal());
  await p.setInputFiles('#backupModal input[onchange*="importWorkflowJson"]', WF);
  await p.waitForTimeout(100);
  const m2 = await confirmText();
  ok(/워크플로 2개 · 서식 9건/.test(m2) && /새로: 고소·고발 사건 기본, 인지 사건 기본/.test(m2) && /노트에 저장할까요/.test(m2), 'P2 확인 창에 요약: ' + m2);
  await okConfirm();
  const t2 = await p.evaluate(() => ({ n: app.template.workflowBundle.workflows.length, f: app.template.workflowBundle.format }));
  ok(t2.n === 2 && t2.f === 'toi-workflow', 'P2 template.workflowBundle 에 저장');
  // 일반 [📂 JSON 파일 불러오기]로 골라도 워크플로 파일이면 워크플로 불러오기로 감
  await p.setInputFiles('#backupModal input[onchange*="importPureJson"]', WF);
  await p.waitForTimeout(100);
  const m2b = await confirmText();
  ok(/그대로 2개/.test(m2b) && /통째로 교체/.test(m2b), 'P2 일반 JSON 불러오기에서도 워크플로 파일 자동 판별(사건 데이터와 안 섞임)');
  await p.click('#confirmModal .btn-secondary');
  await p.evaluate(() => app.closeBackupModal());

  // ---- P3: 워크플로 고르기 — 조건 맞는 것 ⭐ 먼저
  await p.click('#workflowBtn');
  const choices = await p.$$eval('#workflowModalBody .wf-choice', els => els.map(e => ({ rec: e.classList.contains('rec'), t: e.textContent.replace(/\s+/g, ' ') })));
  ok(choices.length === 2 && choices[0].rec && /고소·고발/.test(choices[0].t) && !choices[1].rec, 'P3 추천(⭐ 고소·고발) 먼저, 인지 사건은 조건 안 맞음');
  await p.click('#workflowModalBody .wf-choice button');
  let c = await cur();
  ok(c.workflow && c.workflow.id === 'wf_complaint' && c.workflow.stageId === '', 'P3 사건에 워크플로 id 저장, 현재 위치는 비움');
  ok(await p.$$eval('#workflowModalBody .wf-flow svg .wfn', n => n.length) === 8, 'P3 흐름도(단계 8개)');
  ok(await p.$eval('#workflowModalBody .wfn.rec', n => n.getAttribute('data-id')) === 'st_recv', 'P3 현재 위치가 없으면 시작 단계 강조');
  ok((await p.textContent('#workflowBtnLabel')).trim() === '고소·고발 사건 기본', 'P3 버튼에 워크플로 이름');

  // ---- P4: 단계 전부 넣기 → 체크보드·일정·서식(치환)·꼬리표, 상태 제안은 확인 창
  const before = await cur();
  await p.evaluate(() => app.updateCurrentCaseField('status', '영장신청'));   // 상태 제안(수사중)을 보려고 바꿔 둠
  await p.click('#workflowModalBody button[onclick*="insertAllWorkflowItems"]');
  c = await cur();
  const wfChk = c.checklist.filter(x => x.wf), wfSch = c.schedules.filter(x => x.wf), wfForm = c.forms.filter(x => x.wf);
  ok(wfChk.length === 2 && wfSch.length === 1 && wfForm.length === 1 && c.checklist.length === before.checklist.length + 2, 'P4 할 일 2·기한 1·서식 1 넣음');
  ok(wfSch[0].title === '접수 기한' && /^\d{4}-\d{2}-\d{2}$/.test(wfSch[0].date) && wfChk.every(x => x.wf.wfId === 'wf_complaint' && x.wf.stageId === 'st_recv'), 'P4 일정 제목·날짜, 출처 표시');
  ok(!/\{\{사건번호\}\}/.test(wfForm[0].content) && wfForm[0].content.includes(c.caseNumber), 'P4 서식은 넣을 때 사건 값으로 치환');
  ok(/"영장신청" → "수사중"/.test(await confirmText()), 'P4 상태 제안 확인 창');
  await okConfirm();
  await p.waitForTimeout(50);
  ok((await cur()).status === '수사중' && await p.$eval('#detailStatus', s => s.value) === '수사중', 'P4 확인하면 상태 변경(화면도)');
  ok(await p.$$eval('#detailChecklistContainer .wf-tag', n => n.length) === 2 && await p.$$eval('#caseCalendarContainer .wf-tag', n => n.length) === 1, 'P4 체크보드·일정에 🧭 꼬리표');
  ok(await p.$$eval('#workflowModalBody .wf-done', n => n.filter(x => /넣음/.test(x.textContent)).length) === 4, 'P4 넣은 항목 "넣음 ✓"');

  // ---- P5: 이미 넣은 항목 다시 넣기 → 확인 후 하나 더
  await p.click('#workflowModalBody button[data-key^="chk:"]');
  ok(/이미 넣었습니다/.test(await confirmText()), 'P5 다시 넣기 확인 창');
  await okConfirm();
  ok((await cur()).checklist.filter(x => x.wf).length === 3, 'P5 하나 더 넣음');

  // ---- P6: 현재 위치 + 다음 단계 추천(피의자 특정됨 → 피의자 조사)
  await p.click('#workflowModalBody .wfn[data-id="st_comp"]');
  await p.click('#workflowModalBody button[onclick*="setWorkflowStage"]');
  c = await cur();
  ok(c.workflow.stageId === 'st_comp' && (await p.textContent('#workflowBtnLabel')).trim() === '고소·고발 사건 기본 · 고소인 조사', 'P6 📍 여기쯤 → 현재 위치 저장, 버튼 표시');
  const rec6 = await p.$$eval('#workflowModalBody .wfn.rec', n => n.map(x => x.getAttribute('data-id')));
  ok(rec6.join() === 'st_susq' && await p.$$eval('#workflowModalBody .wfe.hot', n => n.length) === 1, 'P6 조건 맞는 다음 단계만 강조: ' + rec6);
  ok(/⭐ 피의자 조사/.test(await p.textContent('#workflowModalBody .wf-next.rec')), 'P6 다음 단계 목록 ⭐');
  await p.click('#workflowModalBody .wfn[data-id="st_stop"]');   // 순서 강제 없음: 아무 단계나 열림
  ok(/수사중지/.test(await p.textContent('#workflowModalBody h3')), 'P6 아무 단계나 열기');

  // ---- P7: 상태 제안 안 함(노트 전체)
  await p.check('#workflowModalBody input[type="checkbox"]');
  ok(await p.evaluate(() => app.template.workflowNoStatusSuggest === true) && !/🔄 상태 제안/.test(await p.textContent('#workflowModalBody .wf-grid')), 'P7 상태 제안 끄기 → 항목 숨김');
  await p.uncheck('#workflowModalBody input[type="checkbox"]');
  ok(await p.evaluate(() => !('workflowNoStatusSuggest' in app.template)), 'P7 다시 켜기');

  // ---- P8: 미리보기, 저장본(퀸 HTML)에 팝업 내용 없음·데이터 있음
  await p.click('#workflowModalBody .wfn[data-id="st_recv"]');
  await p.click('#workflowModalBody button[onclick*="toggleWorkflowPreview"]');
  ok(await p.$$eval('#workflowModalBody pre.wf-preview', n => n.length) === 1, 'P8 서식 미리보기');
  const saved = await p.evaluate(() => {
    const html = app.buildCleanHtmlDocumentString();
    const b = html.match(/<script id="embedded-db-b64" type="text\/plain">([^<]*)<\/script>/)[1];
    const db = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(b), ch => ch.charCodeAt(0))));
    const d = new DOMParser().parseFromString(html, 'text/html');
    return { body: d.getElementById('workflowModalBody').innerHTML, label: d.getElementById('workflowBtnLabel').innerHTML, open: !!d.querySelector('#workflowModal.open'),
             wfCore: !!d.getElementById('wf-core') && d.getElementById('wf-core').textContent.length > 1000, bundle: !!db.template.workflowBundle,
             caseWf: db.cases.find(x => x.caseNumber === '2026-000101').workflow };
  });
  ok(saved.body === '' && saved.label === '' && !saved.open && saved.wfCore, 'P8 저장 HTML: 팝업 내용 비움, wf-core 유지');
  ok(saved.bundle && saved.caseWf && saved.caseWf.stageId === 'st_comp', 'P8 저장 데이터에 묶음·사건 선택');

  // ---- P9: 다시 불러오기(현재 위치 단계가 빠진 새 버전) → 영향 알림 → 교체 → ⚠ 단계 없음
  await p.keyboard.press('Escape');
  await p.evaluate(() => app.openBackupModal());
  await p.setInputFiles('#backupModal input[onchange*="importWorkflowJson"]', WF2);
  await p.waitForTimeout(100);
  const m9 = await confirmText();
  ok(/바뀜: 고소·고발 사건 기본 \(rev 1→2\)/.test(m9) && /현재 위치 단계가 없어지는 사건 1건/.test(m9), 'P9 교체 영향 요약: ' + m9);
  await okConfirm();
  ok(/⚠ 단계 없음/.test(await p.textContent('#workflowBtnLabel')), 'P9 버튼에 ⚠ 단계 없음');
  await p.click('#workflowBtn');
  ok(/새 버전\)에 없습니다/.test(await p.textContent('#workflowModalBody')), 'P9 팝업 알림');
  ok(await p.$$eval('#detailChecklistContainer .wf-tag', n => n.length) === 3, 'P9 넣은 항목은 그대로');

  // ---- P10: 템플릿 설정 5번 · 떼어내기
  await p.keyboard.press('Escape');
  await p.evaluate(() => app.openTemplateModal());
  ok(/불러온 워크플로 2개/.test(await p.textContent('#tplWorkflowInfo')) && /쓰는 사건 1건/.test(await p.textContent('#tplWorkflowInfo')), 'P10 템플릿 설정에 워크플로 정보');
  await p.click('#tplWorkflowInfo button');
  await okConfirm();
  ok(await p.evaluate(() => !app.template.workflowBundle && !!app.getCurrentCase().workflow), 'P10 노트에서 떼어내기(사건 선택은 남음)');
  await p.evaluate(() => app.closeTemplateModal());
  // 사건에서 떼어내기(워크플로 바꾸기 화면) — 넣은 항목은 그대로
  await p.evaluate(b => app.importWorkflowBundle(b), json('samples/workflow-sample.json'));
  await okConfirm();
  await p.click('#workflowBtn');
  await p.click('#workflowModalBody button[onclick*="startWorkflowChoose"]');
  await p.click('#workflowModalBody button[onclick*="detachWorkflow"]');
  await okConfirm();
  c = await cur();
  ok(!('workflow' in c) && c.checklist.filter(x => x.wf).length === 3 && (await p.textContent('#workflowBtnLabel')).trim() === '워크플로', 'P10 사건에서 떼어내기(넣은 항목 유지)');

  ok(errs.length === 0, 'JS 오류 없음 ' + errs.join(' | '));
  ok(external.length === 0, '외부 요청 0건 ' + external.join(' '));
  await b.close();
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(fails ? `\n${fails}건 실패` : '\n전부 통과');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
