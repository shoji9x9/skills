---
date: 2026-12-29
type: doc
priority: medium
confidence: high
status: pending
applied-to: []
session: agy
---

# fallow audit の assertion-drop にファイル単位の抑止コメントを置かない

## 事象

重複する assertion 2 件を削除したテストファイルに対して `fallow audit` を実行したところ、ファイル単位（行番号 0）で `weakened-tests` の `assertion-drop` がエラーになった。
一度ファイル先頭に `fallow-ignore-file weakened-tests` を置いて通したが、そのコメントはファイル全体の検査を恒久的に無効にし、マージ後も `stale-suppressions` で検出されないことが差分レビューで分かった。

## 根本原因

- なぜ `fallow-ignore-file` を置いたか: `fallow audit` の `assertion-drop` はファイル単位（行番号 0）で報告され、`docs/tooling.md` が案内する `fallow-ignore-next-line weakened-tests` では抑止できなかった
- なぜ恒久的な弱体化にすぐ気付かなかったか: `fallow dead-code` の `stale-suppressions` は `audit` 専用の規則である `weakened-tests` の抑止を不要な抑止として検出しないことを知らなかった
- なぜ文書で防げなかったか: `docs/tooling.md` の fallow の節は `fallow-ignore-next-line weakened-tests` のみ案内している。`assertion-drop` に `next-line` が当たらない点と、`fallow-ignore-file weakened-tests` がファイル全体の検査を恒久的に外す注意を書いていない

## 根拠

確信度は high である。`fallow audit` で `next-line` が通らないことと `fallow-ignore-file` が通ること、さらに `fallow dead-code` の `stale-suppressions` がその抑止を検出しないことを手元で再現して確かめた。
重複する assertion 2 件を削除した後に `fallow audit` が失敗し、ファイル単位の抑止を仮に置いたところで差分レビューの指摘を受け、調整役の確認を経て assertion 2 件を理由コメント付きで残す方針へ戻した。
KEDB 照合（「weakened-tests」と「fallow」、「assertion-drop」と「fallow」）で次の 3 件（いずれも `status: forgotten`）が一致したが、どれも `skip-only` や設定の編集が原因で、同じ原因の学びは無かった。

- `2026-11-06-ci-only-fallow-audit-not-run-before-push.md`
- `2026-12-02-generated-config-edited-directly.md`
- `2026-12-03-template-conditional-tests-not-skip.md`

## 既存の規約

- 扱い: なし
- 場所: なし（`docs/tooling.md`「ファイルの間の関係（fallow）」は `fallow-ignore-next-line weakened-tests` の案内だけで、`assertion-drop` と `fallow-ignore-file` の注意を書いていない）
- 照合した範囲: `AGENTS.md`・`.agents/AGENTS.md`・`.agents/GEMINI.md`・`.agents/rules/`・`docs/` を「weakened-tests」で検索した

## 食い違い

- 相手: なし
- 判断: なし

## 提案

テストの assertion 削除で fallow audit の assertion-drop が出ても fallow-ignore-file weakened-tests を置かず、重複を残すか人に確認してから決める。

- `docs/tooling.md`「ファイルの間の関係（fallow）」の `Test weakening` の項に、次の 2 点を追記する
  - `assertion-drop` はファイル単位（行番号 0）で判定され、`fallow-ignore-next-line weakened-tests` では抑止できないこと
  - `fallow-ignore-file weakened-tests` は `stale-suppressions` で検出されずファイル全体の検査を恒久的に外すため置かず、重複 assertion を残して理由コメントを書くか人に確認すること

## 横断スコープ

`scripts/` 配下のすべてのテストファイル（`*.test.ts`）で、重複した assertion やテストケースを整理する同じ作業に当てはまる。
