"""/flow:dream 自带脚本的测试。运行：python3 -I -m unittest discover -s plugins/flow/tests"""
import io
import json
import os
import sys
import tempfile
import time
import unittest
from contextlib import redirect_stderr, redirect_stdout

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, '..', 'skills', 'dream', 'scripts'))

import check_preserved  # noqa: E402
import scan_signals  # noqa: E402

NOW = time.strftime('%Y-%m-%dT%H:%M:%S.000Z', time.gmtime())
OLD = '2020-01-01T00:00:00.000Z'


def rec(kind, content, origin=None, ts=NOW, **extra):
    r = {'type': kind, 'timestamp': ts, 'message': {'content': content}}
    if origin is not None:
        r['origin'] = origin
    r.update(extra)
    return json.dumps(r, ensure_ascii=False)


class ScanSignalsTest(unittest.TestCase):
    def run_scan(self, lines, days='7'):
        with tempfile.TemporaryDirectory() as root:
            os.makedirs(os.path.join(root, '-Users-me-workspace-demo'))
            with open(os.path.join(root, '-Users-me-workspace-demo', 'abcdef12-0000.jsonl'), 'w', encoding='utf-8') as fh:
                fh.write('\n'.join(lines) + '\n')
            out, err = io.StringIO(), io.StringIO()
            with redirect_stdout(out), redirect_stderr(err):
                code = scan_signals.main(['--root', root, '--days', days])
            self.assertEqual(code, 0)
            return [l.split('\t') for l in out.getvalue().splitlines()], err.getvalue()

    def test_用户原话和系统提醒在同一个文本块里也能找到(self):
        text = '<system-reminder>Linked sessions now: …</system-reminder>\n你又把检查和推送串在一起了，别再这样'
        rows, err = self.run_scan([rec('user', [{'type': 'text', 'text': text}], {'kind': 'human'})])
        self.assertEqual(len(rows), 1)
        kind, _ts, proj, session, _from, snippet = rows[0]
        self.assertEqual((kind, proj, session), ('human', 'demo', 'abcdef12'))
        self.assertNotIn('system-reminder', snippet)
        self.assertIn('别再这样', snippet)
        self.assertIn('用户 1 条', err)

    def test_没有origin字段的旧记录按用户原话处理_系统注入的不算(self):
        rows, _ = self.run_scan([
            rec('user', '这个说法不对，再查一下', promptSource='sdk'),
            rec('user', '不对的提示（系统注入）', isMeta=True),
            rec('user', '不对，任务通知', promptSource='system'),
        ])
        self.assertEqual([r[5] for r in rows], ['这个说法不对，再查一下'])

    def test_压缩摘要和新会话背景简报不算用户原话(self):
        rows, _ = self.run_scan([
            rec('user', 'This session is being continued from a previous conversation. 用户说不对', {'kind': 'human'}),
            rec('user', 'Background (from the session that started this one): 之前错了', {'kind': 'human'}),
            rec('user', '摘要里说错了', {'kind': 'human'}, isCompactSummary=True),
        ])
        self.assertEqual(rows, [])

    def test_只有系统提醒没有原话时不算(self):
        text = '<system-reminder>不对的说法已更正</system-reminder>'
        rows, _ = self.run_scan([rec('user', text, {'kind': 'human'})])
        self.assertEqual(rows, [])

    def test_别的会话转来的纠正只取消息正文并记下来源(self):
        text = 'Another Claude session sent a message: <cross-session-message from="local_613ad8b8-510b">更正：基线是 63 份，不是 88 份</cross-session-message>'
        rows, _ = self.run_scan([rec('user', text, {'kind': 'peer', 'from': 'local_613ad8b8-510b'}, isMeta=True)])
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0][0], 'peer')
        self.assertEqual(rows[0][4], 'local_613ad8b8')
        self.assertTrue(rows[0][5].startswith('更正'))

    def test_助手自我更正(self):
        rows, _ = self.run_scan([rec('assistant', [{'type': 'text', 'text': '前面我说过 88 份，这是错的，实际是 63 份。'}])])
        self.assertEqual([r[0] for r in rows], ['self'])

    def test_形似密钥的串换成占位符(self):
        # 假密钥在运行时拼出来，免得这行源码被推送前的密钥扫描当成真密钥
        fake_key = 'sk-' + 'abcdefgh' * 3
        rows, _ = self.run_scan([rec('user', f'不对，配置里是 {fake_key} 这个', {'kind': 'human'})])
        self.assertIn('<略>', rows[0][5])
        self.assertNotIn('sk-abcdef', rows[0][5])

    def test_子agent的记录和过期的记录都跳过(self):
        rows, _ = self.run_scan([
            rec('user', '不对', {'kind': 'human'}, isSidechain=True),
            rec('user', '错了', {'kind': 'human'}, ts=OLD),
            rec('user', '你好', {'kind': 'human'}),
        ])
        self.assertEqual(rows, [])

    def test_同样的话只出一次(self):
        line = rec('user', '别再用 -am 提交', {'kind': 'human'})
        rows, _ = self.run_scan([line, line])
        self.assertEqual(len(rows), 1)


class CheckPreservedTest(unittest.TestCase):
    def run_check(self, old, new, archive=''):
        with tempfile.TemporaryDirectory() as d:
            paths = []
            for name, text in (('old.md', old), ('new.md', new), ('lessons.md', archive)):
                p = os.path.join(d, name)
                with open(p, 'w', encoding='utf-8') as fh:
                    fh.write(text)
                paths.append(p)
            out = io.StringIO()
            with redirect_stdout(out):
                code = check_preserved.main(paths)
            return code, out.getvalue()

    def test_丢失的片段列出来且退出码为1(self):
        code, out = self.run_check('用 `git -C <目录> push`，或 `set -o pipefail`', '用 `git -C <目录> push`')
        self.assertEqual(code, 1)
        self.assertIn('丢失\tset -o pipefail', out)

    def test_下沉进档案的不算丢失(self):
        code, out = self.run_check('2026-10-09 写成 `make check; git commit`', '提交以检查通过为条件', '- 写成 `make check; git commit`')
        self.assertEqual(code, 0)
        self.assertIn('档案\tmake check; git commit', out)

    def test_反引号配错截出的半句正文不算代码片段(self):
        old = '用 `cd` 一失败，分号后的命令就落到当前检出上。动手前先 `ls -d`'
        code, out = self.run_check(old, '先 `ls -d`，`cd` 别依赖')
        self.assertEqual(code, 0, out)
        self.assertNotIn('一失败', out)


if __name__ == '__main__':
    unittest.main()
