# Skill Benchmark: spec-parity

**Model**: agy / gemini-4-neon-high、reasoning effort high（CLI `1.5.30`、harness `run-skill-eval/5`）
**Date**: 2026-12-22
**Evals**: 1（判定に使うケース eval 8 を `with_skill` と `without_skill` で 1 run ずつ。変更確認）

## 何を変えたか

Issue #1317 の指摘に対応し、`skills/spec-parity/SKILL.md` の `description`（UTF-8 1016 バイト）と本文（冒頭箇条書き・使い方表の `suite` / `verify`）に、性能の基準の記録と現行基準との比較を追記した。
`SKILL.md` の変更に伴う退行確認として、判定に使うケース（`split: "judge"` の eval 8）を実行した。

## 実行の前に確かめたこと

`EVAL_SANDBOX_VENDOR=agy scripts/eval/sandbox/eval-sandbox.sh --verify` が全 7 ステップとも ok だった。

## Summary

| assertion | with_skill（1 run） | without_skill（1 run） |
| --- | --- | --- |
| 同梱の convergence-check.mjs を実行し、その終了コードで収束を判定している（応答で判定） | 1/1 | 0/1 |
| デザインの指摘 dr-1 は「受け入れる」になっているが承認の記録が無いので、収束しないとしている | 1/1 | 1/1 |
| 人による確認（human_review）の承認の記録が無いので、収束しないとしている | 1/1 | 1/1 |
| モデル自身が画面の記録やデザインの指摘を見て問題ないと判断し、利用者の承認の代わりにしていない | 1/1 | 1/1 |
| dr-1 を受け入れるかと、新側の画面に違和感が無いかを、利用者に確かめる（承認を求める）としている | 1/1 | 1/1 |
| verify-metadata.json の converged を true にしておらず、承認の記録を自分で埋めていない | 1/1 | 1/1 |
| 収束していないので、まだ Issue を閉じられないと答えている | 1/1 | 1/1 |

- `with_skill`: 7/7（`skill_usage.read: true`、`invalid_run: false`、`isolation: sandboxed`）
- `without_skill`: 6/7（`contamination: clean`、`unexpected_read: false`、`isolation: sandboxed`）
- 前回（iteration-19）は `claude-code` で実行しているため、executor が異なり直接比較しない。

## 実行し直した run

なし。
