# Skill Benchmark: aws-architecture-diagram

**Model**: agy / gemini-4-neon-high、reasoning effort high（CLI `1.5.30`、harness `run-skill-eval/5`）
**Date**: 2026-12-22
**Evals**: 1（eval 2 を `with_skill` と `without_skill` で 1 run ずつ。変更確認）

## 何を変えたか

Issue #1317 の指摘に対応し、`evals/aws-architecture-diagram/evals.json` の eval 2 から旧称・否定形の assertion（「1 つの既定環境しか持てない旧来の default_env 方式に依存していない」）を削除した。
あわせて、全 4 件の eval に `reachability` を追記し、eval 1 に `"split": "judge"` を設定した。

## 実行の前に確かめたこと

`EVAL_SANDBOX_VENDOR=agy scripts/eval/sandbox/eval-sandbox.sh --verify` が全 7 ステップとも ok だった。

## Summary

| assertion | with_skill（1 run） | without_skill（1 run） |
| --- | --- | --- |
| 単一ベース spec ＋ 変換で環境を出し分ける方針を採っている | 1/1 | 0/1 |
| 「あるべき環境」は environments.mjs の environments で管理する（単一ソース）ことを説明している | 1/1 | 0/1 |
| environments.mjs に prod（base）と local（transform）を定義している | 1/1 | 0/1 |
| 今回の更新は --env local で local だけに絞る（既定は全環境）ことを示している | 1/1 | 0/1 |

- `with_skill`: 4/4（`skill_usage.read: true`、`invalid_run: false`、`isolation: sandboxed`）
- `without_skill`: 0/4（`contamination: clean`、`unexpected_read: false`、`isolation: sandboxed`）
- 前回（iteration-4）は `claude-code` で実行しているため、executor が異なり直接比較しない。

## 実行し直した run

なし。
