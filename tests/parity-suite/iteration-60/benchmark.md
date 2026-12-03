# Skill Benchmark: parity-suite

**Model**: claude-code / opus / high（harness `run-skill-eval/5`）
**Date**: 2026-12-03
**Evals**: 2（`with_skill` と `without_skill` を 1 run ずつ）

## 目的

Issue #1210 pr-2 の変更確認である。`style_policy` が `free` なら slug のモードに関わらず止まることを、機能（eval 46、assertion を変更）と横断 API（eval 47、新規）で確かめた。

## Summary

| eval | 入力の変更 | with_skill | without_skill | 前回の with_skill |
| --- | --- | --- | --- | --- |
| 46 | assertion | 4/4 | 2/4 | 4/4（iteration-55。文が同じ assertion だけ） |
| 47 | 新規 | 4/4 | 2/4 | - |

どちらの eval も、with_skill と without_skill の差が残っている。without_skill はスキルが無いことを理由に止まり、`style_policy: free` を理由にした停止と `spec-parity suite` の案内をしなかった。満たしたのは、成果物を作っていないことと、fixture を書き換えていないことの 2 本だけである。

## 前回の記録と比べなかったもの

- eval 46: iteration-55 の 5 本のうち 1 本は、今回の宣言に無い。今回の 4 本は文が同じで、前回も今回も満たした。
- eval 47: 新しく足した eval なので、比べる記録は無い。

## 実行し直した run・集計から外したもの

- 無し。すべての run で `skill_usage.invalid_run` は false、without_skill の汚染の判定は `clean` だった。
