---
date: 2026-12-01
type: doc
priority: low
confidence: high
status: forgotten
applied-to: []
session: claude-code
---

# ミューテーションテストの定義の expect_failing には、describe の名前を前に付けた完全な名前を書く

## 事象

`check-eval-split.mutations.json` を新しく足したとき、`expect_failing` にテストの名前（`test` に渡した文字列）だけを書いた。
テストは `describe("Dependabot のブランチ")` の中にあったので、ランナーが「実在しないテスト名がある」で exit 2 にした。
vitest の JSON の出力の `fullName` を調べ、describe の名前と空白を前に付けて書き直すと、3 件の変異がすべて proven になった。

## 根本原因

1. なぜ exit 2 になったか → ランナーは vitest の `fullName`（describe の名前とテストの名前を空白でつないだもの）でテストを照合するが、定義には describe の名前を付けずに書いた
2. なぜ付けなかったか → 既存の定義（`check-vendor.mutations.json` など）を書式の手本にしたが、それらのテストは describe の外にあり、名前に describe の名前が付いていなかった
3. なぜ手本から分からなかったか → `docs/testing.md` の定義の表は `expect_failing` を「失敗するはずのテストの名前の一覧」とだけ書き、describe の中のテストの名前の書き方を書いていない ← 根本原因

## 根拠

describe の名前を付けない形で exit 2、付けた形で 3 proven になることを、同じ定義で実行して確かめたので high とした。
KEDB 照合: 「expect_failing」と「mutations.json」で `2026-09-27-new-test-reshapes-existing-mutations.md` などが当たった。
どれもテストの名前を変えたときの追随の話で、describe の中の名前の書き方は扱っていない。「describe」と「expect_failing」では `2026-10-07-bulk-rewrite-keyed-checks.md` だけが当たり、同じく内容は違う。
影響は 1 回の再実行（約 1 分）で、作業は止まらなかったので priority は low とした。

## 既存の規約

- 扱い: なし
- 場所: なし（`docs/testing.md` の定義の表は、`expect_failing` を「テストの名前の一覧」とだけ書く）
- 照合した範囲: `AGENTS.md`・`docs/`・`.agents/rules/` を「expect_failing」「fullName」「describe の名前」で検索した

## 食い違い

- 相手: なし
- 判断: なし

## 提案

`docs/testing.md` の定義の表の `expect_failing` の行に、describe の中のテストは describe の名前と空白を前に付けた完全な名前（vitest の `fullName`）で書くと足す。

- 横断スコープ: 同じ照合をするのは `scripts/mutation/check-mutation-proof.ts` だけである
- 機構（任意）: ランナーが「実在しないテスト名」で止めるときに、末尾がその名前に一致する `fullName` があれば候補として出す。効果は 1 回の観測で、費用は出力の分岐 1 つなので、文書の追記を先にし、再発したら足す
