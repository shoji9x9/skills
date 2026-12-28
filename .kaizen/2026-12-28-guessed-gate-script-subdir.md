---
date: 2026-12-28
type: doc
priority: low
confidence: medium
status: pending
applied-to: []
session: agy
---

# スクリプトを実行する前に、ファイル名からディレクトリを推測せず find などでパスを確かめる

## 事象

Issue #1343 の検証で、`node scripts/gates/prose/check-control-chars.ts` を実行し、`MODULE_NOT_FOUND`（終了コード 1）で失敗した。
実際の配置先は `scripts/gates/code/check-control-chars.ts` だった。

## 根本原因

1. なぜ失敗したか: `check-control-chars.ts` が `scripts/gates/prose/` ではなく `scripts/gates/code/` にあった。
2. なぜ `scripts/gates/prose/` を指定したか: 過去の PR（#1315）の本文にあったファイル名（`check-control-chars.ts`）と、直前に確認した `scripts/gates/prose/` の記憶からディレクトリを推測した。
3. なぜ規約があっても守られなかったか: `docs/agent-principles.md`「シェルの書き方」と `docs/agent-workflow.md` に、スクリプト名を記憶から組み立てず原本を読んで呼ぶ規約があるが、ファイル名と直前のディレクトリ一覧から自明に見えて確認を省いた。

## 根拠

1 回の観測で原因を 1 つに絞れているため、確信度は `medium` とする。
`find scripts/ -name '*control-chars*'` で実在のパスを確かめた後に、`node scripts/gates/code/check-control-chars.ts` が終了コード 0 で通った。

- KEDB 照合: `"MODULE_NOT_FOUND" "scripts/"`・`"スクリプト" "パス"`・`"パス" "推測"` を実行した。
  近い記録は `.kaizen/2026-12-03-guessed-script-flags.md`（`status: forgotten`、引数の推測）のみで、スクリプトのディレクトリ推測と同じ原因の学びは無い。

## 既存の規約

- 扱い: 明確
- 場所: `docs/agent-principles.md`「シェルの書き方」と `docs/agent-workflow.md`「ID・完全な SHA・長い prompt・名前は、構造化された出力から取得して渡す」
- 照合した範囲: `AGENTS.md`・`.agents/AGENTS.md`・`.agents/GEMINI.md`・`.agents/rules/`・`docs/` を「述べる前に」「記憶から組み立て」で検索した。

## 食い違い

- 相手: なし
- 判断: なし

## 提案

`docs/agent-workflow.md` のスクリプト名の節に、ファイル名からディレクトリを推測する言い訳と、それでも `find` や `docs/tooling.md` で実在のパスを確かめる理由を足す。

- 新しいチェックは作らない。存在しないパスの実行は Node が即座に終了コード 1 で止めるため、影響が小さく機構の費用に見合わない。
