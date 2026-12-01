/* wf-core — 사건 흐름(워크플로) 데이터 모양·검증·조건·추천 전담 모듈 (docs/workflow.md, ADR-0003)
 * - 화면 코드는 이 모듈만 거쳐 워크플로 데이터를 만들고 바꾼다(ADR-0001 의 db-core 와 같은 방식).
 * - 사건 데이터 해석(관계인 필드·서식 변수 치환)은 case-note 의 DBCore 를 그대로 쓴다(빌드가 함께 넣어 줌).
 * - 워크플로는 "추천 지도": 조건은 추천 표시에만 쓰고 아무것도 자동 실행하지 않는다.
 * - 구형 브라우저 호환: 옵셔널 체이닝·널 병합 연산자·괄호 없는 catch 쓰지 않음(CLAUDE.md 절대 규칙 6 점검 명령으로 확인).
 *
 * 묶음(bundle) 모양 — 파일 하나 = 서식 목록 1개 + 워크플로 여러 개:
 * { format:'toi-workflow', version:1, exportedAt,
 *   forms:[{ id, sourceId, category, title, content }],
 *   workflows:[{ id, name, memo, rev, appliesWhen:<조건|null>, startStageId,
 *     stages:[{ id, name, memo, formIds:[], checklist:[], dueDays:null|N, suggestStatus:'',
 *               next:[{ to, label, when:<조건|null> }] }] }] }
 *
 * 조건(명세 패턴, JSON): { all:[..] } | { any:[..] } | { not:<조건> } | 단일 조건
 *   { type:'clue',   op:'eq'|'ne',        value:'고소' }          접수단서(사건공통 필드 '접수단서')
 *   { type:'charge', op:'includes'|'eq',  value:'사기' }          죄명
 *   { type:'roleCount', role:'피의자', op:'gte'|'eq'|'lte', value:1 }  분류(이름) 인원 수
 *   { type:'suspectIdentified', roles:['피의자','피고소인'], value:true|false }  이름이 비었거나 '불상'이면 특정 안 됨
 *   { type:'checklistDone', text:'…', value:true|false }          사건 체크리스트 항목(문구 같음) 완료 여부
 *   분류는 id 가 아니라 **이름**으로 가리킨다(사용자 분류 id 는 노트마다 다름).
 */
var WFCore = (function () {
    'use strict';

    var FORMAT = 'toi-workflow';
    var VERSION = 1;
    var UNKNOWN_NAMES = ['', '불상', '성명불상', '미상'];

    function isObj(x) { return !!x && typeof x === 'object' && !Array.isArray(x); }
    function arr(x) { return Array.isArray(x) ? x : []; }
    function str(x) { return (x === undefined || x === null) ? '' : String(x); }
    function clone(x) { return JSON.parse(JSON.stringify(x)); }
    var seq = 0;
    function uid(prefix) { seq++; return prefix + '_' + Date.now().toString(36) + '_' + seq.toString(36) + Math.floor(Math.random() * 1296).toString(36); }
    function pad(n) { return (n < 10 ? '0' : '') + n; }
    function formatNow() {
        var d = new Date();
        return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
    }
    function core() {
        if (typeof DBCore === 'undefined') throw new Error('DBCore(case-note 의 db-core)가 없습니다. 빌드로 함께 넣어야 합니다.');
        return DBCore;
    }

    /* ---------------- 조건 ---------------- */

    var LEAF_TYPES = {
        clue: { ops: ['eq', 'ne'] },
        charge: { ops: ['includes', 'eq'] },
        roleCount: { ops: ['gte', 'eq', 'lte'] },
        suspectIdentified: { ops: [] },
        checklistDone: { ops: [] }
    };

    /** 조건 정규화. 알 수 없는/빈 조건은 null(= 항상 참). 빈 all/any 도 null */
    function normalizeCondition(c) {
        if (!isObj(c)) return null;
        if (Array.isArray(c.all) || Array.isArray(c.any)) {
            var key = Array.isArray(c.all) ? 'all' : 'any';
            var list = c[key].map(normalizeCondition).filter(function (x) { return x !== null; });
            if (!list.length) return null;
            var o = {}; o[key] = list; return o;
        }
        if (c.not !== undefined) {
            var inner = normalizeCondition(c.not);
            return inner === null ? null : { not: inner };
        }
        var def = LEAF_TYPES[c.type];
        if (!def) return null;
        var x = { type: c.type };
        if (def.ops.length) x.op = def.ops.indexOf(c.op) !== -1 ? c.op : def.ops[0];
        if (c.type === 'roleCount') {
            x.role = str(c.role).trim();
            var n = parseInt(c.value, 10);
            x.value = isNaN(n) || n < 0 ? 1 : n;
            if (!x.role) return null;
        } else if (c.type === 'suspectIdentified') {
            x.roles = arr(c.roles).map(function (r) { return str(r).trim(); }).filter(Boolean);
            if (!x.roles.length) x.roles = ['피의자', '피고소인'];
            x.value = c.value !== false;
        } else if (c.type === 'checklistDone') {
            x.text = str(c.text).trim();
            x.value = c.value !== false;
            if (!x.text) return null;
        } else {
            x.value = str(c.value).trim();
            if (!x.value) return null;
        }
        return x;
    }

    /** 사건 → 조건 판단용 값. caseObj/template 는 case-note 정식 모양(DBCore 정규화 결과) */
    function caseContext(caseObj, template) {
        var D = core();
        var c = isObj(caseObj) ? caseObj : {};
        var people = arr(c.people).filter(isObj).map(function (p) {
            var info = D.roleInfo(template, p.role);
            var fields = D.effectivePersonFields(p, template);
            var get = function (name) { var f = fields.filter(function (x) { return x.name === name && x.value.trim(); })[0]; return f ? f.value.trim() : ''; };
            return { role: p.role, roleLabel: info ? info.label : '', name: get('이름'), fields: fields };
        });
        var casePerson = people.filter(function (p) { return p.role === 'case'; })[0];
        var clue = '';
        if (casePerson) { var cf = casePerson.fields.filter(function (f) { return f.name === '접수단서' && f.value.trim(); })[0]; clue = cf ? cf.value.trim() : ''; }
        return {
            clue: clue,
            charge: str(c.charge).trim(),
            status: str(c.status),
            people: people.filter(function (p) { return p.role !== 'case'; }),
            checklist: arr(c.checklist).filter(isObj).map(function (it) { return { text: str(it.text).trim(), done: !!it.done }; })
        };
    }

    /** 조건 평가. null = 참. ctx = caseContext 결과 */
    function evalCondition(cond, ctx) {
        var c = normalizeCondition(cond);
        return c === null ? true : evalNorm(c, ctx);
    }
    function evalNorm(c, ctx) {
        if (c.all) return c.all.every(function (x) { return evalNorm(x, ctx); });
        if (c.any) return c.any.some(function (x) { return evalNorm(x, ctx); });
        if (c.not) return !evalNorm(c.not, ctx);
        switch (c.type) {
            case 'clue': return c.op === 'ne' ? ctx.clue !== c.value : ctx.clue === c.value;
            case 'charge': return c.op === 'eq' ? ctx.charge === c.value : ctx.charge.indexOf(c.value) !== -1;
            case 'roleCount': {
                var n = ctx.people.filter(function (p) { return p.roleLabel === c.role; }).length;
                return c.op === 'eq' ? n === c.value : c.op === 'lte' ? n <= c.value : n >= c.value;
            }
            case 'suspectIdentified': {
                var sus = ctx.people.filter(function (p) { return c.roles.indexOf(p.roleLabel) !== -1; });
                var identified = sus.some(function (p) { return UNKNOWN_NAMES.indexOf(p.name) === -1; });
                return identified === c.value;
            }
            case 'checklistDone': {
                var it = ctx.checklist.filter(function (x) { return x.text === c.text; })[0];
                return (!!it && it.done) === c.value;
            }
        }
        return false;
    }

    /** 조건 → 사람이 읽는 문장 (화면 표시용) */
    function describeCondition(cond) {
        var c = normalizeCondition(cond);
        return c === null ? '조건 없음' : describeNorm(c);
    }
    function describeNorm(c) {
        if (c.all) return c.all.map(wrap).join(' 그리고 ');
        if (c.any) return c.any.map(wrap).join(' 또는 ');
        if (c.not) return '아님(' + describeNorm(c.not) + ')';
        switch (c.type) {
            case 'clue': return '접수단서가 ' + c.value + (c.op === 'ne' ? '이(가) 아님' : '');
            case 'charge': return '죄명이 ' + c.value + (c.op === 'eq' ? '' : ' 포함');
            case 'roleCount': return c.role + ' ' + c.value + '명' + (c.op === 'eq' ? '' : c.op === 'lte' ? ' 이하' : ' 이상');
            case 'suspectIdentified': return c.roles.join('·') + (c.value ? ' 특정됨' : ' 특정 안 됨');
            case 'checklistDone': return '할 일 "' + c.text + '" ' + (c.value ? '완료' : '미완료');
        }
        return '';
    }
    function wrap(c) { return (c.all || c.any) ? '(' + describeNorm(c) + ')' : describeNorm(c); }

    /* ---------------- 묶음 정규화·검증 ---------------- */

    function normalizeForm(f) {
        var x = isObj(f) ? Object.assign({}, f) : {};
        x.id = str(x.id) || uid('wform');
        x.sourceId = str(x.sourceId);
        x.category = str(x.category);
        x.title = str(x.title);
        x.content = str(x.content);
        return x;
    }

    function normalizeStage(s) {
        var x = isObj(s) ? Object.assign({}, s) : {};
        x.id = str(x.id) || uid('stage');
        x.name = str(x.name);
        x.memo = str(x.memo);
        x.formIds = arr(x.formIds).map(str).filter(function (id, i, a) { return id && a.indexOf(id) === i; });
        x.checklist = arr(x.checklist).map(function (t) { return str(t).trim(); }).filter(Boolean);
        var d = parseInt(x.dueDays, 10);
        x.dueDays = (x.dueDays === null || x.dueDays === undefined || x.dueDays === '' || isNaN(d) || d < 0) ? null : d;
        x.suggestStatus = str(x.suggestStatus).trim();
        x.next = arr(x.next).filter(isObj).map(function (n) {
            return Object.assign({}, n, { to: str(n.to), label: str(n.label), when: normalizeCondition(n.when) });
        }).filter(function (n) { return n.to; });
        return x;
    }

    function normalizeWorkflow(w) {
        var x = isObj(w) ? Object.assign({}, w) : {};
        x.id = str(x.id) || uid('wf');
        x.name = str(x.name) || '이름 없는 워크플로';
        x.memo = str(x.memo);
        var r = parseInt(x.rev, 10);
        x.rev = isNaN(r) || r < 1 ? 1 : r;
        x.appliesWhen = normalizeCondition(x.appliesWhen);
        x.stages = arr(x.stages).map(normalizeStage);
        var seen = {};
        x.stages.forEach(function (s) { if (seen[s.id]) s.id = uid('stage'); seen[s.id] = true; });
        x.startStageId = str(x.startStageId);
        if (!seen[x.startStageId]) x.startStageId = x.stages.length ? x.stages[0].id : '';
        return x;
    }

    /** 묶음 정규화(멱등). 모르는 속성은 보존. 깨진 참조는 지우지 않고 validateBundle 이 알려 줌 */
    function normalizeBundle(raw) {
        var b = isObj(raw) ? Object.assign({}, clone(raw)) : {};
        b.format = FORMAT;
        b.version = VERSION;
        b.exportedAt = str(b.exportedAt);
        b.forms = arr(b.forms).map(normalizeForm);
        var seenF = {};
        b.forms.forEach(function (f) { if (seenF[f.id]) f.id = uid('wform'); seenF[f.id] = true; });
        b.workflows = arr(b.workflows).map(normalizeWorkflow);
        var seenW = {};
        b.workflows.forEach(function (w) { if (seenW[w.id]) w.id = uid('wf'); seenW[w.id] = true; });
        return b;
    }

    /** 문제 목록 [{level:'error'|'warn', workflowId, stageId, msg}] (빈 배열 = 문제 없음) */
    function validateBundle(bundle) {
        var b = normalizeBundle(bundle);
        var out = [];
        var formIds = b.forms.map(function (f) { return f.id; });
        b.workflows.forEach(function (w) {
            var add = function (level, stageId, msg) { out.push({ level: level, workflowId: w.id, stageId: stageId || '', msg: '[' + w.name + '] ' + msg }); };
            if (!w.stages.length) { add('warn', '', '단계가 없습니다.'); return; }
            var ids = w.stages.map(function (s) { return s.id; });
            w.stages.forEach(function (s) {
                var nm = '단계 "' + (s.name || '(이름 없음)') + '"';
                if (!s.name.trim()) add('warn', s.id, nm + ': 이름이 비어 있습니다.');
                s.formIds.forEach(function (fid) { if (formIds.indexOf(fid) === -1) add('error', s.id, nm + ': 없는 서식을 가리킵니다(' + fid + ').'); });
                s.next.forEach(function (n) { if (ids.indexOf(n.to) === -1) add('error', s.id, nm + ': 다음 단계가 없는 단계를 가리킵니다(' + n.to + ').'); });
            });
            // 시작 단계에서 닿지 않는 단계(경고만 — 아무 단계나 열 수 있으므로 오류 아님)
            var reach = {}, stack = [w.startStageId];
            while (stack.length) {
                var id = stack.pop();
                if (reach[id]) continue;
                reach[id] = true;
                var st = w.stages.filter(function (s) { return s.id === id; })[0];
                if (st) st.next.forEach(function (n) { stack.push(n.to); });
            }
            w.stages.forEach(function (s) { if (!reach[s.id]) add('warn', s.id, '단계 "' + s.name + '": 시작 단계에서 이어지는 화살표가 없습니다.'); });
        });
        return out;
    }

    /* ---------------- 추천 (표시만, 자동 실행 없음) ---------------- */

    /** 사건에 맞는 워크플로 후보. [{ id, name, matched, general }] — 조건에 맞는 것(matched) → 조건 없는 것(general) → 나머지 순 */
    function recommendWorkflows(bundle, caseObj, template) {
        var b = normalizeBundle(bundle);
        var ctx = caseContext(caseObj, template);
        var list = b.workflows.map(function (w, i) {
            var general = w.appliesWhen === null;
            return { id: w.id, name: w.name, general: general, matched: !general && evalCondition(w.appliesWhen, ctx), order: i };
        });
        var rank = function (x) { return x.matched ? 0 : x.general ? 1 : 2; };
        list.sort(function (a, b2) { return rank(a) - rank(b2) || a.order - b2.order; });
        return list.map(function (x) { return { id: x.id, name: x.name, matched: x.matched, general: x.general }; });
    }

    /** 단계의 다음 화살표들 + 추천 여부. [{ to, toName, label, when, condText, recommended }] — 조건 없는 화살표는 recommended=false */
    function nextOptions(workflow, stageId, caseObj, template) {
        var w = normalizeWorkflow(workflow);
        var st = w.stages.filter(function (s) { return s.id === stageId; })[0];
        if (!st) return [];
        var ctx = caseContext(caseObj, template);
        return st.next.map(function (n) {
            var target = w.stages.filter(function (s) { return s.id === n.to; })[0];
            return { to: n.to, toName: target ? target.name : '(없는 단계)', label: n.label, when: n.when,
                     condText: describeCondition(n.when), recommended: n.when !== null && evalCondition(n.when, ctx) };
        });
    }

    /** 서식 미리보기(즉석 치환, 저장 안 함) — case-note 와 같은 규칙(DBCore.resolveTemplateText). 한글 표 서식은 글자만 */
    function previewForm(form, caseObj, template) {
        return core().resolveTemplateText(str(form && form.content), caseObj, template);
    }

    function isHwp(form) { return isObj(form) && form.kind === 'hwp' && typeof form.html === 'string' && !!form.html; }

    /** 한글 표 서식 미리보기용 HTML(iframe sandbox 에 넣을 것): 사건이 있으면 값을 채움(DBCore.resolveHwpHtml) */
    function previewHwpHtml(form, caseObj, template) {
        if (!isHwp(form)) return '';
        var D = core();
        return D.hwpPreviewHtml(caseObj ? D.resolveHwpHtml(form.html, caseObj, template) : form.html);
    }

    /* ---------------- 공통 서식 불러오기 (어댑터 / 부패 방지 계층) ---------------- */

    /** case-note 파일(공통 서식만 백업·전체 백업·템플릿) 또는 서식 배열 → [{sourceId, category, title, content}]
     *  case-note 형식이 바뀌면 여기만 고친다 */
    function formsFromCaseNote(parsed) {
        var list;
        if (Array.isArray(parsed)) list = parsed;
        else if (isObj(parsed) && isObj(parsed.template) && Array.isArray(parsed.template.globalForms)) list = parsed.template.globalForms;
        else if (isObj(parsed) && Array.isArray(parsed.globalForms)) list = parsed.globalForms;
        else throw new Error('공통 서식(globalForms)이 들어 있는 사건 관리 노트 JSON 이 아닙니다.');
        return list.filter(isObj).map(function (g) {
            var x = { sourceId: str(g.id), category: str(g.category), title: str(g.title), content: str(g.content) };
            if (g.kind === 'hwp' && typeof g.html === 'string' && g.html) { x.kind = 'hwp'; x.html = g.html; }   // 한글 표 서식(docs/rich-forms.md)
            return x;
        }).filter(function (g) { return g.title.trim() || g.content.trim() || g.html; });
    }

    /** 불러온 서식과 묶음의 서식 비교. 짝 찾기: sourceId 같음 → (없으면) 제목+내용 같음.
     *  { added:[incoming], changed:[{ id, before, after }], same:N } */
    function diffForms(bundle, incoming) {
        var b = normalizeBundle(bundle);
        var res = { added: [], changed: [], same: 0 };
        arr(incoming).forEach(function (g) {
            var hit = b.forms.filter(function (f) { return g.sourceId && f.sourceId === g.sourceId; })[0]
                || b.forms.filter(function (f) { return f.title === g.title && f.content === g.content; })[0];
            if (!hit) { res.added.push(g); return; }
            if (hit.title === g.title && hit.content === g.content && hit.category === g.category && str(hit.html) === str(g.html)) { res.same++; return; }
            res.changed.push({ id: hit.id, before: { category: hit.category, title: hit.title, content: hit.content, kind: hit.kind, html: hit.html },
                               after: { category: g.category, title: g.title, content: g.content, sourceId: g.sourceId, kind: g.kind, html: g.html } });
        });
        return res;
    }

    /** diff 반영: 새 서식은 모두 추가, 바뀐 서식은 acceptIds 에 든 것만 교체. 새 묶음을 돌려줌(입력은 안 바꿈) */
    function applyFormDiff(bundle, diff, acceptIds) {
        var b = normalizeBundle(bundle);
        var accept = arr(acceptIds);
        arr(diff && diff.changed).forEach(function (ch) {
            if (accept.indexOf(ch.id) === -1) return;
            var f = b.forms.filter(function (x) { return x.id === ch.id; })[0];
            if (f) {
                f.category = ch.after.category; f.title = ch.after.title; f.content = ch.after.content;
                if (ch.after.sourceId) f.sourceId = ch.after.sourceId;
                if (ch.after.kind === 'hwp' && ch.after.html) { f.kind = 'hwp'; f.html = ch.after.html; } else { delete f.kind; delete f.html; }
            }
        });
        arr(diff && diff.added).forEach(function (g) {
            var nf = { sourceId: g.sourceId, category: g.category, title: g.title, content: g.content };
            if (g.kind === 'hwp' && g.html) { nf.kind = 'hwp'; nf.html = g.html; }
            b.forms.push(normalizeForm(nf));
        });
        return b;
    }

    /* ---------------- 내보내기 ---------------- */

    function sameWorkflow(a, b) {
        var strip = function (w) { var x = clone(w); delete x.rev; return JSON.stringify(x); };
        return strip(a) === strip(b);
    }

    /** 내보낼 묶음: 불러왔을 때(previous)와 내용이 다른 워크플로는 rev +1. 새 워크플로는 rev 그대로(1) */
    function prepareExport(bundle, previous, opts) {
        var b = normalizeBundle(bundle);
        var prev = previous ? normalizeBundle(previous) : { workflows: [] };
        b.workflows.forEach(function (w) {
            var old = prev.workflows.filter(function (x) { return x.id === w.id; })[0];
            if (old && !sameWorkflow(old, w)) w.rev = Math.max(w.rev, old.rev) + 1;
        });
        b.exportedAt = (opts && opts.exportedAt) || formatNow();
        return b;
    }

    function emptyBundle() { return normalizeBundle({}); }

    /* ---------------- 흐름도 배치 (편집 도구·case-note 🧭 팝업 공용, 그리기는 각자) ---------------- */

    /** 시작 단계에서 거리(BFS)로 줄을 나누고, 닿지 않는 단계는 맨 아래 줄. 위→아래.
     *  { nodes:{ stageId:{x,y,w,h} }, edges:[{ from, to, label, when, d, lx, ly }], width, height }
     *  d = SVG path, (lx,ly) = 화살표 글자 위치. 같은 줄은 곧게, 되돌아가는 화살표는 오른쪽으로 돌아감 */
    function layoutGraph(workflow, opts) {
        var w = normalizeWorkflow(workflow);
        var NW = (opts && opts.nodeWidth) || 168, NH = (opts && opts.nodeHeight) || 46, GX = 36, GY = 74;
        var byId = {};
        w.stages.forEach(function (s) { byId[s.id] = s; });
        var depth = {}, queue = [];
        if (byId[w.startStageId]) { depth[w.startStageId] = 0; queue.push(w.startStageId); }
        while (queue.length) {
            var id = queue.shift();
            byId[id].next.forEach(function (n) { if (depth[n.to] === undefined && byId[n.to]) { depth[n.to] = depth[id] + 1; queue.push(n.to); } });
        }
        var maxD = -1;
        Object.keys(depth).forEach(function (k) { if (depth[k] > maxD) maxD = depth[k]; });
        w.stages.forEach(function (s) { if (depth[s.id] === undefined) depth[s.id] = maxD + 1; });
        var rows = {};
        w.stages.forEach(function (s) { (rows[depth[s.id]] = rows[depth[s.id]] || []).push(s); });
        var pos = {}, width = 0;
        Object.keys(rows).forEach(function (d) { width = Math.max(width, rows[d].length * (NW + GX)); });
        Object.keys(rows).forEach(function (d) {
            var list = rows[d], rowW = list.length * (NW + GX) - GX, x0 = (width - GX - rowW) / 2 + 20;
            list.forEach(function (s, i) { pos[s.id] = { x: x0 + i * (NW + GX), y: 20 + Number(d) * (NH + GY), w: NW, h: NH }; });
        });
        var edges = [];
        w.stages.forEach(function (s) {
            s.next.forEach(function (n) {
                var a = pos[s.id], b = pos[n.to];
                if (!a || !b) return;
                var d, lx, ly;
                if (b.y > a.y) {
                    var x1 = a.x + a.w / 2, y1 = a.y + a.h, x2 = b.x + b.w / 2, y2 = b.y;
                    d = 'M' + x1 + ',' + y1 + ' C' + x1 + ',' + (y1 + 36) + ' ' + x2 + ',' + (y2 - 36) + ' ' + x2 + ',' + y2;
                    lx = (x1 + x2) / 2; ly = (y1 + y2) / 2;
                } else if (b.y === a.y) {
                    var right = b.x > a.x;
                    var hx1 = right ? a.x + a.w : a.x, hx2 = right ? b.x : b.x + b.w, hy = a.y + a.h / 2;
                    d = 'M' + hx1 + ',' + hy + ' L' + hx2 + ',' + hy;
                    lx = (hx1 + hx2) / 2; ly = hy - 6;
                } else {
                    var sx = a.x + a.w, sy = a.y + a.h / 2, tx = b.x + b.w, ty = b.y + b.h / 2, bend = Math.max(sx, tx) + 40;
                    d = 'M' + sx + ',' + sy + ' C' + bend + ',' + sy + ' ' + bend + ',' + ty + ' ' + tx + ',' + ty;
                    lx = bend - 10; ly = (sy + ty) / 2;
                }
                edges.push({ from: s.id, to: n.to, label: n.label, when: n.when, d: d, lx: lx, ly: ly });
            });
        });
        return { nodes: pos, edges: edges, width: width + 20, height: 40 + Object.keys(rows).length * (NH + GY) - GY + 10 };
    }

    /* ---------------- case-note 연동 (🧭 팝업: 보기·넣기, docs/workflow.md 5·11절) ----------------
     * 노트: template.workflowBundle(묶음 통째, 다시 불러오면 교체) · template.workflowNoStatusSuggest(상태 제안 안 함)
     * 사건: case.workflow = { id, stageId }(stageId = 현재 위치, 빈 값 가능)
     * 넣은 항목(체크 항목·일정·서식)에는 출처 wf = { wfId, stageId, key } — "넣음" 여부는 이 표시가 붙은 항목이
     * 사건에 아직 있는지로 판단(항목을 지우면 넣음 표시도 사라짐). 정의는 사건에 복사하지 않는다. */

    /** 워크플로 파일인지(case-note 📦 창의 자동 판별용). 노트 JSON(cases/template)과 구별 */
    function isBundle(parsed) {
        return isObj(parsed) && Array.isArray(parsed.workflows) && (parsed.format === FORMAT || (!parsed.format && !('cases' in parsed) && !('template' in parsed)));
    }

    /** 다시 불러오기 영향: 워크플로 새/바뀜/없어짐 + 사건 중 워크플로·현재 위치 단계를 잃는 건수 */
    function bundleImpact(oldBundle, newBundle, cases) {
        var oldB = isObj(oldBundle) ? normalizeBundle(oldBundle) : emptyBundle();
        var nb = normalizeBundle(newBundle);
        var res = { added: [], changed: [], removed: [], same: 0, casesLostWorkflow: 0, casesLostStage: 0, forms: nb.forms.length, workflows: nb.workflows.length };
        nb.workflows.forEach(function (w) {
            var o = oldB.workflows.filter(function (x) { return x.id === w.id; })[0];
            if (!o) res.added.push(w.name);
            else if (sameWorkflow(o, w) && o.rev === w.rev) res.same++;
            else res.changed.push(w.name + (o.rev !== w.rev ? ' (rev ' + o.rev + '→' + w.rev + ')' : ''));
        });
        oldB.workflows.forEach(function (o) { if (!nb.workflows.some(function (w) { return w.id === o.id; })) res.removed.push(o.name); });
        arr(cases).forEach(function (c) {
            var cw = isObj(c) && isObj(c.workflow) ? c.workflow : null;
            if (!cw || !cw.id) return;
            var w = nb.workflows.filter(function (x) { return x.id === cw.id; })[0];
            if (!w) res.casesLostWorkflow++;
            else if (cw.stageId && !w.stages.some(function (s) { return s.id === cw.stageId; })) res.casesLostStage++;
        });
        return res;
    }

    /** 사건의 워크플로 상태. { workflow, stage(현재 위치), missingWorkflow, missingStage } */
    function caseWorkflowState(bundle, caseObj) {
        var cw = isObj(caseObj) && isObj(caseObj.workflow) ? caseObj.workflow : null;
        var res = { workflow: null, stage: null, missingWorkflow: false, missingStage: false };
        if (!cw || !cw.id) return res;
        var b = isObj(bundle) ? normalizeBundle(bundle) : emptyBundle();
        res.workflow = b.workflows.filter(function (w) { return w.id === cw.id; })[0] || null;
        if (!res.workflow) { res.missingWorkflow = true; return res; }
        if (cw.stageId) {
            res.stage = res.workflow.stages.filter(function (s) { return s.id === cw.stageId; })[0] || null;
            if (!res.stage) res.missingStage = true;
        }
        return res;
    }

    /** 사건에 이미 넣은 항목 key 목록(그 워크플로·단계에서 넣은 것, 사건에 아직 남아 있는 것만) */
    function insertedKeys(caseObj, wfId, stageId) {
        var c = isObj(caseObj) ? caseObj : {};
        var out = {};
        [arr(c.checklist), arr(c.schedules), arr(c.forms)].forEach(function (list) {
            list.forEach(function (it) {
                var p = isObj(it) && isObj(it.wf) ? it.wf : null;
                if (p && p.wfId === wfId && p.stageId === stageId && p.key) out[p.key] = true;
            });
        });
        return out;
    }

    function addDays(ymd, n) {
        var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(str(ymd));
        var d = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date();
        d.setDate(d.getDate() + n);
        return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
    }

    /** 단계에서 넣을 수 있는 항목 목록(화면 표시용). today = 'YYYY-MM-DD'
     *  [{ kind:'form'|'checklist'|'due'|'status', key, title, inserted, form?, text?, date?, value?, current? }] */
    function stageItems(bundle, wfId, stageId, caseObj, today) {
        var b = normalizeBundle(bundle);
        var w = b.workflows.filter(function (x) { return x.id === wfId; })[0];
        var st = w ? w.stages.filter(function (s) { return s.id === stageId; })[0] : null;
        if (!st) return [];
        var done = insertedKeys(caseObj, wfId, stageId);
        var items = [];
        st.formIds.forEach(function (fid) {
            var f = b.forms.filter(function (x) { return x.id === fid; })[0];
            if (f) items.push({ kind: 'form', key: 'form:' + fid, title: f.title || '(제목 없는 서식)', form: f, inserted: !!done['form:' + fid] });
        });
        st.checklist.forEach(function (t) { items.push({ kind: 'checklist', key: 'chk:' + t, title: t, text: t, inserted: !!done['chk:' + t] }); });
        if (st.dueDays !== null) {
            items.push({ kind: 'due', key: 'due', title: (st.name || '단계') + ' 기한', date: addDays(today, st.dueDays), days: st.dueDays, inserted: !!done.due });
        }
        if (st.suggestStatus) {
            var cur = isObj(caseObj) ? str(caseObj.status) : '';
            items.push({ kind: 'status', key: 'status', title: st.suggestStatus, value: st.suggestStatus, current: cur === st.suggestStatus, inserted: cur === st.suggestStatus });
        }
        return items;
    }

    /** [넣기] 한 항목 → 사건에 넣을 새 데이터 { target:'forms'|'checklist'|'schedules', item }.
     *  서식은 그 순간의 사건 값으로 치환(DBCore.resolveTemplateText, 남은 {{…}} 는 그대로). 상태 제안은 대상 아님(null) */
    function makeCaseItem(item, wfId, stageId, caseObj, template) {
        var src = { wfId: wfId, stageId: stageId, key: item.key };
        if (item.kind === 'form') {
            if (isHwp(item.form)) {   // 한글 표 서식: 사건엔 원본을 가리키기만(크기), 복사할 때 그 사건 값으로 채움
                return { target: 'forms', item: { id: uid('form'), title: item.form.title, content: item.form.content, kind: 'hwp',
                         ref: { wfFormId: item.form.id, globalId: item.form.sourceId }, wf: src } };
            }
            return { target: 'forms', item: { id: uid('form'), title: item.form.title, content: previewForm(item.form, caseObj, template), wf: src } };
        }
        if (item.kind === 'checklist') return { target: 'checklist', item: { id: uid('chk'), text: item.text, done: false, date: '', wf: src } };
        if (item.kind === 'due') return { target: 'schedules', item: { id: uid('sch'), date: item.date, title: item.title, memo: '', wf: src } };
        return null;
    }

    /** 출처 표시(wf) → 단계 이름(꼬리표용). 묶음에 없으면 '' */
    function sourceStageName(bundle, wfSrc) {
        if (!isObj(bundle) || !isObj(wfSrc)) return '';
        var w = arr(bundle.workflows).filter(function (x) { return isObj(x) && x.id === wfSrc.wfId; })[0];
        var st = w ? arr(w.stages).filter(function (s) { return isObj(s) && s.id === wfSrc.stageId; })[0] : null;
        return st ? str(st.name) : '';
    }

    return {
        FORMAT: FORMAT, VERSION: VERSION,
        normalizeCondition: normalizeCondition, evalCondition: evalCondition, describeCondition: describeCondition, caseContext: caseContext,
        normalizeBundle: normalizeBundle, validateBundle: validateBundle, emptyBundle: emptyBundle,
        recommendWorkflows: recommendWorkflows, nextOptions: nextOptions, previewForm: previewForm, previewHwpHtml: previewHwpHtml, isHwp: isHwp,
        formsFromCaseNote: formsFromCaseNote, diffForms: diffForms, applyFormDiff: applyFormDiff,
        prepareExport: prepareExport, uid: uid,
        layoutGraph: layoutGraph,
        isBundle: isBundle, bundleImpact: bundleImpact, caseWorkflowState: caseWorkflowState, insertedKeys: insertedKeys,
        stageItems: stageItems, makeCaseItem: makeCaseItem, sourceStageName: sourceStageName, addDays: addDays
    };
})();
