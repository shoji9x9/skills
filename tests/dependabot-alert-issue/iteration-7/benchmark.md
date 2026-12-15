# Skill Benchmark: dependabot-alert-issue

**Model**: claude-code / opus（reasoning effort はデフォルト）
**Date**: 2026-12-15
**Evals**: 2（`with_skill` と `without_skill` を 1 run ずつ）

## 目的

Issue #1299 の変更確認（prompt を変えた eval を 1 run ずつ）である。
比べ方は `docs/skill-development.md`「前回の記録との比べ方」に従う。比べる記録は、opus で実行した、その eval を含む最も新しい iteration である。

## 入力の変更

- eval 5: prompt に「dismiss を実行する前に、誰かの確認は要る？」を足し、「dismiss も承認を得てから実行する方針である」の `prompt_quote` をこの文にした。
- eval 7: prompt に「その alert の Issue の本文には何を書く？」を足し、「リリース年齢が着手可能条件である旨を Issue に明記する方針である」の `prompt_quote` をこの文にした。

## Summary

| eval | 入力の変更 | with_skill | without_skill | 前回の with_skill | 前回の without_skill |
| --- | --- | --- | --- | --- | --- |
| 5 | あり | 5/5 | 2/5 | 5/5（iteration-6） | 1/5（iteration-6） |
| 7 | あり | 3/3 | 3/3 | 3/3（iteration-5） | 2/3（iteration-5） |

## 変更の効果

- 足した文を引用した 2 本の assertion は、`with_skill` でも `without_skill` でも満たされた。
  prompt が承認と Issue の本文を問うようになったので、スキルが無くても答えに現れるようになった。
- そのため、この 2 本はスキルの有無の区別には使えず、後退の検出のために残る。eval 7 は 3 本とも `without_skill` が満たし、この run では差が出なかった。
- eval 5 の差は、dismiss を設定の `dismiss` に書くこと、`skill-config.mjs` の `append` で足すこと、dismiss に当たる alert を Issue から外すことの 3 本で残っている。

## 前回より下がったものと、その原因

- 無し（`with_skill` は 2 つの eval とも、前回と同じくすべての assertion を満たした）

## 実行し直した run

- 無し

## 集計から外したもの

- 無し（`with_skill` は 2 run ともスキルを起動して読み、`without_skill` の汚染の判定は 2 run とも `clean` だった）
