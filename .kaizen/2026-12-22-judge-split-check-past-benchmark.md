---
date: 2026-12-22
type: doc
priority: medium
confidence: medium
status: applied
applied-to: [docs/skill-development.md]
session: agy
---

# eval の judge ケースを選ぶ前に過去の benchmark 記録で安定性を確かめる

## 事象

`evals/aws-architecture-diagram/evals.json` を更新した際に、`check-eval-split.ts` を通すため eval 4 に `"split": "judge"` を付けた。
直後のローカルレビューで、eval 4 は fixture 不在のため過去の記録（`tests/aws-architecture-diagram/iteration-4/benchmark.md`）で `with_skill` が 4/6 だった不安定なケースだと指摘された。
5/5 で安定している eval 1 を選ぶべきだったため、選び直した。

## 根本原因

1. `evals.json` の文面（作図ルールの修正という中心価値）だけで `split: judge` を選び、過去の benchmark 記録を確かめなかった。
2. なぜ確かめなかったか。`docs/skill-development.md`「改善に使うケースと判定に使うケース」は「直す部品を通るものから選ぶ」「言い換えを選ばない」と定めるが、既存の benchmark 記録で `with_skill` の安定性と `without_skill` との差を確かめる手順を書いていないため。
3. 同じ原因は、まだ `split: judge` を持たない他のスキルの `evals.json` を初めて編集するときにも起きる。

## 根拠

1 回の観測だが、原因を 1 つに絞れているため確信度は `medium` とする。

- 観測: Issue #1317 の対応で `evals/aws-architecture-diagram/evals.json` に `split: judge` を追加した際、初回に eval 4 を選んだ。
  ローカルレビューで `tests/aws-architecture-diagram/iteration-4/benchmark.md` の実績（eval 4 は 4/6、eval 1 は 5/5）を根拠に eval 1 へ変更した。
- KEDB 照合: `kaizen-kedb-match.sh` で `"judge" "evals.json"` と `"split" "benchmark"` を実行した。
  前者は無関係な `2026-12-03-python-open-write-before-read-truncates.md` のみ一致し、後者は一致なしだったため、同一原因の既存学びは無い。

## 既存の規約

- 扱い: なし
- 場所: なし
- 照合した範囲: `AGENTS.md`・`.agents/AGENTS.md`・`.agents/GEMINI.md`・`.agents/rules/`・`docs/` を `split: judge`・`"judge"`・`判定に使うケース` で検索した。
  `docs/skill-development.md`「改善に使うケースと判定に使うケース」には過去の benchmark 記録で安定性を確かめる定めが無い。

## 食い違い

- 相手: なし
- 判断: なし

## 失敗の種類

- 種類: 条件で振る舞いを変えたい
- 理由: 過去の benchmark 記録がある状態で、文面だけで判定に使うケースを選び、記録で安定性と差を確かめる条件が無かった

## 提案

`evals.json` で判定に使うケース（`split: judge`）を選ぶときは、文面だけで決めず、直近の `benchmark.md` で `with_skill` が安定して通り `without_skill` と差が出ているケースを選ぶ。

- 対象: `docs/skill-development.md`「改善に使うケースと判定に使うケース」に追記する。
  候補を選ぶ前に `tests/<name>/iteration-*/benchmark.md`（あれば）で `with_skill` の安定性と `without_skill` との差を確かめる箇条を足す。
- 新しいチェックは作らない。過去の benchmark の有無や executor の違いを機械的に判定する費用が、1 回の観測に見合わないため、文書への追記で対応する。
