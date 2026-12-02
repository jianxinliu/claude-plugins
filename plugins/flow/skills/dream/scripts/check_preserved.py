#!/usr/bin/env python3
"""核对整理后有没有丢东西：旧文件里每个反引号代码片段（命令、路径、参数），
在新文件或教训档案里是否还出现。规则改写了措辞没关系，具体命令丢了要说明去向。

用法：python3 -I check_preserved.py <旧文件> <新文件> [教训档案 ...]
比对时带上反引号找（`x`），免得 `-C`、`&&` 这类短片段在别处随便出现一次就算保留。
输出四组：仍在新文件里的个数；只在档案里的（下沉了）；只以普通文字出现的（要看一眼）；
两处都没有的（要逐条说明理由或补回）。有「两处都没有」的片段时退出码为 1。
"""
import re
import sys

SPAN = re.compile(r'`([^`\n]+)`')
# 反引号配错时会截出半句正文，特征是首尾带空格，或者是含句读的长句；代码里也可能有中文标点，所以短的照样核对
EDGE_SPACE = re.compile(r'^\s|\s$')
SENTENCE = re.compile(r'[，。；！？]')


def is_code(span):
    if len(span) < 2 or EDGE_SPACE.search(span):
        return False
    return not (len(span) > 30 and SENTENCE.search(span))


def code_spans(text):
    spans = set()
    for line in text.splitlines():
        for s in SPAN.findall(line):
            if is_code(s):
                spans.add(s)
    return spans


def main(argv):
    if len(argv) < 2:
        print(__doc__, file=sys.stderr)
        return 2
    def read(path):
        with open(path, encoding='utf-8') as fh:
            return fh.read()
    old, new = read(argv[0]), read(argv[1])
    archive = '\n'.join(read(p) for p in argv[2:])
    spans = sorted(code_spans(old))
    quoted = lambda s: f'`{s}`'
    kept = [s for s in spans if quoted(s) in new]
    archived = [s for s in spans if s not in kept and quoted(s) in archive]
    rest = [s for s in spans if s not in kept and s not in archived]
    as_text = [s for s in rest if s in new or s in archive]
    missing = [s for s in rest if s not in as_text]
    print(f'旧文件代码片段 {len(spans)} 个：仍在新文件 {len(kept)}，只在档案 {len(archived)}，'
          f'只以普通文字出现 {len(as_text)}，两处都没有 {len(missing)}')
    for s in archived:
        print(f'  档案\t{s}')
    for s in as_text:
        print(f'  文字\t{s}')
    for s in missing:
        print(f'  丢失\t{s}')
    return 1 if missing else 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
