---
date: 2026-12-28
type: doc
priority: medium
confidence: medium
status: applied
applied-to: [docs/package-manager.md, AGENTS.md, docs/agent-workflow.md, docs/vulnerability-handling.md]
session: claude-code
recurrence-of: [2026-12-14-mise-tool-bump-run-full-tests.md]
---

# npm の開発ツール（jscpd など）を上げる PR でも、push の前にテストを全件実行する

## 事象

jscpd を 5.4.3 から 5.4.4 に上げる Dependabot の PR（#1339）で、手元では lint・型の検査・重複のチェックだけを実行して push した。
CI の `Unit tests` で `scripts/gates/code/check-duplicates.test.ts` の 1 件が失敗し、手戻りの commit と CI の再実行が要った。
このテストは、`check-duplicates.ts` が jscpd を子プロセスで呼んだ結果を確かめる。

## 根本原因

1. なぜ CI で初めて見つかったか: ベースラインを作り直して重複のチェックが成功したことで、jscpd の影響を確かめ終えたと判断し、`Unit tests` は CI に任せた。
2. なぜその判断になったか: 影響を「ツールがこのリポジトリのファイルに出す結果」だけで見積もり、ツールを子プロセスで呼ぶスクリプトのテストを範囲に入れなかった。`2026-12-14-mise-tool-bump-run-full-tests.md` と同じ原因である。
3. なぜ適用した規約で防げなかったか: 「push の前に `pnpm test` を全件実行する」は、`docs/package-manager.md` の mise のツールの節と、pnpm・脆弱性対応の手順にだけある。
   npm の開発ツールを上げる Dependabot の PR の手順は、この節を案内していないので、作業中に読まなかった。

## 根拠

確信度の理由: 失敗したテストと、jscpd 5.4.4 の変更（ちょうど 5 行の重複も数える）が 1 対 1 で対応し、手元で再現した。
一致した学びは applied なので、この一致を理由に確信度を上げない。

- KEDB 照合: `"更新" "Dependabot"` などで一致した学びのうち、根本原因が同じなのは `2026-12-14-mise-tool-bump-run-full-tests.md` だけだった。

## 既存の規約

- 扱い: 埋もれている
- 場所: `docs/package-manager.md`「mise のツールのバージョンの指定」と、`docs/agent-workflow.md` の検証の範囲の節
- 照合した範囲: `AGENTS.md`・`docs/`・`.agents/rules/` を `pnpm test`・`全件`・`テスト全体` で検索した

## 食い違い

- 相手: なし
- 判断: なし

## 失敗の種類

- 種類: 条件で振る舞いを変えたい
- 理由: テストを全件実行する規約が mise のツールの節にだけあり、npm の開発ツールを上げる状態で子プロセスで呼ぶツールのテストを範囲に入れなかった

## 提案

規約の対象を、mise のツールから「リポジトリのスクリプトが子プロセスで呼ぶツール」に広げ、npm の開発ツール（jscpd・fallow・oxlint など）を含むと書く。

- 対象: `docs/package-manager.md` の「push の前に `pnpm test` を全件実行する」の文。同じ文を別の場所に足さない。
- Dependabot の PR に手で commit を足すときに読まれるよう、`AGENTS.md` の `package-manager.md` への案内に、依存の更新で読むことを書く。
- 新しいチェックは作らない。CI の `Unit tests` が同じ失敗を検出するので、効果は手戻りを 1 往復減らすことに限られる。
