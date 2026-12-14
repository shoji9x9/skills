---
date: 2026-12-14
type: doc
priority: medium
confidence: medium
status: pending
applied-to: []
session: claude-code
---

# mise のツールを上げたら、push の前にテストを全件実行する

## 事象

shfmt を 3.14.1 から 3.15.0 に上げた PR で、手元では整形し直した 4 本のスクリプトに関係するテストと変異だけを実行して push した。
CI の Unit tests で `scripts/lib/text/code-comments.test.ts` の 1 件が失敗し、手戻りの commit と CI の再実行が要った。

## 根本原因

- なぜ CI で初めて見つかったか: 手元では、ツールが整形・lint したファイル（`.sh`）に関係するテストだけを選んで実行した。
- なぜその範囲にしたか: ツールを上げた影響を「ツールがリポジトリのファイルに出す結果」だけで見積もり、リポジトリのスクリプトがそのツールを子プロセスで呼んで出力を解析する使い方（`code-comments.ts` の `shfmt --to-json`）を範囲に入れなかった。
- なぜ見落としたか: `docs/package-manager.md` のツールを上げる手順は、公開期間のチェックと lock の確かめ方だけを書き、push の前にテストを全件実行することを求めていない。

## 根拠

確信度の理由: 1 回の観測だが、失敗したテストと shfmt 3.15.0 の変更（区切りの行が無い heredoc を EOF までの本文として読む。mvdan/sh#1428）が 1 対 1 で対応し、shfmt 3.14.1 と 3.15.0 で挙動の差を手元で再現した。
KEDB 照合（「shfmt」と「mise」、「バージョン」と「pnpm test」、「ツールを上げ」と「テスト」、「依存」と「全体のテスト」、「上げ」と「shellcheck」）は、どれも一致が無かった。

## 既存の規約

- 扱い: なし
- 場所: なし（`docs/package-manager.md`「mise のツールのバージョンの指定」は、上げた後に公開期間のチェックを手元で実行することだけを求める）
- 照合した範囲: `AGENTS.md`・`docs/`・`.agents/rules/` を「ツールを上げたら」「push の前に」「pnpm test」「shfmt --to-json」で検索した

## 食い違い

- 相手: 利用者の指示（メモリ「ローカルのミューテーションテストは絞る」）
- 内容: 対象はミューテーションテストで、ユニットテストの全件実行とは対象が重ならないので、両立する
- 判断: なし

## 提案

mise のツールを上げたら、push の前に `pnpm test` を全件実行する（リポジトリのスクリプトがそのツールを子プロセスで呼び、出力を解析していることがあるため）。

- 適用先は `docs/package-manager.md`「mise のツールのバージョンの指定」の、公開期間のチェックを手元で実行する段落の直後にする。
- 例として、`scripts/lib/text/code-comments.ts` が `shfmt --to-json` の構文木を読むことを挙げる。
- 機構（CI 以外のチェック）は足さない。CI の Unit tests が同じ失敗を検出するので、効果は手戻りを 1 往復減らすことに限られる。
