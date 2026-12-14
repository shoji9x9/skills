---
date: 2026-11-25
type: doc
priority: medium
confidence: high
status: forgotten
applied-to: []
session: claude-code
---

# 既存の関数の行を書き換えるとき、その行を find に持つ変異の定義を先に探さなかった

## 事象

Issue #1107 の実装で、`skills/parity-diff/scripts/region-names.mjs` の `collectSideOverlaps` の行を書き換えた。
その後、oxfmt が `locateOnSide` の行を折り返した。
どちらの行も、`scripts/skills/parity-diff/region-names.mutations.json` の `find`（`ignore-scale`・`mask-rects-ignore-scale`）だった。
pre-commit の `scripts/mutation/mutations-declaration.test.ts` が、`find` の出現数が 0 だとして 2 回止め、そのたびに pre-commit（約 140 秒）を実行し直した。

2026-12-11、#1278 で新しく書いた `scripts/orca/archive.sh` の行を `find` に持つ `archive.mutations.json` を、整形の前の字下げ（空白 2 つ）で書いた。
pre-commit の shfmt が字下げをタブに変え、`mutations-declaration.test.ts` が `ARCHIVE-ANCESTOR` の `find` の出現数 0 で止めた。

2026-12-13、#1285 で、python の置換スクリプトの置換元を、前の自分のスクリプトに書いた字面から取った。
その間に pre-commit の oxfmt が `scripts/orca/setup.test.ts` の `test.each(...)(...)` を折り返していたので、assert が止めた。
置換元を `find` と同じく整形の前の字面で書いたことが原因で、`find` に限らず、文字列の一致で編集する置換元にも同じ形が起きる。

## 根本原因

- なぜ止まったか: 変異の定義の `find` は 1 行の文字列の一致なので、書き換えた行と折り返した行には当たらなくなった。
- なぜ書き換える前に気付かなかったか: 書き換える行を `find` に持つ定義を、書き換える前に grep で探さなかった。
- なぜ探さなかったか: `AGENTS.md`「編集」は、`find` の出現数を grep する手順を「一括で書き換える前に」と書いている。
  1 つの関数の書き換えや、フォーマッタの折り返しは一括の書き換えに見えず、当てなかった。
  規約が対象として書いた場面が、`find` が外れる仕組み（行の字面が変わること）より狭い。
- 2026-12-11 の再発: 既存の行の書き換えだけでなく、新しく書いたファイルでも、整形を通す前の字面から `find` を取ると外れる。`find` を書く時点で、対象のファイルを整形していなかった。

## 根拠

1 回の観測で、2 件とも同じ原因に絞れたので medium にする。

- `region-names.mjs` の書き換えの後、pre-commit が `ignore-scale` の出現数 0 で止まった。
- oxfmt が `locateOnSide` を折り返した後、pre-commit が `mask-rects-ignore-scale` の出現数 0 で止まった。
- KEDB 照合（`find`・`mutations.json`）では、`2026-10-07-bulk-rewrite-keyed-checks.md`（applied）と `2026-10-29-bulk-rewrite-missed-test-name-refs.md`（pending）が同じ種類に当たった。
  どちらも一括の書き換えの場面で、今回は一括でない書き換えで起きたので、新しい学びにした（`recurrence-of` は付けない）。

- 2026-12-11: 同じ原因（整形の前の字面から `find` を取った）で再発したので、confidence を high にした。
- 2026-12-13: 同じ原因（整形の前の字面を一致の鍵にした）で、置換スクリプトの置換元でも起きた。assert が止めたので失ったのは 1 往復だけである。
- 2026-12-14: Issue #1293 で priority を high から medium に下げた。3 回とも pre-commit の `mutations-declaration.test.ts` か置換スクリプトの assert が commit の前に止め、失ったのは 1 往復ずつだった。
  置換元の再発は `scripts/hooks/tool-error-guides.json` の案内（`docs/agent-principles.md`「編集」）が扱う。

## 既存の規約

- 扱い: 埋もれている
- 場所: `docs/agent-principles.md`「編集」の「フォーマッタを通した後は読み直す」は `find` に触れていない（2026-12-11 に照合）。
  記録した時点の場所は `AGENTS.md`「編集」の「文字列の一致で編集するときは、…ミューテーションテストの定義の `find` も、整形した後のファイルから取る」と「一括で書き換える前に、…`find` の出現数…を grep で挙げ」。後者は対象を一括の書き換えに限って読める
- 照合した範囲: `AGENTS.md`・`docs/agent-workflow.md`・`.agents/rules/state-space-and-mutation-proof.md` を `find` で検索した

## 食い違い

- 相手: なし
- 判断: なし

## 提案

変異の定義の `find` は、対象のファイルを整形のコマンド（shfmt・oxfmt）に通した後に、そのファイルから取る、と `docs/agent-principles.md`「編集」に書く。

- 既存の行の書き換えのときは、そのファイルのパスを `scripts/**/*.mutations.json` で grep し、当たる `find` を整形の後の行に合わせる。

- 文面の案: 既存のコードの行を書き換えたら、そのファイルのパスを `scripts/**/*.mutations.json` で grep する。当たる `find` は、整形の後の行に合わせてから stage する。

- 機構は足さない。pre-commit の `mutations-declaration.test.ts` が既に検出し、失うのは pre-commit の 1 往復だけだからである。
