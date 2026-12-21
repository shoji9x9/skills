---
date: 2026-12-10
type: rule
priority: medium
confidence: high
status: rejected
applied-to: ["rejected: 既存の規約 .agents/rules/state-space-and-mutation-proof.md が扱う（Issue #1313）"]
session: agy
---

# test.each にケースを足したとき、同じテストの .mutations.json の expect_failing を見落とした

## 事象

Issue #1254 で `scripts/eval/sandbox/eval-sandbox-env.test.ts` の `test.each` に `agy` ベンダーのケースを足した。
同じテストファイルを指す `scripts/eval/sandbox/eval-sandbox-env.mutations.json` の `env-all-passed` の `expect_failing` を更新しなかった。
ローカルレビューで指摘され、実際に `env-all-passed` に `agy` のテスト名を追加して `check-mutation-proof.ts --only env-all-passed` で検証して初めて通った。

## 根本原因

既存の `test.each` に新しいケースを足す際、既存の `mutations-declaration.test.ts`（`find` の一致と形式だけを確認）を通しただけで満足し、既存の変異の `expect_failing` に新しいテスト名が追加で失敗するかを確かめなかった。

## 根拠

確信度の理由: ローカルレビューの指摘と、`env-all-passed` へ `agy` のテスト名を足した後の `check-mutation-proof.ts --only env-all-passed`（`1 proven / 0 failed`）の実測で確かめた。
KEDB 照合（`expect_failing`）では `.kaizen/2026-12-01-mutation-expect-failing-needs-describe-name.md`（テスト名の書き方の誤り）が見つかった。
しかし今回の原因は、既存の `test.each` へケースを足すときに `.mutations.json` の確認を省いた点にある。

## 既存の規約

- 扱い: 規約の不足
- 場所: `.agents/rules/state-space-and-mutation-proof.md`（既存の `test.each` へケースを足したときの `.mutations.json` 確認が明示されていない）
- 照合した範囲: `.agents/rules/state-space-and-mutation-proof.md`、`.kaizen/` を `expect_failing` で検索した

## 食い違い

- 相手: なし
- 判断: なし

## 提案

`.mutations.json` を持つテストファイルへ新しいテストケース（`test.each` の行を含む）を足したときは、同じディレクトリの `.mutations.json` を確認し、影響する変異の `expect_failing` を更新して `--only` で検証する。
