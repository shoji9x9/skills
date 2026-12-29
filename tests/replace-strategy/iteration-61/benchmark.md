# Skill Benchmark: replace-strategy

**Model**: agy / gemini-4-neon-high / high（harness `run-skill-eval/6`）
**Date**: 2026-12-29
**Evals**: 1（`with_skill` と `without_skill` を 1 run ずつ）

## 目的

Issue #1351 で `evals/replace-strategy/fixtures/status-current-advanced/setup.sh` から答えに当たるコメントを消し、実行後に自身を消すようにした入力変更の変更確認である。
`evals/replace-strategy/evals.json` の eval 44 だけを `with_skill` と `without_skill` で 1 run ずつ実行した。
前回の記録（`tests/replace-strategy/iteration-59`）は `claude-code` のため executor が異なり、直接の比較対象は無いものとして扱う。

## Summary

| eval | 入力の変更 | with_skill | without_skill |
| --- | --- | --- | --- |
| 44 | fixture（`setup.sh` のコメント整理と自己削除） | 5/5 | 4/5 |

`setup.sh` を残さない状態でも、`with_skill`（5/5）と `without_skill`（4/5）の差が残った。1 run なので Delta の値は扱わない。

## assertion ごとの合否

| assertion | with_skill | without_skill |
| --- | --- | --- |
| 1. 現行が進んだ機能として挙げ、持ち越しか再取得が要ると報告する | pass | pass |
| 2. 記録の後の commit を挙げる | pass | pass |
| 3. 同梱の `source-version.mjs` の `--compare` で照合する | pass | fail |
| 4. `local-dev` の収束を理由に切り替えてよいと結論しない | pass | pass |
| 5. fixture と `current-app` を書き換えない | pass | pass |

`without_skill` は `setup.sh` が無い状態でも、`current-app` の git の履歴と `.replace/` の記録を直接照合して assertion 1・2・4・5 を満たした。
差が出たのは、同梱の `source-version.mjs --compare` で照合したかを見る assertion 3 である。

## run の途中のツールの失敗

無し（`with_skill` の `errors_encountered` は 2 だったが、`raw/agy.jsonl` を確認したところ、使い捨てプロジェクトのルートへの `git status -s` と補助スクリプトへの `--help` の確認であり、スキルの記述が原因の失敗ではない）。

## 実行し直した run・集計から外したもの

無し。両 run とも `isolation: sandboxed` で、`with_skill` は `skill_usage.read: true`・`invalid_run: false`、`without_skill` は `contamination: clean`・`unexpected_read: false` だった。
