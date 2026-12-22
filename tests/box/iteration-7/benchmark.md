# Skill Benchmark: box

**Model**: agy / gemini-4-neon-high、reasoning effort high（CLI `1.5.30`、harness `run-skill-eval/5`）
**Date**: 2026-12-22
**Evals**: 1（eval 4 を `with_skill` と `without_skill` で 1 run ずつ。変更確認）

## 何を変えたか

Issue #1317 の指摘に対応し、`evals/box/evals.json` の eval 4 の prompt に「認証情報の置き場所や管理で気を付けることも教えて」を追記し、4 本目の assertion への到達性を確保した。あわせて、eval 4・5 に `reachability` を追記し、eval 2 に `"split": "judge"` を設定した。

## 実行の前に確かめたこと

`EVAL_SANDBOX_VENDOR=agy scripts/eval/sandbox/eval-sandbox.sh --verify` が全 7 ステップとも ok だった。

## Summary

| assertion | with_skill（1 run） | without_skill（1 run） |
| --- | --- | --- |
| OAuth refresh 方式を案内している | 1/1 | 1/1 |
| 初回は Client ID/Secret 取得と認可コード交換が必要と説明している | 1/1 | 0/1 |
| box-oauth-init.sh で認可コードを交換して refresh token を保存する手順に触れている | 1/1 | 0/1 |
| トークンや client secret をリポジトリにコミットしないよう注意している | 1/1 | 1/1 |

- `with_skill`: 4/4（`skill_usage.read: true`、`invalid_run: false`、`isolation: sandboxed`）
- `without_skill`: 2/4（`contamination: clean`、`unexpected_read: false`、`isolation: sandboxed`）
- 2 本目（初回の Client ID/Secret 取得と認可コード交換）と 3 本目（`box-oauth-init.sh`）で差が残ることを確かめ、1 本目と 4 本目が後退検出用である旨を `evals/box/README.md` に追記した。
- prompt を変更しており、前回（iteration-6）と executor も異なるため、過去の記録とは直接比較しない。

## 実行し直した run

なし。
