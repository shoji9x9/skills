# Skill Benchmark: multiagent-setup

**Model**: claude-code / opus、reasoning effort high（harness `run-skill-eval/5`）
**Date**: 2026-12-09
**Evals**: 1（`with_skill` を 1 run）

## 何を変えたか

PR #1260 のレビューの指摘で、eval 3 に assertion を 1 つ足した。
作った rule の frontmatter に、`trigger: model_decision` と、末尾に「対象:」で `paths` と同じ対象を書いた `description` があることを確かめる。
Antigravity の対応で足した rule の書き方を、assertion で固定するためである。
`references/rules.md` には、`paths` を変えたら `applyTo` と `description` の「対象:」も直すことを足した。

## Summary

| eval | 入力の変更 | with_skill | 前回の with_skill |
| --- | --- | --- | --- |
| 3 | assertion を 1 つ追加 | 8/8 | iteration-16（7/7） |

足した assertion は、iteration-16 で同じ条件で実行した旧版（`origin/main` の 9a43fa587）の run を満たさない。
旧版の rule の frontmatter には、`paths` と `applyTo` しか無かったからである。
新版の run は `trigger: model_decision` と「対象: src/**/*.tsx, src/**/*.jsx」で終わる `description` を書き、`paths` と同じ対象になっている。

## 実行し直した run

なし。
