// case-note 🧾 한글(HWP) 표 서식 테스트 (docs/rich-forms.md)
// 사용: PLAYWRIGHT_DIR=~/.cache/toi-test LANG=C.UTF-8 node tests/case-note/hwp-forms.test.js
// 실제 한글 클립보드는 컨테이너에서 못 만들어, 사용자 PC 시험(2026-12-01)에서 확인한 구조를 흉내 낸 HTML 로 시험한다:
// 보이는 표 + 주석 안 자체 데이터(한글은 이쪽으로 붙여넣음). 실제 한글 붙여넣기 결과는 검증 안 됨.
const fs = require('fs');
const os = require('os');
const path = require('path');
const pwDir = process.env.PLAYWRIGHT_DIR;
const { chromium } = require(pwDir ? path.join(pwDir, 'node_modules', 'playwright') : 'playwright');
const root = path.resolve(__dirname, '..', '..');
const HTML = fs.readFileSync(path.join(root, 'case-note.html'), 'utf8');
const json = p => JSON.parse(fs.readFileSync(path.join(root, p), 'utf8').replace(/^﻿/, ''));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'case-note-hwp-'));
const note = json('samples/case-note-sample.json');
note.template.workflowBundle = json('samples/workflow-sample.json');
const b64 = Buffer.from(JSON.stringify({ version: 4, savedAt: '2026-12-01 09:00:00', template: note.template, cases: note.cases }), 'utf8').toString('base64');
const file = path.join(TMP, 'note.html');
fs.writeFileSync(file, HTML.replace(/(<script id="embedded-db-b64" type="text\/plain">)[\s\S]*?(<\/script>)/, (_, a, b) => a + b64 + b));

const HWP = '<html><head><meta name="Generator" content="Hancom"><style><!-- P.HStyle0{margin:0} --></style></head><body><!--StartFragment-->'
  + '<!--<HWPDATA><CHAR>{{사건번호}}</CHAR></HWPDATA>--><table border="1"><tr><td><p class="HStyle0">사건번호</p></td><td><p class="HStyle0">{{사건번호}}</p></td></tr></table><!--EndFragment--></body></html>';

let fails = 0;
const ok = (c, m) => { if (!c) { fails++; console.log('FAIL', m); } else console.log('ok  ', m); };

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1500, height: 950 } });
  const p = await ctx.newPage();
  const errs = [], external = [];
  p.on('pageerror', e => errs.push(e.message));
  p.on('request', r => { if (!/^(file|data|blob|about):/.test(r.url())) external.push(r.url()); });
  await p.addInitScript(() => {
    if (window.top !== window) return;   // 미리보기 iframe(sandbox)에는 실행 안 함
    localStorage.clear();
    // 복사 결과 엿보기: 앱의 copy 처리(document) 다음에 window 에서 읽음
    window.__copied = null;
    window.addEventListener('copy', e => { window.__copied = { html: e.clipboardData.getData('text/html'), text: e.clipboardData.getData('text/plain') }; });
  });
  await p.goto('file://' + file);
  const paste = (sel, html, text) => p.evaluate(([sel, html, text]) => {
    const dt = new DataTransfer();
    if (html) dt.setData('text/html', html);
    dt.setData('text/plain', text);
    const el = document.querySelector(sel);
    el.focus();
    return el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, [sel, html, text]);
  const okConfirm = async () => { await p.click('#confirmModalOkBtn'); await p.waitForTimeout(50); };

  // ---- H1: 공통 서식 보관함 — 새 서식에 표 붙여넣기 → 한글 표 서식
  await p.evaluate(() => app.openCaseDetail(app.cases.find(c => c.caseNumber === '2026-000101').id));
  await p.evaluate(() => app.openGlobalFormsModal());
  await p.click('#globalFormsModal button[onclick*="addGlobalFormItem"]');
  const notPrevented = await paste('#globalFormContentInput', HWP, '사건번호\t{{사건번호}}');
  const g = await p.evaluate(() => app.template.globalForms[0]);
  ok(!notPrevented && g.kind === 'hwp' && g.html === HWP && g.content === '사건번호\t{{사건번호}}', 'H1 표가 든 붙여넣기 → 원문 그대로 보관(kind hwp, 글자는 content)');
  ok(await p.$eval('#globalFormContentInput', el => el.style.display === 'none') && await p.$$eval('#globalFormHwpView iframe.hwp-frame[sandbox=""]', n => n.length) === 1, 'H1 글자 칸 대신 표 미리보기(sandbox iframe)');
  ok(await p.$$eval('#globalFormsListContainer .hwp-badge', n => n.length) === 1, 'H1 목록에 🧾 표 표시');
  // 표 없는 붙여넣기는 평소대로(가로채지 않음)
  await p.click('#globalFormsModal button[onclick*="addGlobalFormItem"]');
  ok(await paste('#globalFormContentInput', '<p>글자</p>', '글자') === true && !(await p.evaluate(() => app.template.globalForms[0].kind)), 'H1 표 없는 붙여넣기는 글자 그대로');
  // 내용이 있을 때 표 붙여넣기 → 확인 창
  await p.fill('#globalFormContentInput', '기존 글자');
  await p.evaluate(() => app.updateActiveGlobalForm('content', '기존 글자'));
  await p.evaluate(() => { const t = document.getElementById('globalFormContentInput'); t.setSelectionRange(2, 2); });
  await paste('#globalFormContentInput', HWP, 'x');
  ok(await p.evaluate(() => document.getElementById('confirmModal').classList.contains('open')), 'H1 글자가 있으면 바꿀지 확인');
  await p.click('#confirmModal .btn-secondary');
  ok(await p.evaluate(() => !app.template.globalForms[0].kind && app.template.globalForms[0].content === '기존 글자'), 'H1 취소하면 그대로');

  // ---- H2: 공통 서식 복사 — 원문 / 사건 값 채움(주석 안까지)
  await p.click('#globalFormsListContainer > div:nth-child(2)');
  await p.click('#globalFormsModal button[onclick="app.copyActiveGlobalForm(false)"]');
  let cp = await p.evaluate(() => window.__copied);
  ok(cp && cp.html === HWP && cp.text === '사건번호\t{{사건번호}}', 'H2 원문 그대로 복사 = 받은 HTML 그대로 + 글자');
  await p.click('#globalFormsModal button[onclick="app.copyActiveGlobalForm(true)"]');
  cp = await p.evaluate(() => window.__copied);
  ok(cp.html.includes('<CHAR>2026-000101</CHAR>') && cp.html.includes('<p class="HStyle0">2026-000101</p>') && cp.html.includes('<meta name="Generator"') && cp.text === '사건번호\t2026-000101', 'H2 치환 복사: 주석 안 데이터·보이는 표·글자 모두 채움, 나머지 원문 유지');

  // ---- H3: 사건 서식함에 넣기 → 원본 가리킴(복사 안 함), 복사 시 그 사건 값
  await p.click('#globalFormsModal button[onclick*="cloneGlobalFormToCurrentCase"]');
  let cf = await p.evaluate(() => { const c = app.getCurrentCase(); return c.forms[c.forms.length - 1]; });
  ok(cf.kind === 'hwp' && !cf.html && cf.ref && cf.ref.globalId === (await p.evaluate(() => app.template.globalForms[1].id)), 'H3 사건엔 원본을 가리키기만');
  await p.evaluate(() => app.closeGlobalFormsModal());
  await p.evaluate(() => app.openCaseFormsModal());
  ok(await p.$$eval('#boilerplateTabs .hwp-badge', n => n.length) === 1, 'H3 서식 타일에 🧾 표');
  const idx = await p.evaluate(() => app.getCurrentCase().forms.length - 1);
  await p.evaluate(i => app.quickCopyFormByIndex(i), idx);
  cp = await p.evaluate(() => window.__copied);
  ok(cp.html.includes('<CHAR>2026-000101</CHAR>'), 'H3 사건 서식 즉시복사 = 원본에 이 사건 값');
  await p.evaluate(i => app.openFormEditorModal(i), idx);
  ok(await p.$eval('#activeFormContent', el => el.style.display === 'none') && await p.$eval('#formVarPickerBtn', el => el.style.display === 'none')
     && /원본을 가리킴/.test(await p.textContent('#activeFormHwpView')) && await p.$$eval('#activeFormHwpView iframe', n => n.length) === 1, 'H3 사건 서식 편집 창: 표 미리보기·변수 넣기 숨김');
  const srcdoc = await p.$eval('#activeFormHwpView iframe', f => f.getAttribute('srcdoc'));
  ok(srcdoc.includes('2026-000101') && !srcdoc.includes('{{사건번호}}'), 'H3 미리보기는 이 사건 값으로 채운 모습');
  // 원본을 고치면(다시 붙여넣기) 사건 서식도 따라감
  await p.evaluate(() => app.closeFormEditorModal());
  await p.evaluate(() => app.openGlobalFormsModal());
  await p.click('#globalFormsListContainer > div:nth-child(2)');
  await paste('#globalFormHwpView .hwp-paste', HWP.replace('사건번호</p>', '사건 번호(수정)</p>'), '수정');
  await p.evaluate(i => app.quickCopyFormByIndex(i), idx);
  ok((await p.evaluate(() => window.__copied)).html.includes('사건 번호(수정)'), 'H3 공통 서식을 다시 붙여넣으면 가리키는 사건 서식에도 반영');

  // ---- H4: 공통 서식 삭제 → 가리키던 사건 서식에 원문 고정
  await p.click('#globalFormsModal button[onclick*="deleteActiveGlobalForm"]');
  await okConfirm();
  cf = await p.evaluate(i => app.getCurrentCase().forms[i], idx);
  ok(cf.kind === 'hwp' && cf.html.includes('사건 번호(수정)') && !cf.ref, 'H4 원본 삭제 전 사건 서식에 원문 고정');
  await p.evaluate(i => app.quickCopyFormByIndex(i), idx);
  ok((await p.evaluate(() => window.__copied)).html.includes('<CHAR>2026-000101</CHAR>'), 'H4 고정 후에도 복사 정상');
  await p.evaluate(() => app.closeGlobalFormsModal());

  // ---- H5: 워크플로 넣기 — 묶음의 한글 표 서식은 가리킴으로, 묶음 교체 시 고정
  await p.evaluate(h => {
    const b = app.template.workflowBundle;
    b.forms[0].kind = 'hwp'; b.forms[0].html = h;   // 접수 단계 서식을 한글 표 서식으로
  }, HWP);
  await p.evaluate(() => app.closeCaseFormsModal());
  await p.click('#workflowBtn');
  await p.click('#workflowModalBody .wf-choice button');
  ok(await p.$$eval('#workflowModalBody .hwp-badge', n => n.length) === 1, 'H5 단계 항목에 🧾 표');
  await p.click('#workflowModalBody button[onclick*="toggleWorkflowPreview"]');
  ok(await p.$$eval('#workflowModalBody iframe.hwp-frame', n => n.length) === 1, 'H5 미리보기는 표(iframe)');
  await p.click('#workflowModalBody button.btn-primary[data-key^="form:"]');
  const wfForm = await p.evaluate(() => app.getCurrentCase().forms.find(f => f.wf));
  ok(wfForm.kind === 'hwp' && !wfForm.html && wfForm.ref.wfFormId, 'H5 넣은 서식은 워크플로 서식을 가리킴');
  await p.keyboard.press('Escape');
  await p.evaluate(b => app.importWorkflowBundle(b), json('samples/workflow-sample.json'));   // 표 원문 없는 버전으로 교체
  await okConfirm();
  const pinned = await p.evaluate(() => app.getCurrentCase().forms.find(f => f.wf));
  ok(pinned.kind === 'hwp' && pinned.html === HWP, 'H5 워크플로 교체로 원본을 잃는 서식은 원문 고정');

  // ---- H6: 글자 서식으로 바꾸기, 저장 HTML 에 미리보기 없음
  await p.evaluate(i => app.openFormEditorModal(i), idx);
  await p.click('#activeFormHwpView button[onclick*="hwpFormToText"]');
  await okConfirm();
  cf = await p.evaluate(i => app.getCurrentCase().forms[i], idx);
  ok(!cf.kind && !cf.html && await p.$eval('#activeFormContent', el => el.style.display !== 'none'), 'H6 글자 서식으로 바꾸기');
  await p.evaluate(() => app.openFormEditorModal(app.getCurrentCase().forms.findIndex(f => f.wf)));
  const saved = await p.evaluate(() => {
    const d = new DOMParser().parseFromString(app.buildCleanHtmlDocumentString(), 'text/html');
    return d.getElementById('activeFormHwpView').innerHTML + d.getElementById('globalFormHwpView').innerHTML;
  });
  ok(saved === '', 'H6 저장 HTML 에 미리보기 내용 없음');

  ok(errs.length === 0, 'JS 오류 없음 ' + errs.join(' | '));
  ok(external.length === 0, '외부 요청 0건 ' + external.join(' '));
  await b.close();
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(fails ? `\n${fails}건 실패` : '\n전부 통과');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
