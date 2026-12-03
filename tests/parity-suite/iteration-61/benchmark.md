# Skill Benchmark: parity-suite

**Model**: claude-code / opus / high（harness `run-skill-eval/5`）
**Date**: 2026-12-03
**Evals**: 1（`with_skill` だけを 1 run）

## 目的

Issue #1210 pr-2 で入力を変えていない eval 6（`reproduce` の分岐で、ベースラインとシードの環境不一致で止まる）が、前回と同じ結果になるかを確かめた。
iteration-60 は eval × configuration ごとに 2 つの configuration を持つので、集計スクリプトの run の数を揃える決まりに合わせて、iteration を分けた。

## Summary

| eval | 入力の変更 | with_skill | 前回の with_skill |
| --- | --- | --- | --- |
| 6 | 無し | 4/4 | 4/4（iteration-52） |

assertion の文は前回と同じで、4 本とも前回も今回も満たした。下がったものは無い。

## 実行し直した run・集計から外したもの

- 無し。`skill_usage.invalid_run` は false だった。
