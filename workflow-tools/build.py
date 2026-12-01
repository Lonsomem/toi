#!/usr/bin/env python3
"""workflow-tools/src 의 조각 + case-note.html 의 <script id="db-core"> 를 합쳐 workflow-builder.html 을 만든다.
또 wf-core.js 를 case-note.html 의 <script id="wf-core"> 에 그대로 복사한다(🧭 팝업용, 원본은 wf-core.js 하나).
사용: python3 workflow-tools/build.py   (case-note.html 의 db-core 또는 wf-core.js 를 바꿨으면 반드시 다시 실행)
설계: docs/workflow.md, ADR-0003"""
import os, re
base = os.path.dirname(os.path.abspath(__file__))
root = os.path.dirname(base)
rd = lambda *p: open(os.path.join(*p), encoding='utf-8').read()

def safe(js):
    # 인라인 <script> 안에서 HTML 파서가 오해할 수 있는 시퀀스 방지
    assert '</script' not in js.lower(), '</script 시퀀스 발견'
    return js

note_path = os.path.join(root, 'case-note.html')
# case-note.html 은 바이트 그대로 다룬다(줄바꿈·한글 보존), <script id="wf-core"> 블록만 교체
note_bytes = open(note_path, 'rb').read()
wfcore = rd(base, 'src', 'wf-core.js')
mw = re.search(rb'(<script id="wf-core">\n)(.*?)(</script>)', note_bytes, re.S)
assert mw, 'case-note.html 에서 <script id="wf-core"> 를 찾지 못함'
new_note = note_bytes[:mw.start(2)] + safe(wfcore).encode('utf-8') + note_bytes[mw.end(2):]
if new_note != note_bytes:
    open(note_path, 'wb').write(new_note)
    print('case-note.html wf-core 갱신')
note = new_note.decode('utf-8')
m = re.search(r'<script id="db-core">\n?(.*?)</script>', note, re.S)
assert m, 'case-note.html 에서 <script id="db-core"> 를 찾지 못함'
dbcore = m.group(1)

html = rd(base, 'src', 'builder.template.html')
for k, v in {'DBCORE': dbcore, 'WFCORE': wfcore, 'UI': rd(base, 'src', 'builder-ui.js')}.items():
    tag = '/*@@%s@@*/' % k
    assert tag in html, tag
    html = html.replace(tag, safe(v))
out = os.path.join(root, 'workflow-builder.html')
open(out, 'w', encoding='utf-8', newline='\n').write(html)
print('workflow-builder.html', len(html.encode('utf-8')) // 1024, 'KB')
