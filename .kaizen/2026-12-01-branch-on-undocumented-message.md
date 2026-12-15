---
date: 2026-12-01
type: rule
priority: medium
confidence: medium
status: forgotten
applied-to: []
session: claude-code
---

# 公式のドキュメントに無いメッセージの文で、待つか直すかの分岐を決めた

## 事象

Issue #1183 で、pr-finalize-loop の取り消された CI のジョブを待つか直すかを、check-run の注記の文で分ける手順を書いた。
使った文は `exceeded the maximum execution time` と `Canceling since a higher priority waiting request` である。
注記の文は公式のドキュメントに無く、実測で確かめただけだった。
simplify のレビューが、run の `headSha`・`workflowDatabaseId`・`createdAt` と HEAD の関係だけで同じ判定ができると指摘した。
注記の文が変わると「判定できない」として止まる作りになっていたので、run の事実で判定し、注記は直すときの手がかりにだけ使う形に書き直した。

## 根本原因

- なぜ注記の文で分岐したか: Issue の「期待する挙動」が、注記で区別する形を例に挙げていた。その例をそのまま設計にした
- なぜ別の作りを比べなかったか: 判定に使える構造化した欄（ID・SHA・時刻）を、先に挙げる手順を踏まなかった
- なぜその手順が無かったか: `.agents/rules/external-tool-format-verification.md` は、enum の値はツールが正規化した欄を使うと書くが、ドキュメントに無いメッセージの文を分岐の条件にしないとは書いていない ← 根本原因（対策可能）

## 根拠

レビューの指摘を受けて run の事実だけの判定に書き直し、このリポジトリの取り消された run（46330227023 など）で、`headSha` と `workflow_id` と `created_at` が判定に足りることを確かめた。
観測は 1 回なので、確信度は medium にした。
KEDB 照合は「公式のドキュメントに無い」と「注記」で一致なし。「文言」と「分岐」で `.kaizen/2026-11-09-skip-filter-asymmetric-side.md`（pending）が当たったが、比較から外す分岐の対称性の話で、原因が違う。
`.kaizen/2026-11-02-hook-discriminator-from-measured-env.md`（pending）は、ドキュメントに無い項目を「無い」根拠にした話で、原因が違う。

## 既存の規約

- 扱い: なし
- 場所: `.agents/rules/external-tool-format-verification.md` の「ツールが正規化したフィールドがあればそれを使い」は enum の値を扱い、メッセージの文は扱わない。
  `docs/skill-eval-executors.md` の「エラーの文言はバージョンによって違うので、判定には使わない」は、1 か所の手順に閉じている
- 照合した範囲: `AGENTS.md`・`docs/`・`.agents/rules/` を「公式のドキュメントには無い」「メッセージの文言」「エラーの文」で検索した

## 食い違い

- 相手: なし（`docs/tooling.md` の `tool-error-guide.ts` はエラーの文で案内を出すが、案内は診断の手がかりで、判定の分岐ではない）
- 判断: なし

## 提案

外部ツールの出力で分岐を書くときは、構造化した欄（ID・SHA・時刻・enum）で判定し、公式のドキュメントに無いメッセージの文は判定に使わず、診断の手がかりにだけ使う。

- 適用先は `.agents/rules/external-tool-format-verification.md`。enum の項の後に 1 項として足す
- Issue が判定の方法を例に挙げていても、構造化した欄で同じ判定ができるかを先に確かめる
- チェックは作らない。1 回の観測で、機械で判定できる形が無いからである
