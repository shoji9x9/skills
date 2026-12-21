---
date: 2026-12-08
type: doc
priority: low
confidence: medium
status: forgotten
applied-to: []
session: claude-code
---

# agy の run_command で mise のツールを呼ぶ実測を組み、agy の実行を 1 回むだにした

## 事象

Issue #1246 の pr-2 で、tool-error-guide の案内が届くかを `agy -p` で確かめた。失敗させるコマンドを `python3 -c ...` で書いた。
agy の `run_command` は `bash: line 1: python3: command not found` で終了コード 127 になり、案内の一覧のどの行にも当たらなかった。
週の利用上限が近い agy の実行を 1 回使い、bash だけで書いたコマンドに替えて、2 回目で確かめられた。

## 根本原因

自分のシェル（mise の shim が PATH にある）と、agy の `run_command` が同じ PATH を持つと置いた。
なぜそう置いたか。同じリポジトリで起動した agy なので、ツールも同じものが使えると考え、実測のコマンドを書く前に agy のシェルの PATH を確かめなかった。
なぜ確かめなかったか。AGENTS.md は mise の shim がリポジトリの外で解決できないことは書くが、別のエージェントのシェルで解決できるかは書いていない。

## 根拠

確信度の理由: 127 で終わったことは agy の transcript で確かめた。agy のシェルの PATH の中身は確かめていない。
KEDB 照合（「agy」「PATH」「mise」）で、同じ原因の学びは見つからなかった。

## 既存の規約

- 扱い: 規約の外
- 場所: `AGENTS.md`「技術スタック」の mise の shim の箇条（リポジトリの外のディレクトリだけを扱う）
- 照合した範囲: `AGENTS.md`、`docs/tooling.md` の agy の段落、`.kaizen/` を上の語で検索した

## 食い違い

- 相手: なし
- 判断: なし

## 提案

`docs/tooling.md` の agy の Hook の段落に、agy の `run_command` は mise のツール（python3 など）を PATH に持たないことと、`agy -p` で確かめるコマンドは bash の組み込みと coreutils で書くことを足す。
