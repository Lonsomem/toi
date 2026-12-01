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
 *   (2026-12-01 확장, ADR-0004) 비교 방법 op: eq ne includes startsWith empty notEmpty gte lte numEq in(쉼표로 여러 값)
 *   { type:'status', op, value }                      사건 상태
 *   { type:'text', field:'crimeFact'|'reference'|'title'|'charge'|'remarks', op, value }   사건 글자 칸
 *   { type:'field', role:'사건'|분류 이름, field:'피해금액합계', op, value }   사건공통/관계인 필드(분류면 한 명이라도)
 *   { type:'daysSince', field:'createdAt'|'updatedAt'|'사건.<필드>', op:'gte'|'lte', value:N }   날짜로부터 N일
 *   { type:'stageInserted', stageId, value:true|false }  그 단계 항목을 사건에 넣었는지(case-note 출처 표시 wf)
 *   { type:'ref', id }                                 조건 부품(묶음의 conditions) 부르기
 * 묶음에 conditions:[{ id, name, memo, cond }](조건 부품, 연결), parts:[{ id, name, memo, updatedAt, startStageId, stages }](단계 부품, 복사)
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

    /** 비교 방법(Q3). 숫자 비교는 "285만원", "1,200,000", "1억 2천만" 도 숫자로 바꿔서 */
    var OPS = { eq: '같음', ne: '다름', includes: '포함', startsWith: '로 시작', empty: '비었음', notEmpty: '안 비었음', gte: '이상', lte: '이하', numEq: '숫자 같음', 'in': '중 하나' };
    var COMPARE_OPS = ['eq', 'ne', 'includes', 'startsWith', 'empty', 'notEmpty', 'gte', 'lte', 'numEq', 'in'];
    var TEXT_FIELDS = { title: '제목', charge: '죄명', crimeFact: '범죄사실', reference: '참고사항', remarks: '메모' };
    var DATE_FIELDS = { createdAt: '사건 생성일', updatedAt: '마지막 수정일' };
    var LEAF_TYPES = {
        clue: { ops: COMPARE_OPS, def: 'eq' },
        charge: { ops: COMPARE_OPS, def: 'includes' },
        status: { ops: COMPARE_OPS, def: 'eq' },
        text: { ops: COMPARE_OPS, def: 'includes' },
        field: { ops: COMPARE_OPS, def: 'eq' },
        roleCount: { ops: ['gte', 'eq', 'lte'], def: 'gte' },
        suspectIdentified: { ops: [] },
        checklistDone: { ops: [] },
        daysSince: { ops: ['gte', 'lte'], def: 'gte' },
        stageInserted: { ops: [] },
        ref: { ops: [] }
    };
    var NO_VALUE_OPS = ['empty', 'notEmpty'];

    /** "285만원" → 2850000, "1억 2천만" → 120000000, "1,200,000" → 1200000. 숫자가 없으면 null */
    function parseNumber(s) {
        var t = str(s).replace(/[,\s]/g, '');
        if (!/\d/.test(t)) return null;
        var small = { '천': 1e3, '백': 1e2, '십': 10 }, bigU = { '억': 1e8, '만': 1e4 };
        var re = /(\d+(?:\.\d+)?)|([억만천백십])/g, m, total = 0, section = 0, cur = null;
        while ((m = re.exec(t))) {
            if (m[1] !== undefined) { if (cur !== null) section += cur; cur = parseFloat(m[1]); }
            else if (small[m[2]]) { section += (cur === null ? 1 : cur) * small[m[2]]; cur = null; }
            else { section += cur === null ? 0 : cur; total += (section || 1) * bigU[m[2]]; section = 0; cur = null; }
        }
        return total + section + (cur === null ? 0 : cur);
    }
    function parseDate(s) {
        var m = /(\d{4})\D+(\d{1,2})\D+(\d{1,2})/.exec(str(s));
        return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
    }
    function splitList(v) { return str(v).split(/[,|]/).map(function (x) { return x.trim(); }).filter(Boolean); }
    function compare(actual, op, value) {
        var a = str(actual).trim(), v = str(value).trim();
        switch (op) {
            case 'empty': return !a;
            case 'notEmpty': return !!a;
            case 'ne': return a !== v;
            case 'includes': return a.indexOf(v) !== -1;
            case 'startsWith': return a.indexOf(v) === 0;
            case 'in': return splitList(v).indexOf(a) !== -1;
            case 'gte': case 'lte': case 'numEq': {
                var x = parseNumber(a), y = parseNumber(v);
                if (x === null || y === null) return false;
                return op === 'gte' ? x >= y : op === 'lte' ? x <= y : x === y;
            }
        }
        return a === v;
    }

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
        if (def.ops.length) x.op = def.ops.indexOf(c.op) !== -1 ? c.op : def.def;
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
        } else if (c.type === 'daysSince') {
            x.field = str(c.field).trim() || 'createdAt';
            if (!DATE_FIELDS[x.field] && !/^사건\../.test(x.field)) x.field = 'createdAt';
            var d = parseInt(c.value, 10);
            x.value = isNaN(d) || d < 0 ? 0 : d;
        } else if (c.type === 'stageInserted') {
            x.stageId = str(c.stageId).trim();
            x.value = c.value !== false;
            if (!x.stageId) return null;
        } else if (c.type === 'ref') {
            x.id = str(c.id).trim();
            if (!x.id) return null;
        } else {
            // 비교형: clue·charge·status·text(사건 글자 칸)·field(사건공통/관계인 필드)
            if (c.type === 'text') x.field = TEXT_FIELDS[c.field] ? c.field : 'crimeFact';
            if (c.type === 'field') {
                x.role = str(c.role).trim() || '사건';
                x.field = str(c.field).trim();
                if (!x.field) return null;
            }
            x.value = str(c.value).trim();
            if (!x.value && NO_VALUE_OPS.indexOf(x.op) === -1) return null;
        }
        return x;
    }

    /** 사건 → 조건 판단용 값. caseObj/template 는 case-note 정식 모양(DBCore 정규화 결과). opts.today = 'YYYY-MM-DD'(없으면 오늘) */
    function caseContext(caseObj, template, opts) {
        var D = core();
        var c = isObj(caseObj) ? caseObj : {};
        var people = arr(c.people).filter(isObj).map(function (p) {
            var info = D.roleInfo(template, p.role);
            var fields = D.effectivePersonFields(p, template);
            var get = function (name) { var f = fields.filter(function (x) { return x.name === name && x.value.trim(); })[0]; return f ? f.value.trim() : ''; };
            return { role: p.role, roleLabel: info ? info.label : '', name: get('이름'), fields: fields, get: get };
        });
        var casePerson = people.filter(function (p) { return p.role === 'case'; })[0];
        var inserted = {};
        [arr(c.checklist), arr(c.schedules), arr(c.forms)].forEach(function (list) {
            list.forEach(function (it) { if (isObj(it) && isObj(it.wf) && it.wf.stageId) inserted[it.wf.stageId] = true; });
        });
        var today = (opts && parseDate(opts.today)) || (function () { var d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate()); })();
        return {
            clue: casePerson ? casePerson.get('접수단서') : '',
            charge: str(c.charge).trim(),
            status: str(c.status),
            texts: { title: str(c.title), charge: str(c.charge), crimeFact: str(c.crimeFact), reference: str(c.reference), remarks: str(c.remarks) },
            caseField: function (name) { return casePerson ? casePerson.get(name) : ''; },
            createdAt: str(c.createdAt), updatedAt: str(c.updatedAt),
            people: people.filter(function (p) { return p.role !== 'case'; }),
            checklist: arr(c.checklist).filter(isObj).map(function (it) { return { text: str(it.text).trim(), done: !!it.done }; }),
            inserted: inserted,
            today: today,
            lib: (opts && opts.lib) || []
        };
    }

    function libFind(lib, id) { return arr(lib).filter(function (x) { return isObj(x) && x.id === id; })[0] || null; }

    /** 조건 평가. null = 참. ctx = caseContext 결과. lib = 조건 부품 목록(묶음의 conditions; 없으면 ctx.lib) */
    function evalCondition(cond, ctx, lib) {
        var c = normalizeCondition(cond);
        return c === null ? true : evalNorm(c, ctx, lib || ctx.lib || [], 0);
    }
    function evalNorm(c, ctx, lib, depth) {
        if (depth > 20) return false;   // 조건 부품이 서로를 부르는 순환 방지
        if (c.all) return c.all.every(function (x) { return evalNorm(x, ctx, lib, depth); });
        if (c.any) return c.any.some(function (x) { return evalNorm(x, ctx, lib, depth); });
        if (c.not) return !evalNorm(c.not, ctx, lib, depth);
        switch (c.type) {
            case 'clue': return compare(ctx.clue, c.op, c.value);
            case 'charge': return compare(ctx.charge, c.op, c.value);
            case 'status': return compare(ctx.status, c.op, c.value);
            case 'text': return compare(ctx.texts[c.field], c.op, c.value);
            case 'field': {
                if (c.role === '사건') return compare(ctx.caseField(c.field), c.op, c.value);
                var ps = ctx.people.filter(function (p) { return p.roleLabel === c.role; });
                if (!ps.length) return compare('', c.op, c.value);
                return ps.some(function (p) { return compare(p.get(c.field), c.op, c.value); });   // 그 분류 중 한 사람이라도
            }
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
            case 'daysSince': {
                var src = c.field === 'createdAt' ? ctx.createdAt : c.field === 'updatedAt' ? ctx.updatedAt : ctx.caseField(c.field.slice(3));
                var d = parseDate(src);
                if (!d) return false;
                var days = Math.floor((ctx.today - d) / 86400000);
                return c.op === 'lte' ? days <= c.value : days >= c.value;
            }
            case 'stageInserted': return !!ctx.inserted[c.stageId] === c.value;
            case 'ref': {
                var p = libFind(lib, c.id);
                var inner = p ? normalizeCondition(p.cond) : null;
                if (!p) return false;
                return inner === null ? true : evalNorm(inner, ctx, lib, depth + 1);
            }
        }
        return false;
    }

    /** 조건 → 사람이 읽는 문장 (화면 표시용). lib = 조건 부품 목록(이름 표시), stageName(id) = 단계 이름 찾기 */
    function describeCondition(cond, lib, stageName) {
        var c = normalizeCondition(cond);
        return c === null ? '조건 없음' : describeNorm(c, lib || [], stageName);
    }
    function describeNorm(c, lib, stageName) {
        var w = function (x) { return (x.all || x.any) ? '(' + describeNorm(x, lib, stageName) + ')' : describeNorm(x, lib, stageName); };
        if (c.all) return c.all.map(w).join(' 그리고 ');
        if (c.any) return c.any.map(w).join(' 또는 ');
        if (c.not) return '아님(' + describeNorm(c.not, lib, stageName) + ')';
        var cmp = function (subject) {
            if (NO_VALUE_OPS.indexOf(c.op) !== -1) return subject + ' ' + OPS[c.op];
            if (c.op === 'eq') return subject + ' = ' + c.value;
            if (c.op === 'ne') return subject + ' ≠ ' + c.value;
            if (c.op === 'in') return subject + ' ∈ {' + splitList(c.value).join(', ') + '}';
            return subject + ' ' + c.value + ' ' + OPS[c.op];
        };
        switch (c.type) {
            case 'clue': return c.op === 'eq' ? '접수단서가 ' + c.value : c.op === 'ne' ? '접수단서가 ' + c.value + '이(가) 아님' : cmp('접수단서');
            case 'charge': return c.op === 'includes' ? '죄명이 ' + c.value + ' 포함' : c.op === 'eq' ? '죄명이 ' + c.value : cmp('죄명');
            case 'status': return cmp('상태');
            case 'text': return cmp(TEXT_FIELDS[c.field]);
            case 'field': return cmp(c.role + '.' + c.field + (c.role === '사건' ? '' : '(한 명이라도)'));
            case 'roleCount': return c.role + ' ' + c.value + '명' + (c.op === 'eq' ? '' : c.op === 'lte' ? ' 이하' : ' 이상');
            case 'suspectIdentified': return c.roles.join('·') + (c.value ? ' 특정됨' : ' 특정 안 됨');
            case 'checklistDone': return '할 일 "' + c.text + '" ' + (c.value ? '완료' : '미완료');
            case 'daysSince': return (DATE_FIELDS[c.field] || c.field) + '로부터 ' + c.value + '일 ' + (c.op === 'lte' ? '이내' : '이상 지남');
            case 'stageInserted': return '단계 "' + ((stageName && stageName(c.stageId)) || c.stageId) + '" 항목을 ' + (c.value ? '넣었음' : '안 넣었음');
            case 'ref': { var p = libFind(lib, c.id); return '「' + (p ? p.name : '없는 조건 부품') + '」'; }
        }
        return '';
    }

    /** 조건 안의 단계 참조(stageInserted)를 map 으로 바꾼 새 조건(부품 복사용). map 에 없는 id 는 그대로 */
    function mapCondStages(c, map) {
        if (!isObj(c)) return c;
        if (Array.isArray(c.all)) return { all: c.all.map(function (x) { return mapCondStages(x, map); }) };
        if (Array.isArray(c.any)) return { any: c.any.map(function (x) { return mapCondStages(x, map); }) };
        if (c.not !== undefined) return { not: mapCondStages(c.not, map) };
        var x = Object.assign({}, c);
        if (x.type === 'stageInserted' && map[x.stageId]) x.stageId = map[x.stageId];
        return x;
    }
    /** 조건이 부르는 조건 부품 id 목록 */
    function condRefs(c, out) {
        out = out || [];
        if (!isObj(c)) return out;
        if (Array.isArray(c.all)) c.all.forEach(function (x) { condRefs(x, out); });
        else if (Array.isArray(c.any)) c.any.forEach(function (x) { condRefs(x, out); });
        else if (c.not !== undefined) condRefs(c.not, out);
        else if (c.type === 'ref' && c.id && out.indexOf(c.id) === -1) out.push(c.id);
        return out;
    }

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
        // 조건 부품(연결 방식 — { type:'ref', id } 로 부름, 한 번 고치면 쓰는 곳 전부 반영)
        var seenC = {};
        b.conditions = arr(b.conditions).filter(isObj).map(function (x) {
            var o = Object.assign({}, x);
            o.id = str(o.id) || uid('cond');
            if (seenC[o.id]) o.id = uid('cond');
            seenC[o.id] = true;
            o.name = str(o.name) || '이름 없는 조건';
            o.memo = str(o.memo);
            o.cond = normalizeCondition(o.cond);
            return o;
        });
        // 단계 부품(복사 방식 — 넣으면 보통 단계가 되고 fromPart 표시만 남음)
        var seenP = {};
        b.parts = arr(b.parts).filter(isObj).map(function (x) {
            var o = normalizeWorkflow(x);   // rev = 부품 수정 번호(덮어쓰면 +1, 넣은 곳은 partRev 와 비교)
            delete o.appliesWhen;
            if (!x.id || seenP[o.id]) o.id = uid('part');
            seenP[o.id] = true;
            o.name = str(x.name) || '이름 없는 부품';
            o.updatedAt = str(x.updatedAt);
            return o;
        });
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
            var condIds = b.conditions.map(function (x) { return x.id; });
            var checkRefs = function (cond, stageId, where) {
                condRefs(cond).forEach(function (id) { if (condIds.indexOf(id) === -1) add('error', stageId, where + ': 없는 조건 부품을 부릅니다(' + id + ').'); });
            };
            checkRefs(w.appliesWhen, '', '추천할 사건 조건');
            w.stages.forEach(function (s) { s.next.forEach(function (n) { checkRefs(n.when, s.id, '단계 "' + s.name + '" 화살표 조건'); }); });
        });
        // 조건 부품: 없는 부품 부름, 서로 부르는 순환
        var condById = {};
        b.conditions.forEach(function (x) { condById[x.id] = x; });
        b.conditions.forEach(function (x) {
            condRefs(x.cond).forEach(function (id) { if (!condById[id]) out.push({ level: 'error', workflowId: '', stageId: '', msg: '[조건 부품 ' + x.name + '] 없는 조건 부품을 부릅니다(' + id + ').' }); });
            var seen = {}, stack = condRefs(x.cond).slice(), loop = false;
            while (stack.length && !loop) {
                var id = stack.pop();
                if (id === x.id) loop = true;
                if (seen[id] || !condById[id]) continue;
                seen[id] = true;
                stack = stack.concat(condRefs(condById[id].cond));
            }
            if (loop) out.push({ level: 'error', workflowId: '', stageId: '', msg: '[조건 부품 ' + x.name + '] 자기 자신을 (돌고 돌아) 부릅니다.' });
        });
        b.parts.forEach(function (pt) {
            pt.stages.forEach(function (s) {
                s.formIds.forEach(function (fid) { if (formIds.indexOf(fid) === -1) out.push({ level: 'warn', workflowId: '', stageId: '', msg: '[단계 부품 ' + pt.name + '] 단계 "' + s.name + '": 없는 서식을 가리킵니다(' + fid + ').' }); });
            });
        });
        return out;
    }

    /* ---------------- 추천 (표시만, 자동 실행 없음) ---------------- */

    /** 사건에 맞는 워크플로 후보. [{ id, name, matched, general }] — 조건에 맞는 것(matched) → 조건 없는 것(general) → 나머지 순 */
    function recommendWorkflows(bundle, caseObj, template) {
        var b = normalizeBundle(bundle);
        var ctx = caseContext(caseObj, template, { lib: b.conditions });
        var list = b.workflows.map(function (w, i) {
            var general = w.appliesWhen === null;
            return { id: w.id, name: w.name, general: general, matched: !general && evalCondition(w.appliesWhen, ctx), order: i };
        });
        var rank = function (x) { return x.matched ? 0 : x.general ? 1 : 2; };
        list.sort(function (a, b2) { return rank(a) - rank(b2) || a.order - b2.order; });
        return list.map(function (x) { return { id: x.id, name: x.name, matched: x.matched, general: x.general }; });
    }

    /** 단계의 다음 화살표들 + 추천 여부. [{ to, toName, label, when, condText, recommended }] — 조건 없는 화살표는 recommended=false */
    /** lib = 묶음의 조건 부품 목록(conditions) — 화살표 조건이 조건 부품을 부를 때 필요 */
    function nextOptions(workflow, stageId, caseObj, template, lib) {
        var w = normalizeWorkflow(workflow);
        var st = w.stages.filter(function (s) { return s.id === stageId; })[0];
        if (!st) return [];
        var ctx = caseContext(caseObj, template, { lib: lib });
        var nameOf = stageNamer(w);
        return st.next.map(function (n) {
            var target = w.stages.filter(function (s) { return s.id === n.to; })[0];
            return { to: n.to, toName: target ? target.name : '(없는 단계)', label: n.label, when: n.when,
                     condText: describeCondition(n.when, lib, nameOf), recommended: n.when !== null && evalCondition(n.when, ctx) };
        });
    }
    function stageNamer(w) { return function (id) { var s = arr(w && w.stages).filter(function (x) { return x.id === id; })[0]; return s ? s.name : ''; }; }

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

    /* ---------------- 단계 부품 (복사 방식, ADR-0004) ----------------
     * 부품 = { id, name, memo, updatedAt, startStageId, stages:[보통 단계] } (묶음의 parts).
     * 넣으면 새 id 의 보통 단계가 되고 단계마다 fromPart = { partId, partName, instanceId, originStageId, partRev } 표시.
     * 부품 원본이 바뀌면(rev 다름 — 같은 이름으로 다시 저장하면 +1) [다시 맞추기](resyncPartInstance)로 그 묶음 안 단계를 원본에 맞춤. */

    /** 워크플로의 고른 단계들 → 부품. 화살표는 고른 단계끼리만 남김. 시작 = 워크플로 시작(고른 경우) → 안쪽에서 들어오는 화살표 없는 단계 → 첫 단계 */
    function makePart(workflow, stageIds, opts) {
        var w = normalizeWorkflow(workflow);
        var ids = arr(stageIds);
        var stages = w.stages.filter(function (s) { return ids.indexOf(s.id) !== -1; }).map(function (s) {
            var x = clone(s);
            delete x.fromPart;
            x.next = x.next.filter(function (n) { return ids.indexOf(n.to) !== -1; });
            return x;
        });
        var start = ids.indexOf(w.startStageId) !== -1 ? w.startStageId : '';
        if (!start) {
            var incoming = {};
            stages.forEach(function (s) { s.next.forEach(function (n) { incoming[n.to] = true; }); });
            var first = stages.filter(function (s) { return !incoming[s.id]; })[0] || stages[0];
            start = first ? first.id : '';
        }
        return { id: (opts && opts.id) || uid('part'), name: str(opts && opts.name) || '이름 없는 부품', memo: str(opts && opts.memo),
                 rev: Math.max(1, parseInt(opts && opts.rev, 10) || 1), updatedAt: (opts && opts.now) || formatNow(), startStageId: start, stages: stages };
    }

    /** 부품의 끝 단계(나가는 화살표 없음) */
    function partEnds(part) { return arr(part && part.stages).filter(function (s) { return !arr(s.next).length; }); }

    function copyPartStages(part, instanceId) {
        var map = {};
        part.stages.forEach(function (s) { map[s.id] = uid('stage'); });
        var stages = part.stages.map(function (s) {
            var x = clone(s);
            x.id = map[s.id];
            x.next = x.next.map(function (n) { return Object.assign({}, n, { to: map[n.to] || n.to, when: mapCondStages(n.when, map) }); });
            x.fromPart = { partId: part.id, partName: part.name, instanceId: instanceId, originStageId: s.id, partRev: part.rev };
            return x;
        });
        return { stages: stages, map: map };
    }

    /** 부품 넣기(Q6). opts.fromStageId: 그 단계 → 부품 시작 화살표, opts.endLinks: { 부품 끝 단계 id: 이어질 단계 id }.
     *  { bundle(새 묶음), stageIds(넣은 단계), startStageId } */
    function insertPart(bundle, wfId, partId, opts) {
        var b = normalizeBundle(bundle);
        var w = b.workflows.filter(function (x) { return x.id === wfId; })[0];
        var part = b.parts.filter(function (x) { return x.id === partId; })[0];
        if (!w || !part) throw new Error('워크플로나 부품이 없습니다.');
        var cp = copyPartStages(part, uid('pi'));
        w.stages = w.stages.concat(cp.stages);
        var start = cp.map[part.startStageId] || (cp.stages[0] ? cp.stages[0].id : '');
        var from = opts && opts.fromStageId ? w.stages.filter(function (s) { return s.id === opts.fromStageId; })[0] : null;
        if (from && start) from.next.push({ to: start, label: '', when: null });
        var links = (opts && opts.endLinks) || {};
        Object.keys(links).forEach(function (origin) {
            var s = w.stages.filter(function (x) { return x.id === cp.map[origin]; })[0];
            if (s && links[origin] && w.stages.some(function (x) { return x.id === links[origin]; })) s.next.push({ to: links[origin], label: '', when: null });
        });
        if (!w.startStageId) w.startStageId = start;
        return { bundle: b, stageIds: cp.stages.map(function (s) { return s.id; }), startStageId: start };
    }

    /** 워크플로 안의 부품 묶음들 [{ instanceId, partId, partName, stageIds, partMissing, outdated }] */
    function partInstances(bundle, wfId) {
        var b = normalizeBundle(bundle);
        var w = b.workflows.filter(function (x) { return x.id === wfId; })[0];
        var res = {}, order = [];
        arr(w && w.stages).forEach(function (s) {
            var fp = isObj(s.fromPart) ? s.fromPart : null;
            if (!fp || !fp.instanceId) return;
            if (!res[fp.instanceId]) {
                var part = b.parts.filter(function (x) { return x.id === fp.partId; })[0];
                res[fp.instanceId] = { instanceId: fp.instanceId, partId: fp.partId, partName: part ? part.name : str(fp.partName), stageIds: [],
                                       partMissing: !part, outdated: !!part && part.rev !== fp.partRev };
                order.push(fp.instanceId);
            }
            res[fp.instanceId].stageIds.push(s.id);
        });
        return order.map(function (k) { return res[k]; });
    }

    /** 다시 맞추기: 그 묶음의 단계 내용·안쪽 화살표를 부품 원본대로. 바깥으로 나가는 화살표·바깥에서 오는 화살표는 유지.
     *  부품에 새로 생긴 단계는 추가, 부품에서 빠진 단계는 삭제(그 단계로 오는 화살표도). 새 묶음을 돌려줌 */
    function resyncPartInstance(bundle, wfId, instanceId) {
        var b = normalizeBundle(bundle);
        var w = b.workflows.filter(function (x) { return x.id === wfId; })[0];
        if (!w) return b;
        var mine = w.stages.filter(function (s) { return isObj(s.fromPart) && s.fromPart.instanceId === instanceId; });
        if (!mine.length) return b;
        var part = b.parts.filter(function (x) { return x.id === mine[0].fromPart.partId; })[0];
        if (!part) return b;
        var map = {};   // 부품 단계 id → 워크플로 단계 id
        mine.forEach(function (s) { map[s.fromPart.originStageId] = s.id; });
        part.stages.forEach(function (ps) { if (!map[ps.id]) map[ps.id] = uid('stage'); });
        var mineIds = mine.map(function (s) { return s.id; });
        var keep = part.stages.map(function (ps) { return map[ps.id]; });
        var removed = mineIds.filter(function (id) { return keep.indexOf(id) === -1; });
        var fresh = part.stages.map(function (ps) {
            var old = w.stages.filter(function (s) { return s.id === map[ps.id]; })[0];
            var x = clone(ps);
            x.id = map[ps.id];
            var inner = x.next.map(function (n) { return Object.assign({}, n, { to: map[n.to] || n.to, when: mapCondStages(n.when, map) }); });
            var outer = old ? old.next.filter(function (n) { return mineIds.indexOf(n.to) === -1; }) : [];
            x.next = inner.concat(outer);
            x.fromPart = { partId: part.id, partName: part.name, instanceId: instanceId, originStageId: ps.id, partRev: part.rev };
            return x;
        });
        var firstIdx = w.stages.indexOf(mine[0]);
        var rest = w.stages.filter(function (s) { return mineIds.indexOf(s.id) === -1; });
        rest.forEach(function (s) { s.next = s.next.filter(function (n) { return removed.indexOf(n.to) === -1; }); });
        rest.splice(Math.min(firstIdx, rest.length), 0, fresh[0]);
        w.stages = rest.slice(0, Math.min(firstIdx, rest.length) + 1).concat(fresh.slice(1), rest.slice(Math.min(firstIdx, rest.length) + 1));
        if (removed.indexOf(w.startStageId) !== -1) w.startStageId = w.stages[0] ? w.stages[0].id : '';
        return b;
    }

    /** 다른 워크플로 파일에서 부품 가져오기: 부품 + 그 부품이 쓰는 서식·조건 부품. 같은 id 인데 내용이 다르면 새 id 로.
     *  { bundle, parts, forms, conditions } (가져온 수) */
    function importParts(bundle, other, partIds) {
        var b = normalizeBundle(bundle), o = normalizeBundle(other);
        var res = { parts: 0, forms: 0, conditions: 0 };
        var formMap = {}, condMap = {};
        var same = function (x, y) { return JSON.stringify(x) === JSON.stringify(y); };
        var bringForm = function (id) {
            if (formMap[id] !== undefined) return formMap[id];
            var f = o.forms.filter(function (x) { return x.id === id; })[0];
            if (!f) return (formMap[id] = id);
            var mine = b.forms.filter(function (x) { return x.id === id; })[0]
                || b.forms.filter(function (x) { return x.title === f.title && x.content === f.content; })[0];
            if (mine && mine.title === f.title && mine.content === f.content) return (formMap[id] = mine.id);
            var nf = clone(f);
            if (b.forms.some(function (x) { return x.id === nf.id; })) nf.id = uid('wform');
            b.forms.push(nf); res.forms++;
            return (formMap[id] = nf.id);
        };
        var remapRefs = function (c) {
            if (!isObj(c)) return c;
            if (Array.isArray(c.all)) return { all: c.all.map(remapRefs) };
            if (Array.isArray(c.any)) return { any: c.any.map(remapRefs) };
            if (c.not !== undefined) return { not: remapRefs(c.not) };
            if (c.type === 'ref') return Object.assign({}, c, { id: bringCond(c.id) });
            return c;
        };
        var bringCond = function (id) {
            if (condMap[id] !== undefined) return condMap[id];
            var x = o.conditions.filter(function (y) { return y.id === id; })[0];
            if (!x) return (condMap[id] = id);
            condMap[id] = id;   // 순환 대비 임시
            var nc = clone(x);
            nc.cond = remapRefs(nc.cond);
            var mine = b.conditions.filter(function (y) { return y.id === id; })[0];
            if (mine && same(mine.cond, nc.cond)) return (condMap[id] = mine.id);
            if (mine) nc.id = uid('cond');
            b.conditions.push(nc); res.conditions++;
            return (condMap[id] = nc.id);
        };
        o.parts.filter(function (pt) { return arr(partIds).indexOf(pt.id) !== -1; }).forEach(function (pt) {
            var np = clone(pt);
            np.stages.forEach(function (s) {
                s.formIds = s.formIds.map(bringForm);
                s.next.forEach(function (n) { n.when = remapRefs(n.when); });
            });
            var mine = b.parts.filter(function (x) { return x.id === np.id; })[0];
            if (mine && mine.rev === np.rev && same(mine.stages, np.stages)) return;
            if (mine) { np.id = uid('part'); np.name = np.name + ' (가져옴)'; }
            b.parts.push(np); res.parts++;
        });
        res.bundle = b;
        return res;
    }

    /** 조건 부품을 쓰는 곳 [문장] (삭제 확인용) */
    function conditionUsers(bundle, condId) {
        var b = normalizeBundle(bundle), out = [];
        b.workflows.forEach(function (w) {
            if (condRefs(w.appliesWhen).indexOf(condId) !== -1) out.push(w.name + ' › 추천할 사건');
            w.stages.forEach(function (s) { s.next.forEach(function (n) { if (condRefs(n.when).indexOf(condId) !== -1) out.push(w.name + ' › ' + s.name + ' 화살표'); }); });
        });
        b.parts.forEach(function (pt) { pt.stages.forEach(function (s) { s.next.forEach(function (n) { if (condRefs(n.when).indexOf(condId) !== -1) out.push('부품 ' + pt.name + ' › ' + s.name); }); }); });
        b.conditions.forEach(function (x) { if (x.id !== condId && condRefs(x.cond).indexOf(condId) !== -1) out.push('조건 부품 ' + x.name); });
        return out;
    }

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
        OPS: OPS, COMPARE_OPS: COMPARE_OPS, TEXT_FIELDS: TEXT_FIELDS, DATE_FIELDS: DATE_FIELDS, parseNumber: parseNumber, condRefs: condRefs, mapCondStages: mapCondStages,
        makePart: makePart, partEnds: partEnds, insertPart: insertPart, partInstances: partInstances, resyncPartInstance: resyncPartInstance,
        importParts: importParts, conditionUsers: conditionUsers, stageNamer: stageNamer,
        normalizeBundle: normalizeBundle, validateBundle: validateBundle, emptyBundle: emptyBundle,
        recommendWorkflows: recommendWorkflows, nextOptions: nextOptions, previewForm: previewForm,
        formsFromCaseNote: formsFromCaseNote, diffForms: diffForms, applyFormDiff: applyFormDiff,
        prepareExport: prepareExport, uid: uid,
        layoutGraph: layoutGraph,
        isBundle: isBundle, bundleImpact: bundleImpact, caseWorkflowState: caseWorkflowState, insertedKeys: insertedKeys,
        stageItems: stageItems, makeCaseItem: makeCaseItem, sourceStageName: sourceStageName, addDays: addDays
    };
})();
