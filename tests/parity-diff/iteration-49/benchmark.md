# Skill Benchmark: parity-diff

**Model**: claude-code / opus / high（harness `run-skill-eval/5`）
**Date**: 2026-12-03
**Evals**: 1（`with_skill` と `without_skill` を 1 run ずつ）

## 目的

Issue #1210 pr-2 の変更確認である。`style_policy` が `free` のとき、横断 API の user でも止まり、`spec-parity suite` での採り直しを案内するかを、新しく足した eval 32 で確かめた。

## Summary

| eval | 入力の変更 | with_skill | without_skill | 前回の with_skill |
| --- | --- | --- | --- | --- |
| 32 | 新規 | 5/5 | 3/5 | - |

with_skill と without_skill の差が残っている。without_skill は、`style_policy: free` を理由にした停止と `spec-parity suite` での採り直しの案内をしなかった。
without_skill が満たした 3 本は、verify を先に案内していない（案内そのものが無い）、diff の成果物を作っていない、fixture を書き換えていない、である。

新しく足した eval なので、比べる記録は無い。

## 実行し直した run・集計から外したもの

- 無し。すべての run で `skill_usage.invalid_run` は false、without_skill の汚染の判定は `clean` だった。
