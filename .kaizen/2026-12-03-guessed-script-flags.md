---
date: 2026-12-03
type: doc
priority: high
confidence: high
status: pending
applied-to: []
session: claude-code
---

# 同梱スクリプトを初めて呼ぶ前に、使い方の出力を読んでから引数を組み立てる

## 事象

Issue #1206 の作業で、同梱スクリプトの引数を推測で書いて 2 回やり直した。
`check-mutation-proof.ts --only <定義ファイルのパス>` は、`--only` が変異の id を取るので「1 件も選ばれなかった」で終わった。
`resolve-review-tool.sh --cli codex` は、オプションが `--review-tool` なので「不明な引数」で終わった。
どちらも 0 以外の終了コードで止まり、使い方を読んでから呼び直した。

2026-12-14、Issue #1293 の PR #1296 で pr-finalize-loop を始めるとき、`resolve-review-tool.sh --cli claude-code-action` と書き、「不明な引数: --cli」で止まった。前回と同じスクリプトで、同じ誤りである。
この学びはセッション開始時に注入されていたが、呼ぶ前に使い方を読まなかった。

2027-01-02、Issue #1358 の PR #1359 で pr-finalize-loop を始めるとき、`resolve-review-tool.sh claude-code-action` と位置引数で書き、「不明な引数: claude-code-action」で止まった。同じスクリプトで 3 回目である。
エラーに出た使い方に合わせて `--review-tool` を付けると通った。この学びは忘却されていたので、セッション開始時に注入されていなかった。

## 根本原因

- なぜ誤った引数を渡したか → 引数の名前と意味を、スクリプトの使い方を読まずに推測した
- なぜ推測したか → スキルの本文が引数の値の出所（「cli・local・user・repo」の層の名前や「定義」）を書いており、それをそのままオプション名や値と読んだ
- なぜ手順に無かったか → 規約は「外部ツールの形を公式の文書で確かめる」を持つが、リポジトリの中のスクリプトの引数には当てていない

## 根拠

確信度は high。同じスクリプトで同じ原因（層の名前をオプション名と読んだ）の再発を、2026-12-14 に確かめた。
2026-12-03 の時点では medium だった。2 件とも、エラーの出力に正しい使い方が出て、それに合わせて呼び直すと通った。
影響は小さい（どちらも即座に 0 以外で止まり、誤った処理は進まなかった）。
KEDB 照合（「引数」と「usage」）で、同じ事象の記録は見つからなかった。

2026-12-14 の再発は、SKILL.md の「層（cli・local・user・repo・default）」をオプション名と読んだ前回と同じ原因なので、confidence を high にし、priority を medium に上げた。
正しい呼び方は `references/review-tool.md`「解決は同梱スクリプトで行う」にあったが、claude-code-action の節だけを読み、この節を読まなかった。

2027-01-02 の再発も、スクリプトの使い方と `references/review-tool.md`「解決は同梱スクリプトで行う」を読まずに引数を書いたことが原因なので、confidence は high のままにし、priority を high に上げた。
SKILL.md の本文は、スクリプトの名前だけを挙げて引数を書いていない。

## 既存の規約

- 扱い: なし
- 場所: `.agents/rules/external-tool-format-verification.md` は外部ツールだけを対象にしている
- 照合した範囲: `AGENTS.md`・`docs/agent-workflow.md`・`.agents/rules/`・`.kaizen/` を「usage」「--help」「引数」で検索した

## 食い違い

- 相手: なし
- 判断: なし

## 提案

`docs/agent-workflow.md`「確かめ方」に、同梱スクリプトをその作業で初めて呼ぶ前に、使い方の出力（引数なしか `--help`）を読んで引数を組み立てる、と足す。

- 機構は作らない（誤った引数はスクリプトがすぐに 0 以外で止めるので、害が小さい）
- pr-finalize-loop と pr-review-handle の SKILL.md の「依頼先は同梱のスクリプト `scripts/resolve-review-tool.sh` で決め」の文に、呼び方（`--review-tool <tool>`）を添える。層の名前だけが書かれていると、オプション名と読み違える
