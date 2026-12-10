---
date: 2026-12-09
type: other
priority: medium
confidence: high
status: applied
applied-to:
  - scripts/tools/reinstall-skill.sh
  - "#1270"
session: agy
---

# Antigravity CLI で reinstall-skill.sh を実行すると gh skill install の対話プロンプトで止まる

## 事象

Antigravity CLI（`agy`）の `run_command` から `bash scripts/tools/reinstall-skill.sh --all` を実行した。最初のスキルのインストール中に `gh skill install` がインストールスコープを選ぶ対話プロンプトを出して停止した。

## 根本原因

1. `scripts/tools/reinstall-skill.sh` の `gh skill install` 呼び出しが `--scope project` を省略している。
2. `gh skill install` は `--scope` を省略すると、標準入力が TTY のときは対話プロンプトを出し、TTY でないときだけデフォルトの `project` を使う。
3. Claude Code の Bash ツールは TTY を割り当てないが、Antigravity CLI の `run_command` は PTY を割り当てるため、同じスクリプトが `agy` でだけ対話プロンプトを出して止まる。

## 根拠

原因を実測で確かめた（`reinstall-skill.sh` の 82 行目に `--scope` が無いこと、`</dev/null` を付けて非 TTY にすると全スキルが対話なしで再インストールされることを確認した）。

- 観測: `agy` の `run_command` で `bash scripts/tools/reinstall-skill.sh --all` を実行した際にスコープ選択プロンプトで止まり、`</dev/null` を付けてやり直したところ終了コード 0 で完了した。
- KEDB 照合: `reinstall-skill`・`gh skill install`・`scope` で照合し、一致する学びは無かった。

## 既存の規約

- 扱い: なし
- 場所: なし
- 照合した範囲: `.kaizen/`（`kaizen-kedb-match.sh`）、`scripts/tools/reinstall-skill.sh`、`docs/skill-development.md`

## 食い違い

- 相手: なし
- 判断: なし

## 提案

scripts/tools/reinstall-skill.sh の gh skill install の呼び出しに --scope project を明示し、PTY を持つ環境でも対話プロンプトを出さずに実行できるようにする。

- 変更対象: `scripts/tools/reinstall-skill.sh` の `gh skill install "./${source_dir}" "${skill_name}" --from-local --agent codex --force` に `--scope project` を足す。
