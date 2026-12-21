---
date: 2026-12-08
type: skill
priority: medium
confidence: medium
status: forgotten
applied-to: []
session: claude-code
---

# 常に読む文書から rule へ規約を移すときに、規約が当たるファイルを挙げずに移す先の paths を決めた

## 事象

PR #1244 で、`AGENTS.md` の「実行中のセッション自身をチェックする仕組みの範囲を広げるとき」の箇条を、`.agents/rules/check-cost-benefit.md` へ移した。
レビューは、PreToolUse から起動する Hook のスクリプト 4 つのうち 3 つ（`skills/*/scripts/` の `*-gate.sh`・`*-guard.sh`）が、この rule の paths に当たらないと指摘した。
そのスクリプトを直す作業では、移した規約が読み込まれなくなっていた。paths を足して直し、レビューを 1 往復やり直した。

## 根本原因

移す先は、規約の話題（チェックを作る）が rule の題と合うかで選び、規約が当たる作業で触るファイルを挙げて paths と突き合わせなかった。
なぜ突き合わせなかったか。常に読む文書にあった規約は、どのファイルを触っても読まれていたので、当たるファイルを挙げる必要がそれまで無かった。
なぜ手順に無かったか。rule の paths を「最小の範囲で切る」基準はあるが、既にある規約を rule へ移すときに、移す前に読まれていた場面が移した後も読まれるかを確かめる手順が無い。

## 根拠

確信度の理由: 1 回の観測だが、レビューが当たらないファイルを名指しし、paths を足して直したので、原因を 1 つに絞れている。
レビュー（claude-code-action、effort high）の指摘で気付いた。KEDB 照合（「rule paths」「読み込まれ 移す」）で、同じ原因の学びは見つからなかった。

## 既存の規約

- 扱い: なし
- 場所: なし（`skills/multiagent-setup/references/component-selection.md` は paths を最小の範囲で切ると書くが、移すときの突き合わせは扱わない）
- 照合した範囲: `skills/multiagent-setup/references/component-selection.md`・`rules.md`、`.agents/rules/doc-altitude.md`、`AGENTS.md`「編集」を「paths」「移す」で検索した

## 食い違い

- 相手: なし
- 判断: なし

## 提案

常に読む文書から rule へ規約を移すときは、その規約が当たる作業で触るファイル（Hook・チェック・設定のスクリプトなど）を grep で挙げ、すべてが移す先の paths に当たることを確かめてから移す。

- 適用先は `multiagent-setup` の `references/component-selection.md` の、rule にすると決めた後の段落にする。
- 当たらないファイルがあれば、paths を足すか、別の rule に置くか、常に読む文書に残すかを選ぶ。
