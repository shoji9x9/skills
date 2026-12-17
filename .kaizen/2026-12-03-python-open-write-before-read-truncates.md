---
date: 2026-12-03
type: doc
priority: medium
confidence: high
status: forgotten
applied-to: []
session: claude-code
---

# 置換のスクリプトは、ファイルを読んでから書き込み用に開く

## 事象

Issue #1210 の pr-2 で、4 つの `evals.json` に `split: judge` を足す python のスクリプトを書いた。
書き戻す行を `open(p, "w").write(ins(open(p).read(), i))` と 1 行で書いた。
python は `open(p, "w")` を先に評価してファイルを空にし、その後で読むので、`ins` は空の文字列を受け取った。
`assert` が該当なしで止めたが、`evals/current-environment-bootstrap/evals.json` は 0 バイトになっていた。
`git checkout HEAD --` で戻し、読み込みを先にした書き方でやり直した。commit の前に気づいた。

## 根本原因

- なぜ空になったか → 書き込み用に開く式が、同じファイルを読む式より先に評価された
- なぜその書き方をしたか → 置換を 1 行で書こうとし、読みと書きを 1 つの式に入れた
- なぜ気づくのが遅れたか → `assert` の失敗を、置換の文字列が合わないためだと読み、ファイルの中身を確かめなかった

## 根拠

確信度は high。`ls -la` でファイルが 0 バイトで、更新時刻がスクリプトを実行した時刻だった。
python の評価順（メソッドを呼ぶ前に、レシーバーの `open(p, "w")` を評価する）で説明でき、読みを先にした書き方では起きなかった。
KEDB 照合（「置換」と「書き戻し」）で、`docs/agent-workflow.md`「複数の置換をまとめたスクリプトは、置換ごとにファイルに書き戻す」が近い。ただし、読みと書きの順序は扱っていない。

## 既存の規約

- 扱い: なし
- 場所: `AGENTS.md`「編集」の「複数の置換をまとめたスクリプトは、置換ごとにファイルへ書き戻し」。読みと書きの順序は書いていない
- 照合した範囲: `AGENTS.md`・`docs/agent-workflow.md`・`.kaizen/` を「書き戻」「open(」で検索した

## 食い違い

- 相手: なし
- 判断: なし

## 提案

`docs/agent-workflow.md`「複数の置換をまとめたスクリプトは、置換ごとにファイルに書き戻す」に、読み込みを書き込み用に開くより前の文に分ける（`s = open(p).read()` の後に `with open(p, "w")`）と足す。

- `assert` で止まったら、置換の文字列を直す前に、対象のファイルの大きさと `git diff` を確かめる
- 機構は作らない（同じ誤りの記録はこの 1 件だけ）
