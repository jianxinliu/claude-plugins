#!/usr/bin/env python3
"""从本机会话记录里找「纠正」信号，供 /flow:dream 整理规则用。

三类来源：
  human  用户亲手发的消息（记录里 origin.kind == "human"；旧版客户端没有 origin，按非系统注入判断）
  peer   别的会话转来的消息（origin.kind == "peer"，正文在 <cross-session-message> 里），
         例如项目经理转达的纠正
  self   助手自己承认说错、更正的话（assistant 的文字块）

只输出每条命中的前若干字，并把形似密钥的串换成 <略>；不输出整段原文。
用法：python3 -I scan_signals.py [--days 7] [--root ~/.claude/projects] [--max-chars 160]
"""
import argparse
import glob
import json
import os
import re
import sys
import time

HUMAN_PAT = re.compile(
    r'又犯|又错|你又|怎么又|别再|不要再|纠正|我说过|说过了|不对|错了|搞错|你不会自己|为什么不|不是让你|没让你|谁让你|不是这样|应该先'
)
PEER_PAT = re.compile(r'更正|纠正|说错|不对|错了|搞错|别再|不要再|被指出|指出|发现.{0,6}(问题|错)|违反')
SELF_PAT = re.compile(r'更正|说错了|这是错的|说法不对|搞错了|我之前说.{0,20}(不对|错)|改正|被纠正')

# 剥掉系统注入的块，只留人写的部分；同一个文本块里常常是「提醒 + 用户原话」
STRIP_BLOCKS = re.compile(
    r'<(system-reminder|task-notification|local-command-[a-z]+|command-[a-z]+|ide_[a-z_]+)\b[^>]*>.*?</\1>',
    re.S,
)
# 会话压缩后的续写摘要、开新会话时带过去的背景简报，都不是用户当时说的话
NOT_SPOKEN = re.compile(r'^\s*(This session is being continued from a previous conversation|Background \(from the session)')
PEER_BODY = re.compile(r'<cross-session-message\b[^>]*>(.*?)</cross-session-message>', re.S)
SECRET = re.compile(
    r'-----BEGIN [A-Z ]*PRIVATE KEY-----|AKIA[0-9A-Z]{16}|sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}'
    r'|xox[abp]-[A-Za-z0-9-]{10,}|[A-Za-z0-9+/_-]{40,}'
)


def texts_of(content):
    if isinstance(content, str):
        return [content]
    out = []
    for b in content or []:
        if isinstance(b, dict) and b.get('type') == 'text':
            out.append(b.get('text', ''))
    return out


def clean(text, max_chars):
    text = SECRET.sub('<略>', text)
    return re.sub(r'\s+', ' ', text).strip()[:max_chars]


def scan_file(path, since, max_chars):
    proj = os.path.basename(os.path.dirname(path))
    proj = re.sub(r'^-Users-[^-]+-(workspace-)?', '', proj) or proj
    session = os.path.splitext(os.path.basename(path))[0][:8]
    with open(path, encoding='utf-8', errors='replace') as fh:
        for line in fh:
            # 先粗筛，省掉大量 api-request、attachment 记录的 JSON 解析
            if '"user"' not in line and '"assistant"' not in line:
                continue
            try:
                rec = json.loads(line)
            except ValueError:
                continue
            ts = rec.get('timestamp') or ''
            if ts and ts < since:
                continue
            if rec.get('isSidechain') or rec.get('isCompactSummary'):
                continue
            kind_type = rec.get('type')
            content = (rec.get('message') or {}).get('content')
            origin = rec.get('origin') or {}
            # 旧版客户端的用户消息没有 origin 字段：不是系统注入（isMeta）、也不是系统来源的，就当作用户原话
            is_human = origin.get('kind') == 'human' or (
                not origin and not rec.get('isMeta') and rec.get('promptSource') != 'system'
            )
            if kind_type == 'user' and is_human:
                for t in texts_of(content):
                    body = STRIP_BLOCKS.sub('', t)
                    if body.strip() and not NOT_SPOKEN.search(body) and HUMAN_PAT.search(body):
                        yield ('human', ts[:16], proj, session, '', clean(body, max_chars))
            elif kind_type == 'user' and origin.get('kind') == 'peer':
                for t in texts_of(content):
                    for body in PEER_BODY.findall(t) or [t]:
                        if PEER_PAT.search(body):
                            yield ('peer', ts[:16], proj, session, str(origin.get('from', ''))[:14], clean(body, max_chars))
            elif kind_type == 'assistant':
                for t in texts_of(content):
                    m = SELF_PAT.search(t)
                    if m:
                        start = max(0, m.start() - 40)
                        yield ('self', ts[:16], proj, session, '', clean(t[start:], max_chars))


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument('--days', type=float, default=7)
    ap.add_argument('--root', default=os.path.expanduser('~/.claude/projects'))
    ap.add_argument('--max-chars', type=int, default=160)
    args = ap.parse_args(argv)
    since_epoch = time.time() - args.days * 86400
    since = time.strftime('%Y-%m-%dT%H:%M', time.gmtime(since_epoch))
    files = [f for f in glob.glob(os.path.join(args.root, '*', '*.jsonl')) if os.path.getmtime(f) >= since_epoch]
    seen, counts = set(), {'human': 0, 'peer': 0, 'self': 0}
    rows = []
    for f in files:
        try:
            for row in scan_file(f, since, args.max_chars):
                key = (row[0], row[5])
                if key in seen:
                    continue
                seen.add(key)
                counts[row[0]] += 1
                rows.append(row)
        except OSError as err:
            print(f'读取失败：{f}：{err}', file=sys.stderr)
    for row in sorted(rows, key=lambda r: (r[0], r[1])):
        print('\t'.join(row))
    print(f'扫描 {len(files)} 份会话记录（近 {args.days:g} 天）：用户 {counts["human"]} 条、'
          f'别的会话转来 {counts["peer"]} 条、助手自我更正 {counts["self"]} 条', file=sys.stderr)
    return 0


if __name__ == '__main__':
    sys.exit(main())
