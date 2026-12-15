---
date: 2026-12-01
type: skill
priority: low
confidence: low
status: forgotten
applied-to: []
session: claude-code
---

# wait-review.sh の出力の読み方を読まずに、独自のループで待ち、スクリプトの不具合と報告した

## 事象

PR #1201 の pr-finalize-loop で、`wait-review.sh` が Codex の進行状況のコメント（状態は Running）を `evidence=bot-comment` として返した。
出力の読み方を確かめずに、その場で書いたループでコメントの状態が変わるのを待った。
さらに、利用者への報告で、スクリプトが Running のコメントを根拠に数えたので直すなら Issue にできると書いた。
スクリプトの先頭のコメントと `references/review-request.md` は、bot-comment の本文を読んで作業中なら `--seen` に渡して呼び直す、と定めていた。

## 根本原因

- なぜ独自のループで待ったか: 返った evidence を、レビューが届いた確定の結果だと読んだ
- なぜそう読んだか: evidence の扱い（本文を読み、作業中なら `--seen` で呼び直す）を、呼ぶ前にも返った後にも読み直さなかった
- なぜ読み直さなかったか: 前の PR で同じスクリプトを使った記憶で進めた。このセッションで観測できたのはここまでで、規約を読んでいたのに従わなかったのかは観測で示せない

## 根拠

1 回の観測で、従わなかった理由を観測で示せないので、確信度は low にした。
KEDB 照合は「Running」と「wait-review」、「--seen」と「wait-review」で一致なし。「同梱のスクリプト」と「待」で当たった 2 件は、eval の prompt と並列のツール呼び出しの話で、原因が違う。

## 既存の規約

- 扱い: 明確
- 場所: `skills/pr-finalize-loop/SKILL.md`「ポーリングと待機」は、同梱のスクリプトがある待ちをその場で書かないと定める。
  `references/review-request.md`「レビューが現れるのを待つ」は、完了でない evidence の行を `--seen` に渡して呼び直すと定める
- 照合した範囲: `skills/pr-finalize-loop/` を「--seen」「その場で書かずに」で検索した

## 食い違い

- 相手: なし
- 判断: なし

## 提案

既存の規約に従い、`wait-review.sh` が返した evidence は本文を読んで完了かを確かめ、作業中なら `--seen` に渡して呼び直す。再発したら強制する機構を検討する。

- スクリプトの出力を不具合と報告する前に、そのスクリプトの先頭のコメントと手順書で、出力の読み方を確かめる
