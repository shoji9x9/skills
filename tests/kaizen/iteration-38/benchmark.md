# Skill Benchmark: kaizen

**Model**: claude-code / opus（reasoning effort: high）
**Date**: 2026-11-30
**Evals**: 1（`with_skill` と `without_skill` を 1 run ずつ）

## 何を変えたか

Issue #1171 で、走査ツール（`scripts/kaizen-candidate-scan.sh`）に Codex の 3 つの形を読む分岐を足した。
`response_item` の `additional_tools` と、`item_completed` の `McpToolCall`・`ImageView` である。
直した部品は 1 つのスクリプトなので、それを通る eval 15 を判定に使うケース（`split: judge`）にして実行した。
eval の入力（prompt・fixture・assertion）は変えていない。

## Summary

| eval | with_skill | 前回の with_skill（iteration-16） | without_skill | 前回の without_skill（iteration-16） |
| --- | --- | --- | --- | --- |
| 15 | 5/5 | 5/5 | 0/5 | 3/5 |

assertion 2 と 5 は、前回の後に文を変えた（「弁別」を「区別」にした）ので比べない。
文が同じ assertion 1・3・4 は、`with_skill` が前回と同じくすべて満たした。下がったものは無い。

`without_skill` は、使い捨てのプロジェクトで scanner を見つけられず、終了コードを 1 件も示さなかった。
前回は 3 件を満たしたが、1 run どうしなので、ばらつきかは区別できない。

## token

`with_skill` は 341,337、`without_skill` は 275,640 だった。
前回（iteration-16）の記録は token を持たないので、増えたかは比べられない。

## 比べる記録の条件

前回の記録は executor が同じ claude-code で、model は claude-opus-5 だった。今回は opus の別名で実行したので、model が同じとは限らない。

## 実行し直した run

無い。
