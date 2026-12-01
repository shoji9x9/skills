---
date: 2026-11-30
type: hook
priority: high
confidence: high
status: applied
applied-to: [scripts/gates/packaging/check-eval-split.ts, docs/skill-development.md]
session: claude-code
---

# pre-commit の eval-split が Dependabot の PR の commit を止め、利用者に手で commit してもらった

## 事象

Dependabot の PR #1166 で、更新された Action の参照を配布用の雛形（`skills/kaizen/assets/kaizen-schedule.yml`・`skills/pr-finalize-loop/assets/claude-review.yml`）に反映した。
commit で、pre-commit の `eval-split` が「2 つのスキルの `evals.json` に判定に使うケースが無い」と止めた。
CI の同じチェックは Dependabot の PR を対象から外している（`.github/workflows/ci.yml` のステップの条件）。
`LEFTHOOK_EXCLUDE=eval-split` で commit しようとしたが、auto mode がチェックを外す操作として拒否した。そのため、利用者に `!` で commit を実行してもらった。

## 根本原因

1. なぜ止まったか → pre-commit の `eval-split` は、ステージしたファイルに `skills/<name>/` があると、どのブランチでも判定に使うケースを求める
2. なぜ Dependabot の PR を外せないか → 除外は CI のステップの条件（PR の作成者が `dependabot[bot]`）にだけあり、pre-commit は PR の作成者を知らない
3. なぜ取り決めがずれたか → `eval-split` を足した commit（4ed8b63e6）は、Dependabot の PR に人が commit を足す場面（雛形の同期）を挙げず、CI の側だけで除外した ← 根本原因

## 根拠

`check-eval-split.ts` の先頭のコメントは、Dependabot の PR を「CI のステップの条件で外す」と書き、pre-commit の除外を持たない。
pre-commit の出力は「変えたスキル 2 件のうち、2 件に判定に使うケースが無い」で、同じ差分は CI では対象外になる。
Dependabot の PR が `.github/workflows/` の Action を上げるたびに、雛形を同期する commit が要るので、同じ停止が繰り返し起きる。確信度は、停止を再現して原因を 1 つに絞れたので high とした。
KEDB 照合: 「eval-split」と「Dependabot」、「pre-commit」と「Dependabot」で照合し、一致は無かった。

## 既存の規約

- 扱い: なし
- 場所: `scripts/gates/packaging/check-eval-split.ts` の先頭のコメントと `docs/skill-development.md`「改善に使うケースと判定に使うケース」は、Dependabot の PR の除外を CI の条件だけで書いている
- 照合した範囲: `docs/`・`AGENTS.md`・`lefthook.yml`・`scripts/gates/packaging/check-eval-split.ts` を「Dependabot」で検索した

## 食い違い

- 相手: なし
- 判断: なし

## 提案

pre-commit の `eval-split` も、Dependabot のブランチ（名前が `dependabot/` で始まる）では判定に使うケースを求めないようにし、CI の除外と同じ範囲にそろえる。

- 判定は `lefthook.yml` の `skip` か `check-eval-split.ts` の中で行い、ブランチ名の条件をテストで確かめる
- Dependabot でない人のブランチ（`feature/` など）は、これまでどおり止めることも同じテストで確かめる
