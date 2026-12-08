---
date: 2026-12-01
type: doc
priority: medium
confidence: medium
status: applied
applied-to: [docs/agent-workflow.md, AGENTS.md]
session: claude-code
recurrence-of: [2026-09-23-recommend-before-precedent-survey.md]
---

# 外部ツールを新しい使い方で動かす案を推奨する前に、上流の Issue と実行されるステップを調べる

## 事象

Issue #1184（kaizen-schedule の Codex を access token と Bedrock で動かす）で、起動の形を 2 案で示し、openai/codex-action を openai-api-key なしで使う案を推奨した。
推奨の根拠には、action の実装のうち、自分の仮説に関わる 2 か所（codex-args の検査と、子プロセスへの環境変数の渡し方）だけを使った。
利用者に「その案でも Issue の期待を満たせるのか」と問われて実装を読み直すと、openai-api-key が空でも prompt があれば実行されるステップ（Read server info）が失敗することが分かった。
上流には同じ失敗を報告した open の Issue（openai/codex-action#70）があった。推奨を CLI を直接実行する案に変え、利用者への確認が 1 往復増えた。

## 根本原因

- なぜ推奨が成り立たなかったか → 新しい入力の状態（openai-api-key が空）で実行されるステップを、action.yml の `if` から挙げずに判断した
- なぜ挙げなかったか → 実装を読むことを「調べた」と扱い、仮説を支える箇所を見つけた時点で読むのをやめた。上流の Issue も検索しなかった
- なぜ上流の Issue を検索しなかったか → AGENTS.md の「選択肢を示す前に公開済みの解（上流の対応・Issue）を調べる」を、方針や配置を決める場面の規則と読み、外部ツールを想定外の使い方で動かせるかの判断には当たらないと読んだ。実装を読んだことで、Issue を調べる理由が無いと考えた

## 根拠

確信度は medium である。観測は 1 回だが、上流の Issue を検索していれば #70 が見つかり、推奨しなかったと確かめられる（後で検索して 1 件目に当たった）。
ツールの呼び出しの順序は次のとおりである。action.yml と dist/main.js を読んで推奨した。利用者に問われた後に、action.yml の Read server info の `if` と readServerInfo の実装を読み、続けて上流の Issue を検索して #70 を見つけた。
KEDB 照合では、「推奨」と「外部」で `2026-09-23-recommend-before-precedent-survey.md`（applied）が一致した。
そのノートの根本原因の 1 つ（規律の発動条件を、今の場面に当たらないと読んだ）と同じなので、`recurrence-of` に書いた。applied のノートとの一致なので、確信度は上げていない。

## 既存の規約

- 扱い: 明確
- 場所: `AGENTS.md`「確かめ方」の「方針・配置の選択肢を人に示す前に、同じ問題の公開済みの解（上流の対応・既存のスキル・close したものを含む Issue）…を調べて添える」と、`docs/agent-workflow.md`「方針・配置の選択肢を示す前に、公開済みの解と元の意図を調べる」
- 照合した範囲: `AGENTS.md`・`docs/`・`.agents/rules/`・`skills/kaizen/references/` を「公開済みの解」「上流の Issue」で検索した。`.agents/rules/external-tool-format-verification.md` は、書いた分岐を実測する規則で、推奨の前の調査は扱っていない

## 食い違い

- 相手: なし
- 判断: なし

## 提案

外部ツール（GitHub Actions の action・CLI など）を想定していない入力や使い方で動かす案を推奨する前に、その状態で実行されるステップ（`if` の条件）をすべて挙げ、上流の Issue をその状態の語で検索する。

- `docs/agent-workflow.md`「方針・配置の選択肢を示す前に、公開済みの解と元の意図を調べる」に、この規則が外部ツールを新しい使い方で動かせるかの判断にも当たることを足す。
- 同じ節に、従わないときによく使われる言い訳と、それでも従う理由を足す。
  言い訳は「実装を読んだので Issue を調べる必要は無い」である。実装を読むと、仮説を支える箇所を見つけた時点で読むのをやめやすい。上流の Issue は、仮説と関係なく、その状態で起きた失敗を挙げる。
- `AGENTS.md` の要約の行は、対象を「方針・配置・外部ツールの使い方の選択肢」と読めるように直す。
