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

    /** 서식 미리보기(즉석 치환, 저장 안 함) — case-note 와 같은 규칙(DBCore.resolveTemplateText) */
    function previewForm(form, caseObj, template) {
        return core().resolveTemplateText(str(form && form.content), caseObj, template);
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
            return { sourceId: str(g.id), category: str(g.category), title: str(g.title), content: str(g.content) };
        }).filter(function (g) { return g.title.trim() || g.content.trim(); });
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
            if (hit.title === g.title && hit.content === g.content && hit.category === g.category) { res.same++; return; }
            res.changed.push({ id: hit.id, before: { category: hit.category, title: hit.title, content: hit.content },
                               after: { category: g.category, title: g.title, content: g.content, sourceId: g.sourceId } });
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
            if (f) { f.category = ch.after.category; f.title = ch.after.title; f.content = ch.after.content; if (ch.after.sourceId) f.sourceId = ch.after.sourceId; }
        });
        arr(diff && diff.added).forEach(function (g) {
            b.forms.push(normalizeForm({ sourceId: g.sourceId, category: g.category, title: g.title, content: g.content }));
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

    return {
        FORMAT: FORMAT, VERSION: VERSION,
        normalizeCondition: normalizeCondition, evalCondition: evalCondition, describeCondition: describeCondition, caseContext: caseContext,
        normalizeBundle: normalizeBundle, validateBundle: validateBundle, emptyBundle: emptyBundle,
        recommendWorkflows: recommendWorkflows, nextOptions: nextOptions, previewForm: previewForm,
        formsFromCaseNote: formsFromCaseNote, diffForms: diffForms, applyFormDiff: applyFormDiff,
        prepareExport: prepareExport, uid: uid
    };
})();
