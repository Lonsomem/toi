/* 워크플로 편집기 화면 (docs/workflow.md 4절·10절). 데이터 규칙은 WFCore/DBCore 만 사용.
 * - 구형 브라우저 호환: 옵셔널 체이닝·널 병합 연산자·괄호 없는 catch 쓰지 않음.
 * - 편집 중인 묶음(state.bundle)은 미완성 조건(값 빈 칸)도 그대로 둔다. 정규화는 불러올 때·내보낼 때(WFCore.prepareExport).
 * - 작업 내용은 브라우저 저장소(localStorage)에 자동 보관 — 파일로 남기려면 [💾 내보내기].
 */
var UI = (function () {
    'use strict';

    var STORE_KEY = 'TOI_WORKFLOW_BUILDER_V1';
    var CLUES = ['고소', '고발', '진정', '인지', '신고', '이송', '수사의뢰'];
    var DEFAULT_ROLES = ['고소인', '피고소인', '참고인', '피의자', '피해자', '고발인', '피고발인', '진정인', '피진정인'];

    var state = {
        bundle: WFCore.emptyBundle(),
        base: null,              // 불러왔을 때의 묶음(rev 계산 기준)
        wfId: '', stageId: '',
        dirty: false,
        test: null,              // { db, caseId }
        previewFormId: '',
        pendingDiff: null,
        libId: '',               // 고친 조건 부품
        partSel: {},             // 부품으로 만들 단계 체크
        insertPartId: '', pendingParts: null
    };

    /* ---------------- 공통 도구 ---------------- */
    function $(id) { return document.getElementById(id); }
    function esc(s) { return String(s === undefined || s === null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
    function q(v) { return esc(JSON.stringify(String(v))); }   // 인라인 이벤트 인자
    function wf() { return state.bundle.workflows.filter(function (w) { return w.id === state.wfId; })[0] || null; }
    function stage() { var w = wf(); return w ? (w.stages.filter(function (s) { return s.id === state.stageId; })[0] || null) : null; }
    function formById(id) { return state.bundle.forms.filter(function (f) { return f.id === id; })[0] || null; }
    function toast(msg, kind) {
        var t = $('toast'); t.textContent = msg; t.className = 'toast show ' + (kind || '');
        clearTimeout(toast.timer); toast.timer = setTimeout(function () { t.className = 'toast'; }, 2600);
    }
    function readFile(input, cb) {
        var f = input.files && input.files[0];
        if (!f) return;
        var r = new FileReader();
        r.onload = function () {
            input.value = '';
            var text = String(r.result).replace(/^﻿/, '');
            var parsed;
            try { parsed = JSON.parse(text); } catch (e) { toast('JSON 파일이 아닙니다: ' + e.message, 'err'); return; }
            try { cb(parsed, f.name); } catch (e2) { toast(e2.message, 'err'); }
        };
        r.readAsText(f, 'utf-8');
    }
    function download(name, obj) {
        var blob = new Blob(['﻿' + JSON.stringify(obj, null, 2)], { type: 'application/json;charset=utf-8' });
        var a = document.createElement('a');
        a.href = URL.createObjectURL(blob); a.download = name;
        document.body.appendChild(a); a.click(); document.body.removeChild(a);
        setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
    }
    function today() { var d = new Date(), p = function (n) { return (n < 10 ? '0' : '') + n; }; return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()); }

    function changed() {
        state.dirty = true;
        save();
        render();
    }
    function save() {
        try { localStorage.setItem(STORE_KEY, JSON.stringify({ bundle: state.bundle, base: state.base, wfId: state.wfId, stageId: state.stageId, dirty: state.dirty })); } catch (e) { /* 저장소 사용 불가 — 무시 */ }
    }
    function restore() {
        var raw = null;
        try { raw = localStorage.getItem(STORE_KEY); } catch (e) { raw = null; }
        if (!raw) return false;
        try {
            var s = JSON.parse(raw);
            state.bundle = WFCore.normalizeBundle(s.bundle);
            state.base = s.base ? WFCore.normalizeBundle(s.base) : null;
            state.wfId = s.wfId || ''; state.stageId = s.stageId || ''; state.dirty = !!s.dirty;
            return true;
        } catch (e) { return false; }
    }
    function fixSelection() {
        if (!wf()) state.wfId = state.bundle.workflows.length ? state.bundle.workflows[0].id : '';
        var w = wf();
        if (w && !stage()) state.stageId = w.startStageId || (w.stages[0] ? w.stages[0].id : '');
        if (!w) state.stageId = '';
    }

    /* ---------------- 파일 ---------------- */
    function openBundle(input) {
        readFile(input, function (parsed, name) {
            if (!parsed || (parsed.format && parsed.format !== WFCore.FORMAT) || !Array.isArray(parsed.workflows)) throw new Error('워크플로 파일이 아닙니다(' + name + ').');
            if (state.dirty && !confirm('내보내지 않은 변경이 있습니다. 버리고 이 파일을 열까요?')) return;
            state.bundle = WFCore.normalizeBundle(parsed);
            state.base = WFCore.normalizeBundle(parsed);
            state.wfId = ''; state.stageId = ''; state.dirty = false;
            fixSelection(); save(); render();
            toast('열었습니다: 서식 ' + state.bundle.forms.length + '건, 워크플로 ' + state.bundle.workflows.length + '개');
        });
    }
    function newBundle() {
        if (state.dirty && !confirm('내보내지 않은 변경이 있습니다. 버리고 새로 시작할까요?')) return;
        state.bundle = WFCore.emptyBundle(); state.base = null; state.wfId = ''; state.stageId = ''; state.dirty = false;
        save(); render();
    }
    function exportBundle() {
        var problems = WFCore.validateBundle(state.bundle).filter(function (p) { return p.level === 'error'; });
        if (problems.length && !confirm('오류 ' + problems.length + '건이 있습니다(없는 서식·단계 참조). 그래도 내보낼까요?\n\n' + problems.map(function (p) { return '· ' + p.msg; }).join('\n'))) return;
        var out = WFCore.prepareExport(state.bundle, state.base);
        download('워크플로_' + today() + '.json', out);
        state.bundle = WFCore.normalizeBundle(out);   // 미완성 조건 정리 + rev 반영
        state.base = WFCore.normalizeBundle(out);
        state.dirty = false; fixSelection(); save(); render();
        toast('내보냈습니다. 바뀐 워크플로는 수정 번호(rev)가 올라갑니다.');
    }

    /* ---------------- 공통 서식 불러오기(다시 불러오기 비교) ---------------- */
    function importForms(input) {
        readFile(input, function (parsed) {
            var incoming = WFCore.formsFromCaseNote(parsed);
            var diff = WFCore.diffForms(state.bundle, incoming);
            if (!diff.added.length && !diff.changed.length) { toast('바뀐 서식이 없습니다(같음 ' + diff.same + '건).'); return; }
            state.pendingDiff = diff;
            renderDiffModal();
            $('diffModal').classList.add('open');
        });
    }
    function renderDiffModal() {
        var d = state.pendingDiff;
        var html = '<p>새 서식 <b>' + d.added.length + '</b>건은 추가됩니다. 같은 서식 ' + d.same + '건은 그대로입니다.</p>';
        if (d.changed.length) {
            html += '<p>내용이 바뀐 서식 <b>' + d.changed.length + '</b>건 — 반영할 것만 고르세요(안 고르면 지금 내용 유지):</p>';
            html += d.changed.map(function (ch) {
                var mine = formById(ch.id), edited = !!(mine && mine.editedAt);
                return '<label class="diff-row"><input type="checkbox" class="diffAccept" value="' + esc(ch.id) + '"' + (edited ? '' : ' checked') + '> <b>' + esc(ch.before.title) + '</b>'
                    + (edited ? ' <span class="warn-text">✏️ 이 편집기에서 고친 서식(' + esc(mine.editedAt) + ') — 반영하면 고친 내용이 공통 서식 내용으로 바뀝니다</span>' : '')
                    + (ch.before.title !== ch.after.title ? ' → <b>' + esc(ch.after.title) + '</b>' : '')
                    + '<details><summary>내용 비교</summary><div class="diff-cols"><pre>' + esc(ch.before.content) + '</pre><pre>' + esc(ch.after.content) + '</pre></div></details></label>';
            }).join('');
        }
        $('diffBody').innerHTML = html;
    }
    function applyDiff() {
        var accept = Array.prototype.slice.call(document.querySelectorAll('.diffAccept:checked')).map(function (el) { return el.value; });
        var d = state.pendingDiff;
        state.bundle = WFCore.applyFormDiff(state.bundle, d, accept);
        state.pendingDiff = null;
        closeModal('diffModal');
        changed();
        toast('서식 반영: 새 ' + d.added.length + '건, 바뀜 ' + accept.length + '건');
    }
    function closeModal(id) { $(id).classList.remove('open'); }

    /* ---------------- 워크플로 ---------------- */
    function addWorkflow() {
        var w = { id: WFCore.uid('wf'), name: '새 워크플로', memo: '', rev: 1, appliesWhen: null, startStageId: '', stages: [] };
        var s = blankStage('접수');
        w.stages.push(s); w.startStageId = s.id;
        state.bundle.workflows.push(w);
        state.wfId = w.id; state.stageId = s.id;
        changed();
    }
    function blankStage(name) { return { id: WFCore.uid('stage'), name: name || '새 단계', memo: '', formIds: [], checklist: [], dueDays: null, suggestStatus: '', next: [] }; }
    function selectWorkflow(id) { state.wfId = id; state.stageId = ''; fixSelection(); save(); render(); }
    function setWf(field, value) { var w = wf(); if (!w) return; w[field] = value; changed(); }
    function copyWorkflow() {
        var w = wf(); if (!w) return;
        var c = JSON.parse(JSON.stringify(w));
        var map = {};
        c.id = WFCore.uid('wf'); c.name = w.name + ' (복사)'; c.rev = 1;
        c.stages.forEach(function (s) { var nid = WFCore.uid('stage'); map[s.id] = nid; s.id = nid; });
        c.stages.forEach(function (s) { s.next.forEach(function (n) { if (map[n.to]) n.to = map[n.to]; }); });
        c.startStageId = map[c.startStageId] || '';
        state.bundle.workflows.push(c); state.wfId = c.id; state.stageId = c.startStageId;
        changed();
    }
    function deleteWorkflow() {
        var w = wf(); if (!w) return;
        if (!confirm('워크플로 "' + w.name + '"을(를) 삭제할까요? (서식 목록은 그대로)')) return;
        state.bundle.workflows = state.bundle.workflows.filter(function (x) { return x !== w; });
        state.wfId = ''; fixSelection(); changed();
    }

    /* ---------------- 단계 ---------------- */
    function addStage() {
        var w = wf(); if (!w) return;
        var s = blankStage();
        var cur = stage();
        w.stages.push(s);
        if (cur) cur.next.push({ to: s.id, label: '', when: null });   // 지금 단계에서 이어지게
        if (!w.startStageId) w.startStageId = s.id;
        state.stageId = s.id;
        changed();
    }
    function selectStage(id) { state.stageId = id; save(); render(); }
    function setStage(field, value) {
        var s = stage(); if (!s) return;
        if (field === 'dueDays') { var n = parseInt(value, 10); s.dueDays = (value === '' || isNaN(n) || n < 0) ? null : n; }
        else if (field === 'checklist') s.checklist = String(value).split('\n').map(function (t) { return t.trim(); }).filter(Boolean);
        else s[field] = value;
        changed();
    }
    function setStart() { var w = wf(), s = stage(); if (w && s) { w.startStageId = s.id; changed(); } }
    function moveStage(dir) {
        var w = wf(), s = stage(); if (!w || !s) return;
        var i = w.stages.indexOf(s), j = i + dir;
        if (j < 0 || j >= w.stages.length) return;
        w.stages[i] = w.stages[j]; w.stages[j] = s;
        changed();
    }
    function deleteStage() {
        var w = wf(), s = stage(); if (!w || !s) return;
        var refs = w.stages.filter(function (x) { return x.next.some(function (n) { return n.to === s.id; }); }).length;
        if (!confirm('단계 "' + s.name + '"을(를) 삭제할까요?' + (refs ? '\n이 단계로 오는 화살표 ' + refs + '개도 함께 지워집니다.' : ''))) return;
        w.stages = w.stages.filter(function (x) { return x !== s; });
        w.stages.forEach(function (x) { x.next = x.next.filter(function (n) { return n.to !== s.id; }); });
        if (w.startStageId === s.id) w.startStageId = w.stages[0] ? w.stages[0].id : '';
        state.stageId = ''; fixSelection(); changed();
    }
    function addFormToStage(formId) { var s = stage(); if (!s || !formId) return; if (s.formIds.indexOf(formId) === -1) s.formIds.push(formId); changed(); }
    function removeFormFromStage(formId) { var s = stage(); if (!s) return; s.formIds = s.formIds.filter(function (x) { return x !== formId; }); changed(); }
    function addNext() {
        var w = wf(), s = stage(); if (!w || !s) return;
        var other = w.stages.filter(function (x) { return x !== s; })[0];
        s.next.push({ to: other ? other.id : s.id, label: '', when: null });
        changed();
    }
    function setNext(i, field, value) { var s = stage(); if (!s || !s.next[i]) return; s.next[i][field] = value; changed(); }
    function removeNext(i) { var s = stage(); if (!s) return; s.next.splice(i, 1); changed(); }

    /* ---------------- 서식 목록 ---------------- */
    function deleteForm(id) {
        var users = [];
        state.bundle.workflows.forEach(function (w) { w.stages.forEach(function (s) { if (s.formIds.indexOf(id) !== -1) users.push(w.name + ' › ' + s.name); }); });
        if (users.length) { alert('이 서식을 쓰는 단계가 있어 삭제할 수 없습니다:\n' + users.join('\n')); return; }
        var f = formById(id);
        if (!f || !confirm('서식 "' + f.title + '"을(를) 목록에서 삭제할까요?')) return;
        state.bundle.forms = state.bundle.forms.filter(function (x) { return x.id !== id; });
        if (state.previewFormId === id) state.previewFormId = '';
        changed();
    }
    function showForm(id) { state.previewFormId = id; renderFormLibrary(); renderPreview(); }

    /* ---------------- 서식 편집 (2026-12-01) ----------------
     * 편집기에서 고친 내용은 이 워크플로 파일에만 남는다(사건 관리 노트의 공통 서식은 그대로).
     * 고친 서식에는 editedAt 표시 → 공통 서식을 다시 불러올 때 덮어쓰기가 기본으로 꺼짐. */
    function stamp() { var d = new Date(), p = function (n) { return (n < 10 ? '0' : '') + n; }; return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()); }
    function addForm() {
        var cur = formById(state.previewFormId);
        var f = { id: WFCore.uid('wform'), sourceId: '', category: cur ? cur.category : '', title: '새 서식', content: '', editedAt: stamp() };
        state.bundle.forms.push(f);
        state.previewFormId = f.id;
        changed();
        var t = $('fmTitle'); if (t) { t.focus(); t.select(); }
    }
    function copyForm() {
        var f = formById(state.previewFormId); if (!f) return;
        var c = { id: WFCore.uid('wform'), sourceId: '', category: f.category, title: f.title + ' (복사)', content: f.content, editedAt: stamp() };
        state.bundle.forms.push(c);
        state.previewFormId = c.id;
        changed();
        toast('서식을 복사했습니다(공통 서식과는 연결 안 됨).');
    }
    function setForm(field, value) {
        var f = formById(state.previewFormId); if (!f || f[field] === value) return;
        f[field] = value;
        f.editedAt = stamp();
        changed();
    }
    /** 본문 입력 중 미리보기만 바로 갱신(저장은 칸을 벗어날 때) */
    function livePreview(text) {
        var f = formById(state.previewFormId), box = $('fmPreview'); if (!f || !box) return;
        var c = testCase();
        box.textContent = c ? WFCore.previewForm({ content: text }, c, state.test.db.template) : text;
    }
    function insertVar(code) {
        var ta = $('fmContent'), f = formById(state.previewFormId); if (!ta || !f) return;
        var a = ta.selectionStart, b = ta.selectionEnd, v = ta.value;
        if (typeof a !== 'number') { a = b = v.length; }
        var next = v.slice(0, a) + code + v.slice(b);
        setForm('content', next);
        var ta2 = $('fmContent');
        if (ta2) { ta2.focus(); ta2.selectionStart = ta2.selectionEnd = a + code.length; }
    }
    function varChips() {
        var caseVars = ['사건번호', '제목', '죄명', '범죄사실', '참고사항', '사건.접수단서'];
        var roles = DEFAULT_ROLES.slice(0, 5);
        if (state.test) {
            var t = state.test.db.template;
            roles = DBCore.roleOrder(t).filter(function (r) { return r !== 'case'; }).map(function (r) { var i = DBCore.roleInfo(t, r); return i ? i.label : ''; }).filter(Boolean);
        }
        var chip = function (code) { return '<button class="btn xs" onclick="UI.insertVar(' + q(code) + ')">' + esc(code) + '</button>'; };
        return caseVars.map(function (n) { return chip('{{' + n + '}}'); }).join(' ') + ' ' + roles.map(function (r) { return chip('{{' + r + '.이름}}'); }).join(' ')
            + ' ' + (roles[0] ? chip('{{#' + roles[0] + '}}{{순번}}. {{이름}}\n{{/' + roles[0] + '}}') : '');
    }

    /* ---------------- 조건 편집 (나무 모양, ADR-0004) ----------------
     * 조건 위치(where): 'wf' = 워크플로 추천 조건, 'n:<i>' = 현재 단계 i번째 화살표, 'lib:<id>' = 조건 부품.
     * 경로(path): 묶음 안 번호를 '.'로 이은 글자('' = 맨 위). { not: X } 는 그 자리의 '아님' 체크로 다룸.
     * 맨 위가 묶음이 아니면(파일에서 온 단일 조건·조건 부품 부르기) 고칠 때 { all:[그것] }(같은 뜻)으로 바꿈. */
    function condLib() { if (!Array.isArray(state.bundle.conditions)) state.bundle.conditions = []; return state.bundle.conditions; }
    function libById(id) { return condLib().filter(function (x) { return x.id === id; })[0] || null; }
    function condGet(where) {
        if (where === 'wf') { var w = wf(); return w ? w.appliesWhen : null; }
        if (where.indexOf('lib:') === 0) { var x = libById(where.slice(4)); return x ? x.cond : null; }
        var s = stage(), i = parseInt(where.slice(2), 10);
        return s && s.next[i] ? s.next[i].when : null;
    }
    function condSetRaw(where, c) {
        if (where === 'wf') { var w = wf(); if (w) w.appliesWhen = c; }
        else if (where.indexOf('lib:') === 0) { var x = libById(where.slice(4)); if (x) x.cond = c; }
        else { var s = stage(), i = parseInt(where.slice(2), 10); if (s && s.next[i]) s.next[i].when = c; }
    }
    function isGroup(x) { return !!x && typeof x === 'object' && (Array.isArray(x.all) || Array.isArray(x.any)); }
    function unNot(x) { return (x && typeof x === 'object' && x.not !== undefined && !isGroup(x) && !x.type) ? x.not : x; }
    function kids(g) { return g.all || g.any; }
    function rootGroup(where) {
        var c = condGet(where);
        if (c && !isGroup(c)) { c = { all: [c] }; condSetRaw(where, c); }
        return c;
    }
    function pathArr(p) { return p === '' ? [] : String(p).split('.').map(Number); }
    function groupAt(where, path) {
        var g = rootGroup(where), ps = pathArr(path);
        for (var i = 0; i < ps.length; i++) { if (!g) return null; g = unNot(kids(g)[ps[i]]); if (!isGroup(g)) return null; }
        return g;
    }
    function parentOf(where, path) { var ps = pathArr(path), idx = ps.pop(); return { g: groupAt(where, ps.join('.')), i: idx }; }
    function newLeaf(type) {
        switch (type) {
            case 'charge': return { type: 'charge', op: 'includes', value: '' };
            case 'status': return { type: 'status', op: 'eq', value: '' };
            case 'text': return { type: 'text', field: 'crimeFact', op: 'includes', value: '' };
            case 'field': return { type: 'field', role: '사건', field: '', op: 'eq', value: '' };
            case 'roleCount': return { type: 'roleCount', role: '피의자', op: 'gte', value: 1 };
            case 'suspectIdentified': return { type: 'suspectIdentified', roles: ['피의자', '피고소인'], value: true };
            case 'checklistDone': return { type: 'checklistDone', text: '', value: true };
            case 'daysSince': return { type: 'daysSince', field: 'createdAt', op: 'gte', value: 30 };
            case 'stageInserted': { var w = wf(); return { type: 'stageInserted', stageId: w && w.stages[0] ? w.stages[0].id : '', value: true }; }
            case 'ref': return { type: 'ref', id: condLib()[0] ? condLib()[0].id : '' };
            default: return { type: 'clue', op: 'eq', value: '' };
        }
    }
    function condRootMode(where, mode) {
        var c = condGet(where);
        if (mode === 'none') {
            if (c && !confirm('이 조건을 지울까요?')) { render(); return; }
            condSetRaw(where, null); changed(); return;
        }
        var o = {};
        if (!c) o[mode] = [newLeaf('clue')];
        else if (!isGroup(c)) o[mode] = [c];
        else o[mode] = kids(c);
        condSetRaw(where, o); changed();
    }
    function condGroupMode(where, path, mode) {
        if (path === '') { condRootMode(where, mode); return; }
        var p = parentOf(where, path); if (!p.g) return;
        var cur = kids(p.g)[p.i], g = unNot(cur), o = {};
        if (!isGroup(g)) return;
        o[mode] = kids(g);
        kids(p.g)[p.i] = g !== cur ? { not: o } : o;
        changed();
    }
    function condAdd(where, path, kind) {
        var g = path === '' && !condGet(where) ? null : groupAt(where, path);
        if (!g) { if (path !== '') return; g = { all: [] }; condSetRaw(where, g); }
        kids(g).push(kind === 'group' ? { all: [newLeaf('clue')] } : kind === 'ref' ? newLeaf('ref') : newLeaf('clue'));
        changed();
    }
    function condRemove(where, path) {
        var p = parentOf(where, path); if (!p.g) return;
        kids(p.g).splice(p.i, 1);
        if (pathArr(path).length === 1 && !kids(p.g).length) condSetRaw(where, null);
        changed();
    }
    function condNeg(where, path, on) {
        var p = parentOf(where, path); if (!p.g) return;
        var inner = unNot(kids(p.g)[p.i]);
        kids(p.g)[p.i] = on ? { not: inner } : inner;
        changed();
    }
    function condLeaf(where, path, field, value) {
        var p = parentOf(where, path); if (!p.g) return;
        var cur = kids(p.g)[p.i], L = unNot(cur), neg = L !== cur;
        if (field === 'type') L = newLeaf(value);
        else if (field === 'value' && (L.type === 'roleCount' || L.type === 'daysSince')) { var n = parseInt(value, 10); L.value = isNaN(n) || n < 0 ? 0 : n; }
        else if (field === 'bool') L.value = value === 'true';
        else if (field === 'roles') L.roles = String(value).split(/[,·\s]+/).filter(Boolean);
        else if (field === 'dateField') L.field = value === 'field' ? '사건.' : value;
        else if (field === 'dateFieldName') L.field = '사건.' + String(value).trim();
        else L[field] = value;
        kids(p.g)[p.i] = neg ? { not: L } : L;
        changed();
    }
    /** 이 자리(또는 전체)를 조건 부품으로 저장하고, 그 자리는 부품을 부르게 바꿈(연결) */
    function condSaveAsPart(where, path) {
        var node, p = null;
        if (path === '') node = condGet(where);
        else { p = parentOf(where, path); node = p.g ? kids(p.g)[p.i] : null; }
        if (!node) return;
        var name = prompt('조건 부품 이름 (예: 피의자 특정됨)', '');
        if (!name || !name.trim()) return;
        var item = { id: WFCore.uid('cond'), name: name.trim(), memo: '', cond: JSON.parse(JSON.stringify(node)) };
        condLib().push(item);
        var ref = { type: 'ref', id: item.id };
        if (path === '') condSetRaw(where, ref); else kids(p.g)[p.i] = ref;
        state.libId = item.id;
        changed();
        toast('조건 부품 "' + item.name + '"으로 저장했습니다. 이 자리는 그 부품을 부릅니다(부품을 고치면 함께 바뀜).');
    }
    function stageNameAny(id) {
        var name = '';
        state.bundle.workflows.concat(state.bundle.parts || []).forEach(function (w) { w.stages.forEach(function (s) { if (s.id === id) name = s.name; }); });
        return name;
    }
    function describe(c) { return WFCore.describeCondition(c, condLib(), stageNameAny); }

    var TYPE_LABEL = { clue: '접수단서', charge: '죄명', status: '상태', text: '사건 글자 칸', field: '필드 값', roleCount: '관계인 인원', suspectIdentified: '피의자 특정',
                       checklistDone: '할 일 완료', daysSince: '날짜 경과', stageInserted: '단계 항목 넣음', ref: '🧩 조건 부품' };

    function roleNames() {
        var names = DEFAULT_ROLES.slice();
        if (state.test) {
            var t = state.test.db.template;
            DBCore.roleOrder(t).forEach(function (r) { var info = DBCore.roleInfo(t, r); if (r !== 'case' && info && names.indexOf(info.label) === -1) names.push(info.label); });
        }
        return names;
    }
    function fieldNames() {
        var names = ['이름', '주민번호', '연락처', '주소', '피해금액', '피해금액합계', '일시', '접수단서'];
        if (state.test) {
            var t = state.test.db.template;
            Object.keys(t.personRoleFields || {}).forEach(function (r) { (t.personRoleFields[r] || []).forEach(function (f) { if (f.name && names.indexOf(f.name) === -1) names.push(f.name); }); });
        }
        return names;
    }
    function checklistTexts() {
        var all = [];
        state.bundle.workflows.forEach(function (w) { w.stages.forEach(function (s) { s.checklist.forEach(function (t) { if (all.indexOf(t) === -1) all.push(t); }); }); });
        return all;
    }
    function sel(options, value, handler, cls) {
        return '<select' + (cls ? ' class="' + cls + '"' : '') + ' onchange="' + handler + '">' + options.map(function (o) {
            return '<option value="' + esc(o[0]) + '"' + (String(o[0]) === String(value) ? ' selected' : '') + '>' + esc(o[1]) + '</option>';
        }).join('') + '</select>';
    }
    function renderCond(where) {
        var c = condGet(where), W = q(where);
        if (!c) return '<div class="cond">' + sel([['none', '조건 없음'], ['all', '모두 만족'], ['any', '하나라도 만족']], 'none', 'UI.condRootMode(' + W + ', this.value)') + '</div>';
        return '<div class="cond">' + renderGroup(where, isGroup(c) ? c : { all: [c] }, '', true) + '<div class="cond-text">' + esc(describe(c)) + '</div></div>';
    }
    function renderGroup(where, g, path, root) {
        var W = q(where), P = q(path), isLib = where.indexOf('lib:') === 0;
        var modes = [['all', '모두 만족'], ['any', '하나라도 만족']];
        var h = '<div class="cond-group' + (root ? ' root' : '') + '">' + sel(root ? [['none', '조건 없음']].concat(modes) : modes, g.all ? 'all' : 'any', 'UI.condGroupMode(' + W + ', ' + P + ', this.value)');
        kids(g).forEach(function (child, i) {
            var cp = path === '' ? String(i) : path + '.' + i, CP = q(cp), inner = unNot(child);
            h += '<div class="cond-row"><label class="neg"><input type="checkbox"' + (inner !== child ? ' checked' : '') + ' onchange="UI.condNeg(' + W + ', ' + CP + ', this.checked)">아님</label>'
                + (isGroup(inner) ? renderGroup(where, inner, cp, false) : renderLeaf(where, inner, cp))
                + '<span class="cond-acts"><button class="btn xs ghost" title="이 조건을 이름 붙여 조건 부품으로 저장(다른 곳에서 다시 씀)" onclick="UI.condSaveAsPart(' + W + ', ' + CP + ')">🧩</button>'
                + '<button class="btn xs ghost" title="삭제" onclick="UI.condRemove(' + W + ', ' + CP + ')">✕</button></span></div>';
        });
        h += '<div class="cond-add"><button class="btn xs" onclick="UI.condAdd(' + W + ', ' + P + ', \'leaf\')">+ 조건</button> '
            + '<button class="btn xs" onclick="UI.condAdd(' + W + ', ' + P + ', \'group\')" title="안에 묶음(그리고/또는)을 하나 더">+ 묶음</button>'
            + (condLib().length ? ' <button class="btn xs" onclick="UI.condAdd(' + W + ', ' + P + ', \'ref\')">+ 🧩 조건 부품</button>' : '')
            + (root && !isLib ? ' <button class="btn xs ghost" onclick="UI.condSaveAsPart(' + W + ', \'\')" title="이 조건 전체를 조건 부품으로 저장">🧩 전체 저장</button>' : '')
            + '</div></div>';
        return h;
    }
    function renderLeaf(where, L, path) {
        var W = q(where), CP = q(path);
        var h = function (field) { return 'UI.condLeaf(' + W + ', ' + CP + ', ' + q(field) + ', this.value)'; };
        var out = sel(Object.keys(TYPE_LABEL).map(function (k) { return [k, TYPE_LABEL[k]]; }), L.type, h('type'));
        var opSel = function () { return sel(WFCore.COMPARE_OPS.map(function (k) { return [k, WFCore.OPS[k]]; }), L.op, h('op')); };
        var valIn = function (list, ph, cls) {
            if (L.op === 'empty' || L.op === 'notEmpty') return '';
            return '<input' + (list ? ' list="' + list + '"' : '') + (cls ? ' class="' + cls + '"' : '') + ' value="' + esc(L.value) + '" placeholder="' + esc(L.op === 'in' ? '여러 값은 쉼표로 (예: 고소, 고발)' : ph) + '" onchange="' + h('value') + '">';
        };
        switch (L.type) {
            case 'clue': out += opSel() + valIn('dlClues', '고소'); break;
            case 'charge': out += opSel() + valIn('', '사기'); break;
            case 'status': out += opSel() + valIn('dlStatus', '수사중'); break;
            case 'text': out += sel(Object.keys(WFCore.TEXT_FIELDS).map(function (k) { return [k, WFCore.TEXT_FIELDS[k]]; }), L.field, h('field')) + opSel() + valIn('', '보이스피싱', 'w12'); break;
            case 'field':
                out += '<input list="dlRolesAll" class="w7" value="' + esc(L.role) + '" title="사건(사건공통) 또는 분류 이름" onchange="' + h('role') + '">.'
                    + '<input list="dlFieldNames" class="w7" value="' + esc(L.field) + '" placeholder="필드 이름" onchange="' + h('field') + '">' + opSel() + valIn('', '1000만'); break;
            case 'roleCount':
                out += '<input list="dlRoles" class="w7" value="' + esc(L.role) + '" onchange="' + h('role') + '">'
                    + '<input type="number" min="0" class="w4" value="' + esc(L.value) + '" onchange="' + h('value') + '">명'
                    + sel([['gte', '이상'], ['eq', '같음'], ['lte', '이하']], L.op, h('op')); break;
            case 'suspectIdentified':
                out += '<input class="w12" title="분류 이름(쉼표로 구분)" value="' + esc((L.roles || []).join(', ')) + '" onchange="' + h('roles') + '">'
                    + sel([['true', '특정됨'], ['false', '특정 안 됨']], String(L.value !== false), h('bool')); break;
            case 'checklistDone':
                out += '<input list="dlChecklist" class="w12" value="' + esc(L.text) + '" placeholder="할 일 문구" onchange="' + h('text') + '">'
                    + sel([['true', '완료'], ['false', '미완료']], String(L.value !== false), h('bool')); break;
            case 'daysSince': {
                var isField = String(L.field || '').indexOf('사건.') === 0;
                out += sel([['createdAt', '사건 생성일'], ['updatedAt', '마지막 수정일'], ['field', '사건공통 필드…']], isField ? 'field' : L.field, h('dateField'))
                    + (isField ? '<input list="dlFieldNames" class="w7" value="' + esc(L.field.slice(3)) + '" placeholder="일시" onchange="' + h('dateFieldName') + '">' : '')
                    + '로부터 <input type="number" min="0" class="w4" value="' + esc(L.value) + '" onchange="' + h('value') + '">일'
                    + sel([['gte', '이상 지남'], ['lte', '이내']], L.op, h('op')); break;
            }
            case 'stageInserted': {
                var lib = where.indexOf('lib:') === 0, opts = [];
                state.bundle.workflows.forEach(function (w) {
                    if (!lib && w.id !== state.wfId) return;
                    w.stages.forEach(function (s) { opts.push([s.id, (lib ? w.name + ' › ' : '') + (s.name || '(이름 없음)')]); });
                });
                if (L.stageId && !opts.some(function (o) { return o[0] === L.stageId; })) opts.unshift([L.stageId, stageNameAny(L.stageId) || '(없는 단계)']);
                out += sel(opts.length ? opts : [['', '(단계 없음)']], L.stageId, h('stageId')) + sel([['true', '항목을 넣었음'], ['false', '안 넣었음']], String(L.value !== false), h('bool')); break;
            }
            case 'ref': {
                var lopts = condLib().map(function (x) { return [x.id, x.name]; });
                if (!libById(L.id)) lopts.unshift([L.id, '(없는 조건 부품)']);
                out += sel(lopts, L.id, h('id')) + (libById(L.id) ? ' <a href="javascript:void 0" onclick="UI.selectLib(' + q(L.id) + ')" title="조건 부품 고치기(쓰는 곳 전부 바뀜)">고치기</a>' : ''); break;
            }
        }
        return '<span class="cond-leaf">' + out + '</span>';
    }

    /* ---------------- 조건 부품 보관함 ---------------- */
    function addLib() {
        var item = { id: WFCore.uid('cond'), name: '새 조건 부품', memo: '', cond: null };
        condLib().push(item); state.libId = item.id; changed();
    }
    function selectLib(id) { state.libId = state.libId === id ? '' : id; render(); var el = $('libCard'); if (el && state.libId) el.scrollIntoView({ block: 'nearest' }); }
    function setLib(field, value) { var x = libById(state.libId); if (!x) return; x[field] = value; changed(); }
    function deleteLib(id) {
        var users = WFCore.conditionUsers(state.bundle, id);
        if (users.length) { alert('이 조건 부품을 쓰는 곳이 있어 지울 수 없습니다:\n' + users.join('\n')); return; }
        var x = libById(id); if (!x || !confirm('조건 부품 "' + x.name + '"을(를) 지울까요?')) return;
        state.bundle.conditions = condLib().filter(function (y) { return y.id !== id; });
        if (state.libId === id) state.libId = '';
        changed();
    }
    function renderLibCard() {
        var html = condLib().map(function (x) {
            var n = WFCore.conditionUsers(state.bundle, x.id).length;
            return '<div class="lib-item' + (x.id === state.libId ? ' active' : '') + '"><a href="javascript:void 0" onclick="UI.selectLib(' + q(x.id) + ')">🧩 ' + esc(x.name) + '</a>'
                + ' <span class="muted">' + esc(describe(x.cond)) + ' · 쓰는 곳 ' + n + '</span> <button class="btn xs ghost" onclick="UI.deleteLib(' + q(x.id) + ')">✕</button></div>';
        }).join('') || '<div class="muted">자주 쓰는 조건을 이름 붙여 두는 곳입니다. 조건 옆 🧩 버튼이나 [+ 조건 부품]으로 만듭니다. 부품을 고치면 그 부품을 부르는 곳 전부에 반영됩니다.</div>';
        var x = libById(state.libId);
        if (x) {
            html += '<div class="lib-edit"><div class="row"><label>이름</label><input class="grow" value="' + esc(x.name) + '" onchange="UI.setLib(\'name\', this.value)"></div>'
                + '<div class="row"><label>메모</label><input class="grow" value="' + esc(x.memo) + '" onchange="UI.setLib(\'memo\', this.value)"></div>'
                + '<div class="row top"><label>조건</label><div class="grow">' + renderCond('lib:' + x.id) + '</div></div>'
                + '<div class="muted">쓰는 곳: ' + esc(WFCore.conditionUsers(state.bundle, x.id).join(', ') || '없음') + '</div></div>';
        }
        $('libBody').innerHTML = html;
    }

    /* ---------------- 단계 부품 (복사 방식, ADR-0004) ---------------- */
    function parts() { if (!Array.isArray(state.bundle.parts)) state.bundle.parts = []; return state.bundle.parts; }
    function partById(id) { return parts().filter(function (x) { return x.id === id; })[0] || null; }
    function togglePartSel(id, on) { if (on) state.partSel[id] = true; else delete state.partSel[id]; renderWorkflowEditor(); }
    function savePart(all) {
        var w = wf(); if (!w) return;
        var ids = all ? w.stages.map(function (s) { return s.id; }) : w.stages.filter(function (s) { return state.partSel[s.id]; }).map(function (s) { return s.id; });
        if (!ids.length) { toast('부품으로 만들 단계를 체크하세요.', 'err'); return; }
        var name = prompt('부품 이름 (같은 이름이 있으면 덮어씀)', all ? w.name : '');
        if (!name || !name.trim()) return;
        name = name.trim();
        var old = parts().filter(function (x) { return x.name === name; })[0];
        if (old && !confirm('부품 "' + name + '"이(가) 이미 있습니다. 덮어쓸까요?\n(이 부품을 넣어 둔 워크플로에는 [다시 맞추기] 표시가 뜹니다)')) return;
        var p = WFCore.makePart(w, ids, { name: name, id: old ? old.id : undefined, memo: old ? old.memo : '', rev: old ? old.rev + 1 : 1, now: stamp() });
        if (old) state.bundle.parts = parts().map(function (x) { return x.id === old.id ? p : x; }); else parts().push(p);
        state.partSel = {};
        changed();
        toast('부품 "' + name + '" 저장(단계 ' + p.stages.length + '개).');
    }
    function renamePart(id) { var p = partById(id); if (!p) return; var n = prompt('부품 이름', p.name); if (n && n.trim()) { p.name = n.trim(); changed(); } }
    function deletePart(id) {
        var p = partById(id); if (!p || !confirm('부품 "' + p.name + '"을(를) 지울까요?\n(이미 넣은 단계는 그대로 남습니다)')) return;
        state.bundle.parts = parts().filter(function (x) { return x.id !== id; });
        changed();
    }
    function openInsertPart(id) {
        var w = wf(), p = partById(id);
        if (!w) { toast('먼저 부품을 넣을 워크플로를 고르세요.', 'err'); return; }
        if (!p) return;
        state.insertPartId = id;
        var s = stage(), start = p.stages.filter(function (x) { return x.id === p.startStageId; })[0];
        var targets = [['', '(끝으로 둠)']].concat(w.stages.map(function (x) { return [x.id, x.name || '(이름 없음)']; }));
        var html = '<p><b>🧩 ' + esc(p.name) + '</b> — 단계 ' + p.stages.length + '개: ' + esc(p.stages.map(function (x) { return x.name; }).join(' → ')) + '</p>'
            + '<p class="muted">복사해서 넣습니다. 넣은 뒤엔 보통 단계처럼 고칠 수 있고, 부품 원본이 바뀌면 [다시 맞추기]로 맞출 수 있습니다.</p>';
        html += s ? '<label class="row"><input type="checkbox" id="ipFrom" checked> 지금 고른 단계 <b>' + esc(s.name) + '</b> → 부품 시작 <b>' + esc(start ? start.name : '') + '</b> 화살표</label>'
            : '<p class="muted">고른 단계가 없어 시작 화살표는 만들지 않습니다.</p>';
        var ends = WFCore.partEnds(p);
        if (ends.length) {
            html += '<h4>부품 끝 단계에서 이어질 단계</h4>' + ends.map(function (e) {
                return '<div class="row"><label style="min-width:8rem">' + esc(e.name) + ' →</label>' + sel(targets, '', '', 'ipEnd" data-origin="' + esc(e.id)) + '</div>';
            }).join('');
        }
        $('partBody').innerHTML = html;
        $('partModal').classList.add('open');
    }
    function doInsertPart() {
        var w = wf(), s = stage(); if (!w || !state.insertPartId) return;
        var links = {};
        Array.prototype.slice.call(document.querySelectorAll('#partBody select.ipEnd')).forEach(function (el) { if (el.value) links[el.getAttribute('data-origin')] = el.value; });
        var from = $('ipFrom');
        var r = WFCore.insertPart(state.bundle, w.id, state.insertPartId, { fromStageId: from && from.checked && s ? s.id : '', endLinks: links });
        state.bundle = r.bundle;
        state.stageId = r.startStageId;
        closeModal('partModal');
        changed();
        toast('부품을 넣었습니다(단계 ' + r.stageIds.length + '개).');
    }
    function resyncPart(instanceId) {
        var w = wf(); if (!w) return;
        if (!confirm('이 부품 묶음의 단계를 부품 원본에 맞춥니다.\n· 단계 내용(서식·할 일·기한·상태 제안)과 부품 안쪽 화살표는 원본대로 바뀝니다.\n· 바깥으로 이어진 화살표는 그대로 둡니다.\n· 원본에서 빠진 단계는 지워집니다.\n계속할까요?')) return;
        state.bundle = WFCore.resyncPartInstance(state.bundle, w.id, instanceId);
        changed();
        toast('부품 원본에 맞췄습니다.');
    }
    function importPartsFile(input) {
        readFile(input, function (parsed, name) {
            if (!parsed || !Array.isArray(parsed.workflows)) throw new Error('워크플로 파일이 아닙니다(' + name + ').');
            var other = WFCore.normalizeBundle(parsed);
            if (!other.parts.length) throw new Error('이 파일에는 부품이 없습니다(' + name + ').');
            state.pendingParts = other;
            $('partBody').innerHTML = '<p>가져올 부품을 고르세요. 부품이 쓰는 서식·조건 부품도 함께 가져옵니다(같은 것은 다시 안 넣음).</p>'
                + other.parts.map(function (p) { return '<label class="row"><input type="checkbox" class="ipImport" value="' + esc(p.id) + '" checked> 🧩 <b>' + esc(p.name) + '</b> <span class="muted">단계 ' + p.stages.length + ' · ' + esc(p.updatedAt) + '</span></label>'; }).join('');
            state.insertPartId = '';
            $('partModal').classList.add('open');
        });
    }
    function partModalOk() {
        if (state.insertPartId) { doInsertPart(); return; }
        if (!state.pendingParts) { closeModal('partModal'); return; }
        var ids = Array.prototype.slice.call(document.querySelectorAll('#partBody .ipImport:checked')).map(function (el) { return el.value; });
        var r = WFCore.importParts(state.bundle, state.pendingParts, ids);
        state.bundle = r.bundle; state.pendingParts = null;
        closeModal('partModal');
        changed();
        toast('가져옴: 부품 ' + r.parts + ' · 서식 ' + r.forms + ' · 조건 부품 ' + r.conditions);
    }
    function renderPartsCard() {
        $('partsBody').innerHTML = parts().map(function (p) {
            return '<div class="lib-item">🧩 <b>' + esc(p.name) + '</b> <span class="muted">단계 ' + p.stages.length + ' · rev ' + p.rev + ' · ' + esc(p.updatedAt) + '</span> '
                + '<button class="btn xs" onclick="UI.openInsertPart(' + q(p.id) + ')" title="지금 워크플로에 복사해 넣기">넣기</button> '
                + '<button class="btn xs ghost" onclick="UI.renamePart(' + q(p.id) + ')">이름</button><button class="btn xs ghost" onclick="UI.deletePart(' + q(p.id) + ')">✕</button>'
                + '<div class="muted" style="padding-left:1.2rem">' + esc(p.stages.map(function (s) { return s.name; }).join(' → ')) + '</div></div>';
        }).join('') || '<div class="muted">워크플로 단계 목록에서 단계를 체크하고 [🧩 고른 단계를 부품으로], 또는 [🧩 전체를 부품으로]로 만듭니다. 다른 워크플로에 [넣기]로 복사해 씁니다.</div>';
    }

    /* ---------------- 그리기 ---------------- */
    function render() {
        fixSelection();
        $('dirtyMark').textContent = state.dirty ? '● 내보내지 않은 변경' : '';
        $('formCount').textContent = state.bundle.forms.length;
        renderDatalists();
        renderWorkflowList();
        renderWorkflowEditor();
        renderStageEditor();
        renderFormLibrary();
        renderLibCard();
        renderPartsCard();
        renderFlow();
        renderProblems();
        renderTest();
        renderPreview();
    }
    function renderDatalists() {
        var opt = function (list) { return list.map(function (v) { return '<option value="' + esc(v) + '">'; }).join(''); };
        $('dlClues').innerHTML = opt(CLUES);
        $('dlRoles').innerHTML = opt(roleNames());
        $('dlChecklist').innerHTML = opt(checklistTexts());
        $('dlRolesAll').innerHTML = opt(['사건'].concat(roleNames()));
        $('dlFieldNames').innerHTML = opt(fieldNames());
        var statuses = state.test ? state.test.db.template.statusOptions.map(function (s) { return s.value; })
            : DBCore.normalizeTemplate({}).statusOptions.map(function (s) { return s.value; });
        $('dlStatus').innerHTML = opt(statuses);
    }
    function renderWorkflowList() {
        var html = state.bundle.workflows.map(function (w) {
            return '<button class="wf-item' + (w.id === state.wfId ? ' active' : '') + '" onclick="UI.selectWorkflow(' + q(w.id) + ')">'
                + esc(w.name) + ' <span class="muted">· ' + w.stages.length + '단계 · rev ' + w.rev + '</span></button>';
        }).join('');
        $('wfList').innerHTML = html || '<div class="muted">워크플로가 없습니다. [+ 워크플로]로 만드세요.</div>';
    }
    function renderWorkflowEditor() {
        var w = wf(), box = $('wfEditor');
        if (!w) { box.innerHTML = ''; return; }
        box.innerHTML =
            '<div class="row"><label>이름</label><input class="grow" value="' + esc(w.name) + '" onchange="UI.setWf(\'name\', this.value)"></div>'
            + '<div class="row"><label>메모</label><input class="grow" value="' + esc(w.memo) + '" placeholder="이 워크플로의 용도" onchange="UI.setWf(\'memo\', this.value)"></div>'
            + '<div class="row top"><label>추천할 사건</label><div class="grow">' + renderCond('wf') + '</div></div>'
            + '<div class="row"><span class="grow"></span><button class="btn sm" onclick="UI.copyWorkflow()">⧉ 복사</button> <button class="btn sm danger" onclick="UI.deleteWorkflow()">🗑 삭제</button></div>'
            + '<h3>단계 <button class="btn sm" onclick="UI.addStage()" title="새 단계를 만들고, 지금 고른 단계에서 화살표로 잇습니다">+ 단계</button></h3>'
            + '<div class="stage-list">' + w.stages.map(function (s) {
                return '<div class="stage-line"><input type="checkbox" title="부품으로 만들 단계 고르기"' + (state.partSel[s.id] ? ' checked' : '') + ' onchange="UI.togglePartSel(' + q(s.id) + ', this.checked)">'
                    + '<button class="stage-item' + (s.id === state.stageId ? ' active' : '') + '" onclick="UI.selectStage(' + q(s.id) + ')">'
                    + (s.id === w.startStageId ? '🚩 ' : '') + (s.fromPart ? '🧩 ' : '') + esc(s.name || '(이름 없음)')
                    + ' <span class="muted">서식 ' + s.formIds.length + ' · 할 일 ' + s.checklist.length + ' · 화살표 ' + s.next.length + '</span></button></div>';
            }).join('') + '</div>'
            + '<div class="row"><button class="btn sm" onclick="UI.savePart(false)">🧩 고른 단계를 부품으로 (' + Object.keys(state.partSel).filter(function (id) { return w.stages.some(function (s) { return s.id === id; }); }).length + ')</button>'
            + ' <button class="btn sm" onclick="UI.savePart(true)">🧩 전체를 부품으로</button></div>';
    }
    function partLine(w, s) {
        if (!s.fromPart) return '';
        var inst = WFCore.partInstances(state.bundle, w.id).filter(function (x) { return x.instanceId === s.fromPart.instanceId; })[0];
        if (!inst) return '';
        return '<div class="part-line">🧩 부품 <b>' + esc(inst.partName) + '</b>에서 복사해 넣은 단계(묶음 ' + inst.stageIds.length + '개)'
            + (inst.partMissing ? ' <span class="muted">— 부품이 지워짐</span>'
               : inst.outdated ? ' <span class="warn-text">— 부품 원본이 바뀜</span> <button class="btn xs" onclick="UI.resyncPart(' + q(inst.instanceId) + ')">🔄 다시 맞추기</button>'
               : ' <span class="muted">— 원본과 같음</span>') + '</div>';
    }
    function renderStageEditor() {
        var w = wf(), s = stage(), box = $('stageEditor');
        if (!w || !s) { box.innerHTML = ''; return; }
        var formOpts = [['', '+ 서식 추가…']].concat(state.bundle.forms.filter(function (f) { return s.formIds.indexOf(f.id) === -1; })
            .map(function (f) { return [f.id, (f.category ? '[' + f.category + '] ' : '') + f.title]; }));
        var html = '<h3>단계: ' + esc(s.name || '(이름 없음)') + (s.id === w.startStageId ? ' <span class="pill">🚩 시작</span>' : ' <button class="btn sm" onclick="UI.setStart()">🚩 시작 단계로</button>')
            + ' <button class="btn sm ghost" onclick="UI.moveStage(-1)" title="목록에서 위로">▲</button><button class="btn sm ghost" onclick="UI.moveStage(1)" title="목록에서 아래로">▼</button>'
            + ' <button class="btn sm danger" onclick="UI.deleteStage()">🗑</button></h3>'
            + partLine(w, s)
            + '<div class="row"><label>이름</label><input class="grow" value="' + esc(s.name) + '" onchange="UI.setStage(\'name\', this.value)"></div>'
            + '<div class="row"><label>메모</label><input class="grow" value="' + esc(s.memo) + '" placeholder="이 단계에서 할 일 설명" onchange="UI.setStage(\'memo\', this.value)"></div>'
            + '<div class="row top"><label>서식</label><div class="grow">'
            + s.formIds.map(function (id) {
                var f = formById(id);
                return '<span class="chip' + (f ? '' : ' bad') + '"><a href="javascript:void 0" onclick="UI.showForm(' + q(id) + ')">' + esc(f ? f.title : '(없는 서식 ' + id + ')') + '</a> <button class="x" onclick="UI.removeFormFromStage(' + q(id) + ')">✕</button></span>';
            }).join('')
            + (state.bundle.forms.length ? sel(formOpts, '', 'UI.addFormToStage(this.value)') : '<span class="muted">먼저 [📚 공통 서식 불러오기]</span>')
            + '</div></div>'
            + '<div class="row top"><label>할 일</label><textarea class="grow" rows="3" placeholder="한 줄에 하나씩" onchange="UI.setStage(\'checklist\', this.value)">' + esc(s.checklist.join('\n')) + '</textarea></div>'
            + '<div class="row"><label>기한</label><input type="number" min="0" class="w5" value="' + (s.dueDays === null ? '' : s.dueDays) + '" placeholder="없음" onchange="UI.setStage(\'dueDays\', this.value)"> 일 (넣은 날부터)'
            + '<label class="ml">상태 제안</label><input list="dlStatus" value="' + esc(s.suggestStatus) + '" placeholder="없음" onchange="UI.setStage(\'suggestStatus\', this.value)"></div>'
            + '<h4>다음 단계(화살표) <button class="btn sm" onclick="UI.addNext()">+ 화살표</button></h4>';
        var stageOpts = w.stages.map(function (x) { return [x.id, x.name || '(이름 없음)']; });
        html += s.next.map(function (n, i) {
            var target = w.stages.filter(function (x) { return x.id === n.to; })[0];
            return '<div class="next' + (target ? '' : ' bad') + '"><div class="row">→ ' + sel(target ? stageOpts : [[n.to, '(없는 단계)']].concat(stageOpts), n.to, 'UI.setNext(' + i + ', \'to\', this.value)')
                + '<input class="grow" value="' + esc(n.label) + '" placeholder="화살표 이름 (예: 피의자 특정됨)" onchange="UI.setNext(' + i + ', \'label\', this.value)">'
                + '<button class="btn sm ghost" onclick="UI.removeNext(' + i + ')">✕</button></div>'
                + '<div class="row top"><label>추천 조건</label><div class="grow">' + renderCond('n:' + i) + '</div></div></div>';
        }).join('') || '<div class="muted">마지막 단계입니다(화살표 없음).</div>';
        box.innerHTML = html;
    }
    function renderFormLibrary() {
        var used = {};
        state.bundle.workflows.forEach(function (w) { w.stages.forEach(function (s) { s.formIds.forEach(function (id) { used[id] = (used[id] || 0) + 1; }); }); });
        var groups = {};
        state.bundle.forms.forEach(function (f) { var k = f.category || '(분류 없음)'; (groups[k] = groups[k] || []).push(f); });
        $('formLib').innerHTML = Object.keys(groups).map(function (k) {
            return '<div class="lib-group">' + esc(k) + '</div>' + groups[k].map(function (f) {
                return '<div class="lib-item' + (f.id === state.previewFormId ? ' active' : '') + '"><a href="javascript:void 0" onclick="UI.showForm(' + q(f.id) + ')">' + esc(f.title || '(제목 없음)') + '</a>'
                    + (f.editedAt ? ' <span class="muted" title="이 편집기에서 고침 ' + esc(f.editedAt) + '">✏️</span>' : '')
                    + ' <span class="muted">' + (used[f.id] ? '단계 ' + used[f.id] : '안 씀') + '</span>'
                    + (stage() && stage().formIds.indexOf(f.id) === -1 ? ' <button class="btn xs" onclick="UI.addFormToStage(' + q(f.id) + ')" title="지금 고른 단계에 추가">+단계</button>' : '')
                    + ' <button class="btn xs ghost" onclick="UI.deleteForm(' + q(f.id) + ')" title="목록에서 삭제">✕</button></div>';
            }).join('');
        }).join('') || '<div class="muted">서식이 없습니다. 사건 관리 노트의 [📚 공통 서식 보관함만 내보내기] 파일을 불러오거나 [+ 새 서식]으로 만드세요.</div>';
    }
    function renderProblems() {
        var p = WFCore.validateBundle(state.bundle);
        $('problems').innerHTML = p.length ? p.map(function (x) {
            return '<div class="prob ' + x.level + '">' + (x.level === 'error' ? '❌ ' : '⚠️ ') + esc(x.msg) + '</div>';
        }).join('') : '<div class="muted">✅ 문제 없음</div>';
    }

    /* 흐름도: 배치는 WFCore.layoutGraph(case-note 🧭 팝업과 공용), 여기서는 그리기만 */
    function renderFlow() {
        var w = wf(), box = $('flow');
        if (!w || !w.stages.length) { box.innerHTML = '<div class="muted">단계가 없습니다.</div>'; return; }
        var L = WFCore.layoutGraph(w), P = L.nodes;
        var rec = {};
        if (state.test && state.stageId) {
            WFCore.nextOptions(w, state.stageId, testCase(), state.test.db.template, condLib()).forEach(function (o) { if (o.recommended) rec[o.to] = true; });
        }
        var edges = '', labels = '', nodes = '';
        L.edges.forEach(function (e) {
            var hot = e.from === state.stageId && rec[e.to];
            edges += '<path d="' + e.d + '" class="edge' + (hot ? ' hot' : '') + (e.when ? ' cond' : '') + '" marker-end="url(#' + (hot ? 'arrHot' : 'arr') + ')"/>';
            var text = e.label || (e.when ? describe(e.when) : '');
            if (text) labels += '<text x="' + e.lx + '" y="' + e.ly + '" class="elabel' + (hot ? ' hot' : '') + '">' + esc(text.length > 18 ? text.slice(0, 17) + '…' : text) + '</text>';
        });
        w.stages.forEach(function (s) {
            var p = P[s.id], cls = 'node' + (s.id === state.stageId ? ' sel' : '') + (rec[s.id] ? ' rec' : '') + (s.id === w.startStageId ? ' start' : '');
            nodes += '<g class="' + cls + '" onclick="UI.selectStage(' + q(s.id) + ')"><rect x="' + p.x + '" y="' + p.y + '" width="' + p.w + '" height="' + p.h + '" rx="9"/>'
                + '<text x="' + (p.x + p.w / 2) + '" y="' + (p.y + 19) + '" class="ntitle">' + esc((s.id === w.startStageId ? '🚩 ' : '') + (s.name.length > 12 ? s.name.slice(0, 11) + '…' : (s.name || '(이름 없음)'))) + '</text>'
                + '<text x="' + (p.x + p.w / 2) + '" y="' + (p.y + 36) + '" class="nsub">서식 ' + s.formIds.length + ' · 할 일 ' + s.checklist.length + (s.dueDays !== null ? ' · ' + s.dueDays + '일' : '') + '</text></g>';
        });
        var W = L.width + 80;
        box.innerHTML = '<svg width="' + W + '" height="' + L.height + '" viewBox="0 0 ' + W + ' ' + L.height + '">'
            + '<defs><marker id="arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="#94a3b8"/></marker>'
            + '<marker id="arrHot" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="#ea580c"/></marker></defs>'
            + edges + nodes + labels + '</svg>';
    }

    /* ---------------- 시험 실행 ---------------- */
    function loadTest(input) {
        readFile(input, function (parsed) {
            if (!parsed || !Array.isArray(parsed.cases)) throw new Error('사건이 들어 있는 사건 관리 노트 JSON 이 아닙니다.');
            var db = DBCore.applyShareJson(DBCore.normalizeDB({}), parsed, 'replace', {}).db;
            if (!db.cases.length) throw new Error('사건이 0건입니다.');
            state.test = { db: db, caseId: db.cases[0].id };
            render();
            toast('시험 사건 ' + db.cases.length + '건을 불러왔습니다(이 편집기 안에서만, 저장 안 함).');
        });
    }
    function testCase() { return state.test ? (state.test.db.cases.filter(function (c) { return c.id === state.test.caseId; })[0] || null) : null; }
    function selectTestCase(id) { state.test.caseId = id; render(); }
    function renderTest() {
        var box = $('testBody');
        if (!state.test) { box.innerHTML = '<div class="muted">사건 관리 노트에서 내보낸 JSON(예: samples/case-note-sample.json)을 불러오면, 그 사건 기준으로 추천과 서식 미리보기를 볼 수 있습니다.</div>'; return; }
        var c = testCase(), t = state.test.db.template, ctx = WFCore.caseContext(c, t, { lib: condLib() });
        var html = '<div class="row"><label>사건</label>' + sel(state.test.db.cases.map(function (x) { return [x.id, x.caseNumber + ' ' + x.title]; }), c.id, 'UI.selectTestCase(this.value)') + '</div>'
            + '<div class="muted">접수단서 <b>' + esc(ctx.clue || '(없음)') + '</b> · 죄명 <b>' + esc(ctx.charge || '(없음)') + '</b> · 관계인 '
            + esc(ctx.people.map(function (p) { return p.roleLabel + ' ' + (p.name || '(이름 없음)'); }).join(', ') || '(없음)') + '</div>';
        html += '<h4>추천 워크플로</h4>' + WFCore.recommendWorkflows(state.bundle, c, t).map(function (r) {
            return '<div class="rec-row' + (r.id === state.wfId ? ' active' : '') + '"><a href="javascript:void 0" onclick="UI.selectWorkflow(' + q(r.id) + ')">' + (r.matched ? '⭐ ' : r.general ? '◻️ ' : '· ') + esc(r.name) + '</a> <span class="muted">' + (r.matched ? '조건 맞음' : r.general ? '조건 없음(항상 후보)' : '조건 안 맞음') + '</span></div>';
        }).join('');
        var w = wf(), s = stage();
        if (w && s) {
            var opts = WFCore.nextOptions(w, s.id, c, t, condLib());
            html += '<h4>"' + esc(s.name) + '" 다음 단계</h4>' + (opts.map(function (o) {
                return '<div class="rec-row"><a href="javascript:void 0" onclick="UI.selectStage(' + q(o.to) + ')">' + (o.recommended ? '⭐ ' : '· ') + esc(o.label || o.toName) + ' → ' + esc(o.toName) + '</a> <span class="muted">' + esc(o.condText) + '</span></div>';
            }).join('') || '<div class="muted">마지막 단계</div>');
        }
        box.innerHTML = html;
    }
    function renderPreview() {
        var box = $('preview'), f = formById(state.previewFormId);
        if (!f) { box.innerHTML = '<div class="muted">서식 목록에서 이름을 누르면 여기서 고칠 수 있습니다. 새로 만들려면 [+ 새 서식].</div>'; return; }
        var c = testCase();
        var text = c ? WFCore.previewForm(f, c, state.test.db.template) : f.content;
        var users = [];
        state.bundle.workflows.forEach(function (w) { w.stages.forEach(function (s) { if (s.formIds.indexOf(f.id) !== -1) users.push(w.name + ' › ' + (s.name || '(이름 없음)')); }); });
        box.innerHTML = '<div class="row"><input id="fmCat" style="width:8rem" value="' + esc(f.category) + '" placeholder="분류" list="dlFormCats" onchange="UI.setForm(\'category\', this.value)">'
            + '<input id="fmTitle" class="grow" value="' + esc(f.title) + '" placeholder="서식 제목" onchange="UI.setForm(\'title\', this.value)">'
            + '<button class="btn sm" onclick="UI.copyForm()" title="이 서식을 복사해 새 서식으로">⧉ 복사</button></div>'
            + '<div class="muted" style="margin:0.25rem 0;">' + (f.sourceId ? '공통 서식에서 가져옴' : '이 편집기에서 만듦') + (f.editedAt ? ' · ✏️ 고침 ' + esc(f.editedAt) : '')
            + ' · ' + (users.length ? '쓰는 단계: ' + esc(users.join(', ')) : '아직 쓰는 단계 없음') + '</div>'
            + '<div class="var-chips"><span class="muted">변수 넣기(커서 위치):</span> ' + varChips() + '</div>'
            + '<textarea id="fmContent" rows="12" style="width:100%; margin-top:0.3rem;" placeholder="서식 본문. {{사건번호}}, {{피의자.이름}}, {{#피의자}}…{{/피의자}}, {{값|기본값}} 사용 가능" oninput="UI.livePreview(this.value)" onchange="UI.setForm(\'content\', this.value)">' + esc(f.content) + '</textarea>'
            + '<div class="prev-title" style="margin-top:0.4rem;">미리보기 <span class="muted">' + (c ? '시험 사건 ' + esc(c.caseNumber) + ' 값으로 채움' : '원문(🧪 시험 사건을 불러오면 값이 채워짐)') + '</span></div><pre id="fmPreview">' + esc(text) + '</pre>'
            + '<div class="muted" style="margin-top:0.3rem;">고친 내용은 이 워크플로 파일에만 저장됩니다(사건 관리 노트의 공통 서식은 그대로). 노트 사건에는 🧭 [넣기] 할 때 들어갑니다.</div>';
        var cats = {};
        state.bundle.forms.forEach(function (x) { if (x.category) cats[x.category] = true; });
        var dl = $('dlFormCats'); if (dl) dl.innerHTML = Object.keys(cats).map(function (k) { return '<option value="' + esc(k) + '">'; }).join('');
    }

    function init() {
        if (restore()) toast('이전 작업을 불러왔습니다(브라우저 저장소).');
        fixSelection();
        render();
        window.addEventListener('beforeunload', function (e) { if (state.dirty) { e.preventDefault(); e.returnValue = ''; } });
    }

    return {
        init: init, render: render, state: state,
        openBundle: openBundle, newBundle: newBundle, exportBundle: exportBundle, importForms: importForms, applyDiff: applyDiff, closeModal: closeModal,
        addWorkflow: addWorkflow, selectWorkflow: selectWorkflow, setWf: setWf, copyWorkflow: copyWorkflow, deleteWorkflow: deleteWorkflow,
        addStage: addStage, selectStage: selectStage, setStage: setStage, setStart: setStart, moveStage: moveStage, deleteStage: deleteStage,
        addFormToStage: addFormToStage, removeFormFromStage: removeFormFromStage, addNext: addNext, setNext: setNext, removeNext: removeNext,
        deleteForm: deleteForm, showForm: showForm, addForm: addForm, copyForm: copyForm, setForm: setForm, livePreview: livePreview, insertVar: insertVar,
        condRootMode: condRootMode, condGroupMode: condGroupMode, condAdd: condAdd, condRemove: condRemove, condNeg: condNeg, condLeaf: condLeaf, condSaveAsPart: condSaveAsPart,
        addLib: addLib, selectLib: selectLib, setLib: setLib, deleteLib: deleteLib,
        togglePartSel: togglePartSel, savePart: savePart, renamePart: renamePart, deletePart: deletePart, openInsertPart: openInsertPart, partModalOk: partModalOk,
        resyncPart: resyncPart, importPartsFile: importPartsFile,
        loadTest: loadTest, selectTestCase: selectTestCase
    };
})();
