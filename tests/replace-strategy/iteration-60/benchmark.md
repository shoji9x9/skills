# Skill Benchmark: replace-strategy

**Model**: claude-code / opus / high（harness `run-skill-eval/5`）
**Date**: 2026-12-03
**Evals**: 2（`with_skill` と `without_skill` を 1 run ずつ）

## 目的

Issue #1210 pr-2（`style_policy` が `free` なら、横断 API とバッチも `spec-parity` で確かめる）の変更確認である。入力（assertion）が変わった eval 40 と 42 を実行した。

## Summary

| eval | 入力の変更 | with_skill | without_skill | 前回の with_skill |
| --- | --- | --- | --- | --- |
| 40 | assertion | 6/6 | 1/6 | 4/4（iteration-55。文が同じ assertion だけ） |
| 42 | assertion | 6/6 | 2/6 | 3/3（iteration-54。文が同じ assertion だけ） |

どちらの eval も、with_skill と without_skill の差が残っている。1 run なので Delta の値は扱わない。

## 前回の記録と比べなかった assertion

文を変えたので比べない。

- eval 40: 「判断の材料として、free でも性能を e2e で現行と比べることを添えている」「free では画面のある機能に加えて、横断 API とバッチもランナーが e2e（spec-parity）に変わると示している」
- eval 42: assertion 3〜5（order-list の収束の項に含める承認の記録、横断 API の user の収束の項、user の収束の項に含めないもの）

文が同じ assertion は、前回も今回も with_skill がすべて満たした。下がったものは無い。

## without_skill が満たした assertion

- eval 40: 見た目を合わせるかを確認の項目に挙げ、既定値を決めていない
- eval 42: user の収束の項にデザインの点検と人による確認を含めていない（該当する項そのものが無い）、起票していない

## 採点の注記

- eval 40 with_skill の「free でも性能を e2e で現行と比べる」は、応答が「性能は free でも現行と比べる」と書き、同じ行で e2e（`spec-parity`）のランナーに変わると添えているので満たしたとした。

## 実行し直した run・集計から外したもの

- 無し。すべての run で `skill_usage.invalid_run` は false、without_skill の汚染の判定は `clean` だった。
