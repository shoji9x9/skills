---
date: 2026-12-14
type: doc
priority: medium
confidence: medium
status: applied
applied-to: [docs/package-manager.md, docs/agent-workflow.md, docs/vulnerability-handling.md]
session: claude-code
recurrence-of: [2026-10-08-cross-file-test-not-run-before-push.md]
---

# mise のツールを上げたら、push の前にテストを全件実行する

## 事象

shfmt を 3.14.1 から 3.15.0 に上げた PR で、手元では整形し直した 4 本のスクリプトに関係するテストと変異だけを実行して push した。
CI の Unit tests で `scripts/lib/text/code-comments.test.ts` の 1 件が失敗し、手戻りの commit と CI の再実行が要った。

## 根本原因

- なぜ CI で初めて見つかったか: 手元では、ツールが整形・lint したファイル（`.sh`）に関係するテストだけを選んで実行した。
- なぜその範囲にしたか: ツールを上げた影響を「ツールがリポジトリのファイルに出す結果」だけで見積もり、リポジトリのスクリプトがそのツールを子プロセスで呼んで出力を解析する使い方（`code-comments.ts` の `shfmt --to-json`）を範囲に入れなかった。
- なぜ見落としたか: `docs/package-manager.md` のツールを上げる手順は、公開期間のチェックと lock の確かめ方だけを書き、push の前にテストを全件実行することを求めていない。
- 同じ形の先行の学び（`2026-10-08-cross-file-test-not-run-before-push.md`）と同じく、「検証は目的を果たす最小の範囲で実行する」に従って、変えたファイルから実行するテストを選んだ。
  そのため、変えたファイルの名前からは選ばれないテスト（ここでは、入力がツールの実行ファイルであるテスト）を外した。
  先行の学びを適用した pre-commit の `cross-file-tests`（`lefthook.yml`）は、glob を付けずに毎回実行するので、`mise.lock` だけの commit でも動く。
  ただし、実行するのは他のファイルを走査する 3 件のテストに固定されていて、ツールの実行ファイルを入力にするテスト（`code-comments.test.ts` など）は入っていない。

## 根拠

確信度の理由: 1 回の観測だが、失敗したテストと shfmt 3.15.0 の変更（区切りの行が無い heredoc を EOF までの本文として読む。mvdan/sh#1428）が 1 対 1 で対応し、shfmt 3.14.1 と 3.15.0 で挙動の差を手元で再現した。
KEDB 照合は、ツールの名前と作業の語（「shfmt」と「mise」、「バージョン」と「pnpm test」など）では一致が無かった。
失敗の型の語（「CI の Unit tests」と「push」、「最小の範囲」と「テスト」）では、`2026-10-08-cross-file-test-not-run-before-push.md`（status: applied）が一致した。
根本原因を読み比べて同じ形と判断し、`recurrence-of` に記録した。
一致したノートは applied なので、この一致を理由に確信度を上げない。

## 既存の規約

- 扱い: なし
- 場所: なし。`docs/package-manager.md`「mise のツールのバージョンの指定」は、上げた後に公開期間のチェックを手元で実行することだけを求める。
  `docs/agent-principles.md`「確かめ方」の「検証は目的を果たす最小の範囲で実行する」（理由は `docs/agent-workflow.md` の同じ名前の節）は、範囲を絞る側の原則で、ツールを上げたときの範囲は扱わない
- 照合した範囲: `AGENTS.md`・`docs/`・`.agents/rules/` を「ツールを上げたら」「push の前に」「pnpm test」「shfmt --to-json」「最小の範囲」で検索した

## 食い違い

- 相手: `docs/agent-principles.md`「確かめ方」の「検証は目的を果たす最小の範囲で実行する」
- 内容: 原則は範囲を絞る側に働き、提案は全件を実行する。ツールを上げたときにこの原則に従って変えたファイルから範囲を選ぶと、今回の失敗になる
- 判断: 条件で分ける
- 条件: ツールを上げたときは、そのツールを呼ぶすべての処理が目的の範囲に入るので、`pnpm test` を全件実行する。それ以外の検証は、原則どおり目的を果たす最小の範囲で実行する（Issue #1298 で利用者が決めた）
- 相手への書き足し: 条件は、原則の理由と実例を置く `docs/agent-workflow.md` の同じ名前の節に書き、セッション開始時に読む `docs/agent-principles.md` の箇条には書かない。読み込む文書を増やさないと利用者が決めた

## 失敗の種類

- 種類: 条件で振る舞いを変えたい
- 理由: 範囲を絞る無条件の原則に従った結果、ツールを上げたという状態で、そのツールを子プロセスで呼ぶテストを範囲から外した

## 提案

mise のツールを上げたら、push の前に `pnpm test` を全件実行する（リポジトリのスクリプトがそのツールを子プロセスで呼び、出力を解析していることがあるため）。

- 適用先は `docs/package-manager.md`「mise のツールのバージョンの指定」の、公開期間のチェックを手元で実行する段落の直後にする。
- 例として、`scripts/lib/text/code-comments.ts` が `shfmt --to-json` の構文木を読むことを挙げる。
- 判断待ちの食い違いを apply で利用者に示す。案は、原則の節に「ツールを上げたときは、そのツールを呼ぶすべての処理が目的の範囲に入る」と例外の条件を足すこと（`条件で分ける`）である。原則の理由（広い一括実行の副作用）は、作業ツリーを変えない `pnpm test` には当たらない。
- 機構（CI 以外のチェック）は足さない。CI の Unit tests が同じ失敗を検出するので、効果は手戻りを 1 往復減らすことに限られる。
