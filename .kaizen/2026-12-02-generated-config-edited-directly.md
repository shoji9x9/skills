---
date: 2026-12-02
type: doc
priority: medium
confidence: high
status: forgotten
applied-to: []
session: claude-code
---

# 設定ファイルを直す前に、そのファイルが生成物かを確かめる

## 事象

Issue #1208 で、fallow の `weakened-tests` の上書きに雛形を足すとき、生成物の `.fallowrc.json` を直接書き換えた。
pre-commit の `fallow-config` が、生成元の `.config/fallow/base.jsonc` と `identical-copies.json` から `.fallowrc.json` を作り直したので、足した上書きは警告なしに消えた。
手元の pre-commit は通り、PR #1212 の CI の `fallow audit` が `weakened-tests` で失敗してから気付いた。

## 根本原因

- なぜ上書きが消えたか: 直したのが生成物で、生成元は直していなかったから。
- なぜ生成物を直したか: 同じファイルの近くの項目（`overflow.e2e.template.ts` の行）を手本にして、同じファイルに 1 行足せば済むと判断し、ファイルの出所を確かめなかったから。
- なぜ出所に気付けなかったか: `.fallowrc.json` は JSON なので、生成物だという注記をファイルに書けない。「手で直さない」という規約は `docs/tooling.md` の fallow の節にあるが、設定を直す作業の時点では読み込まれない。
  pre-commit が生成し直しても、消えた差分は表示されないので、通ったことが正しい根拠に見えた。

## 根拠

確信度は high。`git diff main...HEAD -- .fallowrc.json` に、足したはずの上書きが無かった。
CI の `fallow audit` の出力には `weakened-tests:skills/spec-parity/assets/perf.e2e.template.ts:245:test.skip` があった。
KEDB 照合（「生成」と「.fallowrc.json」、「生成」と「手で直さない」、「生成物」と「上書き」）で一致する学びは無かった。

## 既存の規約

- 扱い: 埋もれている
- 場所: `docs/tooling.md` の fallow の節（「`.fallowrc.json` は、`generate-fallow-config.ts` がこのファイルと `identical-copies.json` から生成するので、手で直さない」）
- 照合した範囲: `AGENTS.md`・`docs/tooling.md`・`docs/agent-workflow.md`・`.agents/rules/` を「.fallowrc.json」「生成」で検索した

## 食い違い

- 相手: なし
- 判断: なし

## 提案

設定ファイル（JSON の設定・索引）を直す前に、`lefthook.yml` と `docs/` をそのファイル名で検索し、生成物なら生成元を直してから生成し直す。直した後は、生成し直した後の差分に変更が残っているかを `git diff --cached` で確かめる。

- 置き場所の候補は、`AGENTS.md`「編集」の箇条（毎回読み込まれる）。`docs/tooling.md` の規約は残し、`AGENTS.md` からは、生成物の一覧がどこにあるかだけを案内する。
- 機構は作らない（1 回の観測で、CI の `fallow audit` と pre-commit の生成が最終的に検出する）。
