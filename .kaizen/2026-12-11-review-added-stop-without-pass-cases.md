---
date: 2026-12-11
type: rule
priority: medium
confidence: medium
status: applied
applied-to: [.agents/rules/state-space-and-mutation-proof.md]
session: claude-code
---

# レビューの指摘で止める条件を足すときに、通すべき状態を挙げず、既存のワークスペースの削除を止めた

## 事象

PR #1279 の Copilot のレビューで、`.worktreeinclude` で運んだファイルをワークスペースで消したら削除を止めるよう求められ、archive.sh に「primary checkout にだけあるファイルも違いとして扱う」判定を足した。
テストは止める側の 1 件だけを足した。merge の後、`.worktreeinclude` を足す前に作ったワークスペースには運ぶファイルが無いので、そのワークスペースを画面から削除できなくなった。
ワークスペースに無いファイルは消しても何も失わないので、この判定は止めすぎだった。直す PR を別に作った。

## 根本原因

1. なぜ止めすぎたか → 止める条件を足したとき、その条件に当たる正当な状態（運ぶファイルの無いワークスペース）を挙げなかった。
2. なぜ挙げなかったか → 指摘を「安全のための判定を足す」変更として受け、止める側の入力だけをテストにした。
3. なぜ止める側だけで済ませたか → `.agents/rules/state-space-and-mutation-proof.md` §3「落とす入力と同じ数だけ、通すべき入力を挙げる」は scripts/** を触るときに読み込まれる。それでも、レビューの指摘で止める条件を足す場面を、この規則の対象と見なかった ← 根本原因

## 根拠

確信度は medium である。1 回の観測だが、止める条件を足した commit（a01e8b940 の後の 3ab472918）で通す側のテストが無かったことを、diff で確かめた。
KEDB 照合（「レビュー」「指摘」「止めすぎ」と「指摘」「誤検知」）で、`.kaizen/2026-10-27-simplified-check-widened-on-review.md`（forgotten）が近い。あちらは見逃しを塞ぐために判定を広げた事例で、今回は止める条件を足して誤検知を生んだ事例なので、別の記録にした。

## 既存の規約

- 扱い: 明確
- 場所: `.agents/rules/state-space-and-mutation-proof.md` §3「落とす入力と同じ数だけ、通すべき入力を挙げる」
- 照合した範囲: `.agents/rules/`・`docs/agent-principles.md`・pr-finalize-loop の `references/review-response.md` を「過剰」「止めすぎ」で検索した。

## 食い違い

- 相手: なし
- 判断: なし

## 失敗の種類

- 種類: 規則を破る
- 理由: `.agents/rules/state-space-and-mutation-proof.md` §3 を読んでいたが、レビューが安全のために止める条件を求めた場面を例外と見て、通すべき正当な状態を挙げずに止める側のテストだけで終えた

## 提案

レビューの指摘で止める条件（削除・commit・merge を止める判定）を足すときも、その条件に当たる正当な状態（古い形のまま残っている対象、利用者が意図して消したものなど）を挙げ、通ることを期待するテストを同じ commit に足す。

- 反映先: `.agents/rules/state-space-and-mutation-proof.md` §3「落とす入力と同じ数だけ、通すべき入力を挙げる」に、「レビューが安全のために止める条件を求めたときも当てる」と言い訳への答えを 1 行足す。
- 機構は作らない。1 回の観測で、規約の追記で足りる。
