---
date: 2026-12-29
type: doc
priority: medium
confidence: medium
status: pending
applied-to: []
session: agy
---

# 同じ lockfile を書き換える mise upgrade コマンドは並列に実行しない

## 事象

Issue #1342 で node と pnpm の更新を進める際に、`mise upgrade node` と `mise upgrade pnpm --bump` を同じターンで並列に実行した。
先に終わった `mise upgrade node` が `mise.lock` を書き換えたため、後から終わった `mise upgrade pnpm --bump` が導入中に lockfile が変更されたとして終了コード 1 で失敗し、再実行の手戻りが生じた。

## 根本原因

1. なぜ `mise upgrade pnpm --bump` が失敗したか: 実行中に別のプロセス（`mise upgrade node`）が同じ `mise.lock` を更新し、mise が整合を守るために lockfile の更新を中止したためである。
2. なぜ 2 つの `mise upgrade` を並列に実行したか: 更新対象が node と pnpm で別ツールだったため、独立したコマンドだと判断して並列に呼び出した。
3. なぜ防げなかったか: `docs/package-manager.md` に、複数のツールを `mise upgrade` で更新するときに共通の `mise.lock` へ書き込むため並列実行を避ける注意が書かれていなかった。

## 根拠

1 回の観測で原因を 1 つに絞れているため、確信度は `medium` とする。
並列実行した 2 つのコマンドのうち、先に完了した `mise upgrade node` が `mise.lock` を更新し、続けて終わった `mise upgrade pnpm --bump` が lockfile 変更を理由に終了コード 1 で失敗した。その後 `mise lock` を単独で実行すると、終了コード 0 で完了した。

- KEDB 照合: `"mise.lock" "upgrade"`・`"並列" "mise"`・`"競合" "lock"` を実行し、すべて一致なし（終了コード 1）だった。

## 既存の規約

- 扱い: なし
- 場所: なし
- 照合した範囲: `mise upgrade`・`mise.lock`・`並列`・`同時` の 4 語で `AGENTS.md`・`.agents/AGENTS.md`・`.agents/GEMINI.md`・`.agents/rules/`・`docs/` の全ファイルを検索した。

## 食い違い

- 相手: なし
- 判断: なし

## 提案

同じ lockfile（`mise.lock` など）を書き換える更新コマンドは並列に実行せず 1 つずつ順に実行する（`docs/package-manager.md` に `mise upgrade` の注意を足す）。

- 複数ツールの更新手順（`docs/package-manager.md` と `docs/vulnerability-handling.md`）で、個別の `mise upgrade <tool>` を並列起動せず順に実行するか、1 回の呼び出しにまとめる旨を明記する。
- 新しいチェックは作らない。mise 本体が競合を検知して即座に終了コード 1 で止め、lockfile を保護するため、機構の費用に見合わない。
