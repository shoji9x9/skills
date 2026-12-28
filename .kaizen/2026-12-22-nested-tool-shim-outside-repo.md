---
date: 2026-12-22
type: doc
priority: low
confidence: high
status: applied
applied-to: [AGENTS.md]
session: claude-code
---

# リポジトリの外で動かすツールは、そのツールが中で呼ぶツールも実体のパスで PATH に置く

## 事象

Issue #1323 で、違反を置いた使い捨ての clone で `actionlint` を実体のパスから起動し、違反を検出するかを確かめた。
終了コードは 3 で、違反の指摘は出ていなかった。`actionlint` が中で呼ぶ `shellcheck` が mise の shim で、clone の `mise.toml` を信頼していないため起動できなかったからである。
終了コードが 0 以外かだけを見ていれば、違反を検出したと誤って読むところだった。

## 根本原因

- なぜ終了コードが 3 だったか: `actionlint` が子プロセスの `shellcheck` を PATH から名前で呼び、shim が失敗した
- なぜ shim が呼ばれたか: 実体のパスに解決したのは、直接起動する `actionlint` だけだった
- なぜ気づかなかったか: `AGENTS.md` は、中で別のツールを呼ぶ例として `node` だけを挙げている。`actionlint` と `shellcheck` の組は書かれていない

## 根拠

確信度は high。`shellcheck` の実体のディレクトリを PATH の先頭に足して同じ clone で実行し直すと、終了コードが 1 になり、置いた違反の指摘が出た。
KEDB 照合（「shellcheck」と「shim」、「actionlint」と「PATH」）では、同じ事象の記録は無かった。shim がリポジトリの外で解決できない事象は `2026-10-09-shim-cd-recurred-after-apply.md` にあるが、直接起動するツールの失敗である。

## 既存の規約

- 扱い: なし
- 場所: なし（近い規約は `AGENTS.md`「技術スタック」の shim の項で、中で呼ばれるツールは `node` だけを扱う）
- 照合した範囲: `AGENTS.md`・`docs/agent-principles.md`・`docs/agent-workflow.md`・`docs/tooling.md` を「mise which」「shellcheck」で検索した

## 食い違い

- 相手: なし
- 判断: なし

## 失敗の種類

- 種類: 条件で振る舞いを変えたい
- 理由: `actionlint` をリポジトリの外で使う状態で、中で呼ばれる `shellcheck` の実体があるディレクトリを PATH に足さなかった

## 提案

`AGENTS.md` の shim の項に、ツールが中で呼ぶツール（`actionlint` が呼ぶ `shellcheck` など）も、実体のディレクトリを PATH の先頭に足すと書く。

- 違反を置いた確認では、終了コードに加えて、置いた違反の指摘が出力にあることを確かめる
