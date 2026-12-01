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
    var TYPE_LABEL = { clue: '접수단서', charge: '죄명', roleCount: '관계인 인원', suspectIdentified: '피의자 특정', checklistDone: '할 일 완료' };

    var state = {
        bundle: WFCore.emptyBundle(),
        base: null,              // 불러왔을 때의 묶음(rev 계산 기준)
        wfId: '', stageId: '',
        dirty: false,
        test: null,              // { db, caseId }
        previewFormId: '',
        pendingDiff: null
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

    /* ---------------- 조건 편집 (단순 형태: 모두/하나라도 + 항목별 '아님') ---------------- */
    // 조건 위치: 'wf' = 워크플로 적용 조건, 'n:<i>' = 현재 단계 i번째 화살표
    function condGet(where) {
        if (where === 'wf') { var w = wf(); return w ? w.appliesWhen : null; }
        var s = stage(), i = parseInt(where.slice(2), 10);
        return s && s.next[i] ? s.next[i].when : null;
    }
    function condSet(where, c) {
        if (where === 'wf') { var w = wf(); if (w) w.appliesWhen = c; }
        else { var s = stage(), i = parseInt(where.slice(2), 10); if (s && s.next[i]) s.next[i].when = c; }
        changed();
    }
    function isLeaf(c) { return c && typeof c === 'object' && typeof c.type === 'string'; }
    function toEditable(c) {
        if (!c) return { mode: 'none', items: [] };
        var item = function (x) { return isLeaf(x) ? { neg: false, leaf: x } : (x && isLeaf(x.not)) ? { neg: true, leaf: x.not } : null; };
        var one = item(c);
        if (one) return { mode: 'all', items: [one] };
        var key = Array.isArray(c.all) ? 'all' : Array.isArray(c.any) ? 'any' : '';
        if (!key) return { complex: true };
        var items = c[key].map(item);
        if (items.some(function (x) { return !x; })) return { complex: true };
        return { mode: key, items: items };
    }
    function fromEditable(e) {
        if (e.mode === 'none' || !e.items.length) return null;
        var list = e.items.map(function (it) { return it.neg ? { not: it.leaf } : it.leaf; });
        var o = {}; o[e.mode] = list; return o;
    }
    function newLeaf(type) {
        switch (type) {
            case 'charge': return { type: 'charge', op: 'includes', value: '' };
            case 'roleCount': return { type: 'roleCount', role: '피의자', op: 'gte', value: 1 };
            case 'suspectIdentified': return { type: 'suspectIdentified', roles: ['피의자', '피고소인'], value: true };
            case 'checklistDone': return { type: 'checklistDone', text: '', value: true };
            default: return { type: 'clue', op: 'eq', value: '' };
        }
    }
    function condMode(where, mode) {
        var e = toEditable(condGet(where)); if (e.complex) return;
        e.mode = mode;
        if (mode !== 'none' && !e.items.length) e.items.push({ neg: false, leaf: newLeaf('clue') });
        condSet(where, fromEditable(e));
    }
    function condAdd(where) {
        var e = toEditable(condGet(where)); if (e.complex) return;
        if (e.mode === 'none') e.mode = 'all';
        e.items.push({ neg: false, leaf: newLeaf('clue') });
        condSet(where, fromEditable(e));
    }
    function condItem(where, i, field, value) {
        var e = toEditable(condGet(where)); if (e.complex || !e.items[i]) return;
        var it = e.items[i];
        if (field === 'neg') it.neg = !!value;
        else if (field === 'type') it.leaf = newLeaf(value);
        else if (field === 'value' && it.leaf.type === 'roleCount') { var n = parseInt(value, 10); it.leaf.value = isNaN(n) || n < 0 ? 0 : n; }
        else if (field === 'bool') it.leaf.value = value === 'true';
        else if (field === 'roles') it.leaf.roles = String(value).split(/[,·\s]+/).filter(Boolean);
        else it.leaf[field] = value;
        condSet(where, fromEditable(e));
    }
    function condRemove(where, i) {
        var e = toEditable(condGet(where)); if (e.complex) return;
        e.items.splice(i, 1);
        condSet(where, fromEditable(e));
    }
    function condClear(where) { if (confirm('이 조건을 지울까요?')) condSet(where, null); }

    function roleNames() {
        var names = DEFAULT_ROLES.slice();
        if (state.test) {
            var t = state.test.db.template;
            DBCore.roleOrder(t).forEach(function (r) { var info = DBCore.roleInfo(t, r); if (r !== 'case' && info && names.indexOf(info.label) === -1) names.push(info.label); });
        }
        return names;
    }
    function checklistTexts() {
        var all = [];
        state.bundle.workflows.forEach(function (w) { w.stages.forEach(function (s) { s.checklist.forEach(function (t) { if (all.indexOf(t) === -1) all.push(t); }); }); });
        return all;
    }
    function sel(options, value, handler) {
        return '<select onchange="' + handler + '">' + options.map(function (o) {
            return '<option value="' + esc(o[0]) + '"' + (String(o[0]) === String(value) ? ' selected' : '') + '>' + esc(o[1]) + '</option>';
        }).join('') + '</select>';
    }
    function renderCond(where) {
        var c = condGet(where);
        var e = toEditable(c);
        var W = q(where);
        if (e.complex) {
            return '<div class="cond"><div class="cond-text">' + esc(WFCore.describeCondition(c)) + '</div><div class="muted">여러 겹으로 묶인 조건이라 이 화면에서는 고칠 수 없습니다(파일에서 직접). <button class="btn sm" onclick="UI.condClear(' + W + ')">지우기</button></div></div>';
        }
        var html = '<div class="cond">';
        html += sel([['none', '조건 없음'], ['all', '모두 만족'], ['any', '하나라도 만족']], e.mode, 'UI.condMode(' + W + ', this.value)');
        e.items.forEach(function (it, i) {
            var L = it.leaf, h = function (field) { return 'UI.condItem(' + W + ', ' + i + ', ' + q(field) + ', this.value)'; };
            html += '<div class="cond-row"><label class="neg"><input type="checkbox"' + (it.neg ? ' checked' : '') + ' onchange="UI.condItem(' + W + ', ' + i + ', \'neg\', this.checked)">아님</label>';
            html += sel(Object.keys(TYPE_LABEL).map(function (k) { return [k, TYPE_LABEL[k]]; }), L.type, h('type'));
            if (L.type === 'clue') {
                html += sel([['eq', '같음'], ['ne', '다름']], L.op, h('op'));
                html += '<input list="dlClues" value="' + esc(L.value) + '" placeholder="고소" onchange="' + h('value') + '">';
            } else if (L.type === 'charge') {
                html += sel([['includes', '포함'], ['eq', '같음']], L.op, h('op'));
                html += '<input value="' + esc(L.value) + '" placeholder="사기" onchange="' + h('value') + '">';
            } else if (L.type === 'roleCount') {
                html += '<input list="dlRoles" class="w7" value="' + esc(L.role) + '" onchange="' + h('role') + '">';
                html += '<input type="number" min="0" class="w4" value="' + esc(L.value) + '" onchange="' + h('value') + '">명';
                html += sel([['gte', '이상'], ['eq', '같음'], ['lte', '이하']], L.op, h('op'));
            } else if (L.type === 'suspectIdentified') {
                html += '<input class="w12" title="분류 이름(쉼표로 구분)" value="' + esc((L.roles || []).join(', ')) + '" onchange="' + h('roles') + '">';
                html += sel([['true', '특정됨'], ['false', '특정 안 됨']], String(L.value !== false), h('bool'));
            } else if (L.type === 'checklistDone') {
                html += '<input list="dlChecklist" class="w12" value="' + esc(L.text) + '" placeholder="할 일 문구" onchange="' + h('text') + '">';
                html += sel([['true', '완료'], ['false', '미완료']], String(L.value !== false), h('bool'));
            }
            html += '<button class="btn sm ghost" title="이 조건 삭제" onclick="UI.condRemove(' + W + ', ' + i + ')">✕</button></div>';
        });
        if (e.mode !== 'none') html += '<button class="btn sm" onclick="UI.condAdd(' + W + ')">+ 조건</button>';
        html += '<div class="cond-text">' + esc(WFCore.describeCondition(c)) + '</div></div>';
        return html;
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
                return '<button class="stage-item' + (s.id === state.stageId ? ' active' : '') + '" onclick="UI.selectStage(' + q(s.id) + ')">'
                    + (s.id === w.startStageId ? '🚩 ' : '') + esc(s.name || '(이름 없음)')
                    + ' <span class="muted">서식 ' + s.formIds.length + ' · 할 일 ' + s.checklist.length + ' · 화살표 ' + s.next.length + '</span></button>';
            }).join('') + '</div>';
    }
    function renderStageEditor() {
        var w = wf(), s = stage(), box = $('stageEditor');
        if (!w || !s) { box.innerHTML = ''; return; }
        var formOpts = [['', '+ 서식 추가…']].concat(state.bundle.forms.filter(function (f) { return s.formIds.indexOf(f.id) === -1; })
            .map(function (f) { return [f.id, (f.category ? '[' + f.category + '] ' : '') + f.title]; }));
        var html = '<h3>단계: ' + esc(s.name || '(이름 없음)') + (s.id === w.startStageId ? ' <span class="pill">🚩 시작</span>' : ' <button class="btn sm" onclick="UI.setStart()">🚩 시작 단계로</button>')
            + ' <button class="btn sm ghost" onclick="UI.moveStage(-1)" title="목록에서 위로">▲</button><button class="btn sm ghost" onclick="UI.moveStage(1)" title="목록에서 아래로">▼</button>'
            + ' <button class="btn sm danger" onclick="UI.deleteStage()">🗑</button></h3>'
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
            WFCore.nextOptions(w, state.stageId, testCase(), state.test.db.template).forEach(function (o) { if (o.recommended) rec[o.to] = true; });
        }
        var edges = '', labels = '', nodes = '';
        L.edges.forEach(function (e) {
            var hot = e.from === state.stageId && rec[e.to];
            edges += '<path d="' + e.d + '" class="edge' + (hot ? ' hot' : '') + (e.when ? ' cond' : '') + '" marker-end="url(#' + (hot ? 'arrHot' : 'arr') + ')"/>';
            var text = e.label || (e.when ? WFCore.describeCondition(e.when) : '');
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
        var c = testCase(), t = state.test.db.template, ctx = WFCore.caseContext(c, t);
        var html = '<div class="row"><label>사건</label>' + sel(state.test.db.cases.map(function (x) { return [x.id, x.caseNumber + ' ' + x.title]; }), c.id, 'UI.selectTestCase(this.value)') + '</div>'
            + '<div class="muted">접수단서 <b>' + esc(ctx.clue || '(없음)') + '</b> · 죄명 <b>' + esc(ctx.charge || '(없음)') + '</b> · 관계인 '
            + esc(ctx.people.map(function (p) { return p.roleLabel + ' ' + (p.name || '(이름 없음)'); }).join(', ') || '(없음)') + '</div>';
        html += '<h4>추천 워크플로</h4>' + WFCore.recommendWorkflows(state.bundle, c, t).map(function (r) {
            return '<div class="rec-row' + (r.id === state.wfId ? ' active' : '') + '"><a href="javascript:void 0" onclick="UI.selectWorkflow(' + q(r.id) + ')">' + (r.matched ? '⭐ ' : r.general ? '◻️ ' : '· ') + esc(r.name) + '</a> <span class="muted">' + (r.matched ? '조건 맞음' : r.general ? '조건 없음(항상 후보)' : '조건 안 맞음') + '</span></div>';
        }).join('');
        var w = wf(), s = stage();
        if (w && s) {
            var opts = WFCore.nextOptions(w, s.id, c, t);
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
        condMode: condMode, condAdd: condAdd, condItem: condItem, condRemove: condRemove, condClear: condClear,
        loadTest: loadTest, selectTestCase: selectTestCase
    };
})();
