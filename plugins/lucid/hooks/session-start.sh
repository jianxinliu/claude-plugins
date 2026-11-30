#!/bin/sh
# 会话启动、恢复、/clear、压缩后，把常驻写作规则作为附加上下文交给模型。
# 插件自己的 prompt.compose / prompt.context 钩子会被内置安全插件跳过，命令钩子不受影响。
rules="${CLAUDE_PLUGIN_ROOT:-$(dirname "$0")/..}/rules/reply-style.md"
if [ -r "$rules" ]; then
  cat "$rules"
else
  echo "lucid: 找不到常驻规则文件 $rules" >&2
fi
exit 0
