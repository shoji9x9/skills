---
date: 2026-12-15
type: doc
priority: low
confidence: high
status: forgotten
applied-to: []
session: claude-code
---

# 空の変数をディレクトリにした出力先が `/` の直下になり、Permission denied で呼び出しが失敗した

## 事象

Issue #1299 の作業で、出力先を変数のディレクトリで組み立てた呼び出しが 2 回失敗した。
1 回目は受け入れ条件の検査で、`"$A/out.json"` の `A` を前の呼び出しで代入していたので空になり、`/out.json: Permission denied` で止まった。
2 回目はミューテーションテストの実行で、`"$TMPDIR/mut.log"` の `TMPDIR` がこの環境で設定されておらず、`/mut.log: Permission denied` で止まった。

## 根本原因

- なぜ `/` の直下に書いたか: 変数が空のまま `"$V/<file>"` を展開すると `/<file>` になる。シェルはエラーにしない。
- なぜ空だったか: 1 回目は、シェルの状態が呼び出しをまたいで残らないのに、前の呼び出しの代入を使った。2 回目は、`TMPDIR` が設定されていると思い込み、セッションで指定された scratchpad の絶対パスを使わなかった。
- なぜ防げなかったか: 規約に、出力先のディレクトリを同じ呼び出しで決めるか、`${V:?}` で空を拒否する書き方の決まりが無い。

## 根拠

2 回の呼び出しが `Permission denied` で終わったこと（transcript の 1419 行目と 2128 行目）で確かめた。
KEDB 照合（「TMPDIR」「変数が空」「set -u」）で一致する学びは無かった。

## 既存の規約

- 扱い: 強制なし
- 場所: 該当なし
- 照合した範囲: `.kaizen/`・`docs/agent-principles.md`・`docs/agent-workflow.md` を「TMPDIR」「set -u」「変数が空」で検索した。`scripts/hooks/tool-error-guides.json` にも Permission denied の案内は無い。

## 食い違い

- 相手: なし
- 判断: なし

## 提案

`docs/agent-principles.md`「シェルの書き方」に、出力先のディレクトリは同じ呼び出しの中で絶対パスとして代入し、`"${D:?}/<file>"` の形で空を拒否する、と足す。

- 効果: 同じ形の失敗が 1 つのセッションで 2 回起きた。失敗は書き込みの拒否で終わり、データの損失は無い。
- 費用: 規約の 1 行で済み、チェックは作らない。
