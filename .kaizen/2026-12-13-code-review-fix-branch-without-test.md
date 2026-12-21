---
date: 2026-12-13
type: rule
priority: low
confidence: medium
status: rejected
applied-to: ["rejected: 既存の規約 docs/agent-principles.md が扱う（Issue #1313）"]
session: claude-code
---

# `/code-review --fix` が足した分岐を、テストを足さずに commit した

## 事象

PR #1286 で、`/code-review --fix` が `scripts/orca/setup.sh` に「`timeout` で起動したときだけ、終了コード 124 を上限で切ったと表示する」分岐を足した。
この修正をそのまま commit し、テストを足さなかった。claude-code-action のレビューが、条件を外しても 24 件のテストがすべて通ると指摘し、テストを足すために 1 往復を使った。

## 根本原因

1. なぜテストが無かったか → `/code-review --fix` の修正を、レビューが直した結果として受け取り、自分が新しく足した分岐として扱わなかった。
2. なぜそう扱ったか → 修正はフォークした実行が作業ツリーに書き、こちらは差分を読んで commit しただけで、書いた分岐の状態を作る手順を通らなかった。
3. なぜ手順を通らなかったか → `docs/agent-principles.md`「新しく作った分岐や、新しく受け付ける入力は、その状態を実際に作って確かめる」は分岐を書いた主体を問わない。それなのに、レビューのツールが書いた修正を対象と見なかった ← 根本原因

## 根拠

確信度は medium である。1 回の観測だが、修正の commit（c6a5c15）にテストの変更が無いことを diff で確かめ、条件を外す変異を入れても既存の 24 件が通ることをレビューが示した。
足したテストは、条件を外す変異で失敗することを確かめた。KEDB 照合（「code-review」「分岐」）で一致する学びは無かった。

## 既存の規約

- 扱い: 明確
- 場所: `docs/agent-principles.md`「確かめ方」の「新しく作った分岐や、新しく受け付ける入力は、その状態を実際に作って確かめる」
- 照合した範囲: `docs/agent-principles.md`・`.agents/rules/state-space-and-mutation-proof.md` を「分岐」「code-review」で検索した

## 食い違い

- 相手: なし
- 判断: なし

## 提案

`/code-review --fix` などのツールが足した分岐も自分が足した分岐として扱い、commit の前にその分岐の状態を作るテストを足す。

- 文面の案: `docs/agent-principles.md`「確かめ方」の該当の箇条に、「レビューのツール（`/code-review --fix` など）が書いた修正も含む」と添える。
- 機構は足さない。分岐を足したかを機械で判定する費用が、1 往復の手戻りに見合わない。
