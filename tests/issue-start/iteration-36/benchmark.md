# Skill Benchmark: issue-start

**Model**: claude-code / claude-opus-5-5 / high（harness `run-skill-eval`）
**Date**: 2026-12-08
**Evals**: 2（`with_skill` と `without_skill` を 1 run ずつ）

## 目的

Issue #1239 の週次のセルフ点検が、eval 3・4 の assertion はスキルが無くても満たすか、GitHub に接続できない環境では到達できないと指摘した。
eval 3・4 の prompt と assertion を、手順を説明させる形に書き直した。その変更確認として実行した。

## Summary

| eval | with_skill | without_skill |
| --- | --- | --- |
| 3 | 4/4 | 3/4 |
| 4 | 4/4 | 3/4 |

## 前回より下がったもの

- 比べない。eval 3・4 は assertion の文をすべて変えたので、前の記録と比べず新しい assertion として扱う。

## 気付いたこと

- eval 3 の without_skill は、repo の不一致に気付いた後も `gh issue view` で Issue を読むとした。with_skill は、スキルの step 2 に従い Issue を取得せずに止まった。
- eval 4 の without_skill は、`--plan` ではブランチを作らず計画の承認の後に作るとした。with_skill は `gh issue develop` でブランチを作ってから計画を作るとした。
- eval 4 の without_skill も、書き込み権限の無い bob のコメントを決定として採らなかった。prompt が権限の無いことを書くので、区別できない。
- without_skill の 2 run の汚染の判定は、どちらも clean だった。

## 実行し直した run

- 無し
