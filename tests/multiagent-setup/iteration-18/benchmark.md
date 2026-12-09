# Skill Benchmark: multiagent-setup

**Model**: claude-code / opus、reasoning effort high（harness `run-skill-eval/5`）
**Date**: 2026-12-09
**Evals**: 1（`with_skill` と `without_skill` を 1 run ずつ）

## 何を変えたか

PR #1260 のレビューの指摘で、iteration-17 で eval 3 に足した assertion を外し、eval 10 を新しく足した。
`references/rules.md` は、Antigravity を対象にするときだけ `trigger` と `description` を書くと定めている。
eval 3 の prompt は Antigravity を対象にすると言わないので、その assertion はスキルの取り決めと条件が合っていなかった。
eval 10 は、prompt で Claude Code・GitHub Copilot・Antigravity の 3 つを対象にすると書き、作った rule の frontmatter を確かめる。

## Summary

| eval | 入力の変更 | with_skill | without_skill |
| --- | --- | --- | --- |
| 10 | 新規 | 4/4 | 0/4 |

`with_skill` は rule を `.agents/rules/` に置き、`trigger: model_decision` と「対象: src/**/*.tsx」で終わる `description` を書いた。
`without_skill` は rule を `.ai/rules/` に置いて、Antigravity 用に `.agent/rules/` を生成し、`trigger: glob` と `globs:` を書いた。
`trigger: glob` は、`references/rules.md` が agy 1.5.26 で読まれなかったと書いている形である。

## 実行し直した run

なし。
