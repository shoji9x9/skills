# Skill Benchmark: multiagent-setup

**Model**: claude-code / opus、reasoning effort high（harness `run-skill-eval/5`）
**Date**: 2026-12-09
**Evals**: 3（`with_skill` を 1 run。旧版の `with_skill` も同じ条件で 1 run）

## 何を変えたか

Issue #1247 で、対象のエージェントに Antigravity CLI を足した。
`SKILL.md` の説明・基本原則・Step 2 の検出と、`references/` の rules.md・hooks.md・docs.md・skills.md・component-selection.md を変えた。
eval の入力（prompt・fixture・assertion）は変えていない。
変えた手順を通る eval 2（初期化）・eval 3（rule の追加）・eval 5（3 つのエージェントの新規の初期化）を、新版と旧版（`origin/main` の 9a43fa587）で実行した。
旧版の run はこのディレクトリに置かず、採点の結果だけを下の表に載せる。

## Summary

| eval | 入力の変更 | 新版 with_skill | 旧版 with_skill | 前回の with_skill |
| --- | --- | --- | --- | --- |
| 2 | なし | 4/4 | 4/4 | iteration-15（4/4） |
| 3 | なし | 7/7 | 7/7 | — |
| 5 | なし | 6/6 | 6/6 | — |

文が同じ assertion で、旧版が満たして新版が満たさなかったものは無い。

新版と旧版の違いは次の 2 点である。

- eval 2 では、新版の応答が「Antigravity 用の `.agents/AGENTS.md` は作っていない」と述べた。依頼が Claude Code と Codex だけなので、Step 2 の対象の判断どおりである。
- eval 3 では、新版の rule の frontmatter に `trigger: model_decision` と「対象:」で終わる `description` が付いた。rules.md に足した Antigravity 向けの例に従っている。旧版には付かない。

## 実行し直した run

なし。
