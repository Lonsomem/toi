#!/usr/bin/env python3
"""workflow-tools/src 의 조각 + case-note.html 의 <script id="db-core"> 를 합쳐 workflow-builder.html 을 만든다.
사용: python3 workflow-tools/build.py   (case-note.html 의 db-core 를 바꿨으면 반드시 다시 실행)
설계: docs/workflow.md, ADR-0003"""
import os, re
base = os.path.dirname(os.path.abspath(__file__))
root = os.path.dirname(base)
rd = lambda *p: open(os.path.join(*p), encoding='utf-8').read()

def safe(js):
    # 인라인 <script> 안에서 HTML 파서가 오해할 수 있는 시퀀스 방지
    assert '</script' not in js.lower(), '</script 시퀀스 발견'
    return js

note = rd(root, 'case-note.html')
m = re.search(r'<script id="db-core">\n?(.*?)</script>', note, re.S)
assert m, 'case-note.html 에서 <script id="db-core"> 를 찾지 못함'
dbcore = m.group(1)

html = rd(base, 'src', 'builder.template.html')
for k, v in {'DBCORE': dbcore, 'WFCORE': rd(base, 'src', 'wf-core.js'), 'UI': rd(base, 'src', 'builder-ui.js')}.items():
    tag = '/*@@%s@@*/' % k
    assert tag in html, tag
    html = html.replace(tag, safe(v))
out = os.path.join(root, 'workflow-builder.html')
open(out, 'w', encoding='utf-8', newline='\n').write(html)
print('workflow-builder.html', len(html.encode('utf-8')) // 1024, 'KB')
