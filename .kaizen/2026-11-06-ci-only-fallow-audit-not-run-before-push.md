---
date: 2026-11-06
type: doc
priority: high
confidence: high
status: pending
applied-to: []
session: claude-code
---

# push の前に CI だけで実行する fallow audit を手元で実行せず、テストの表の文字列で Lint が失敗した

## 事象

2026-11-06、PR #922 の最初の push の後、CI の `Lint` が失敗した。
`fallow audit --base origin/main` が、`child-timeout.test.ts` の表に書いた文字列 `"test.skip.each([1])(x)"` を、テストを飛ばす書き方（weakened-tests、skip-only）として検出した。
同じ表の `"it.skip"` は検出されなかった。
手元では lefthook の pre-commit だけを実行しており、`fallow audit` は実行していなかった。

2027-01-02 に再発した。PR #1363 で、外した機能のテストを消した（25 件から 14 件）後、手元では pre-commit だけを実行して push し、CI の `Lint` が `kind=removed-tests` で失敗した。
この検出はファイル単位なので、オーナーの承認を得てファイル単位の抑止を一時的に置いた。push の前に実行していれば、PR を作る前に承認を求められた。

## 根本原因

- なぜ失敗したか → `fallow audit` は、テストのファイルの中の文字列も、テストを飛ばす書き方として読むことがある
- なぜ push の前に気付かなかったか → `AGENTS.md` は `fallow audit` を CI だけで実行すると書くが、push の前に手元で実行する手順が無い
- なぜ手順が無いか → CI だけのチェック（`fallow audit`・CRAP）は差分とカバレッジが要るので pre-commit に入れておらず、文書も実行する時点を書いていない

## 根拠

CI の `Lint` のログに `weakened-tests:scripts/lib/testing/child-timeout.test.ts:432:test.skip.each,severity=error,kind=skip-only` が出た。文字列を替えると、手元の `fallow audit` は exit 0 になった。
2027-01-02 に同じ原因（push の前に手元で `fallow audit` を実行する手順が無い）で再発したので、確信度を medium から high に上げた。
PR #1363 の CI のログに `weakened-tests:scripts/orca/setup.test.ts:0:test cases 25 -> 14,severity=error,kind=removed-tests` が出て、手元の `fallow audit` でも同じ出力を再現した。
KEDB 照合（「fallow audit」と「push」、「weakened-tests」と「fallow」）で、このノートと `2026-12-29-fallow-assertion-drop-no-file-ignore.md` が一致した。後者は抑止の置き方の学びで、原因が違う。

## 既存の規約

- 扱い: なし
- 場所: なし（`docs/tooling.md` の fallow の節は、CI だけで実行することと抑止の書き方を書くが、push の前に手元で実行する手順を書いていない）
- 照合した範囲: `AGENTS.md`・`docs/`・`.agents/rules/` を「fallow audit」「push の前」で検索した

## 食い違い

- 相手: なし
- 判断: なし

## 提案

`docs/tooling.md` の fallow の節に、テストを変えた PR は push の前に手元で `fallow audit` を実行すると書く。

- コマンドは CI と同じ `pnpm exec fallow audit --base origin/main --dead-code-baseline .config/fallow/dead-code-baseline.json` にする
- テストの表に `.skip.each` のような文字列を書くと、`fallow audit` がテストを飛ばす書き方として検出することも添える
- 外した機能のテストを消すと `removed-tests` がファイル単位で出る。抑止には人の承認が要るので、PR を作る前に承認を求めることも添える
