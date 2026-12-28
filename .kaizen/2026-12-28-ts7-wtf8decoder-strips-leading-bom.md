---
date: 2026-12-28
type: upstream
priority: low
confidence: high
status: pending
applied-to: []
session: agy
---

# `typescript/sync` の `Wtf8Decoder` が先頭に BOM を持つ文字列リテラルの先頭文字を落とす

## 事象

Issue #1345 で TypeScript 6.0.3 から 7.1.2 の同期コンパイラ API（`typescript/sync`）へ移行した。
全 918 ファイルに対する `code-strings.ts` の出力を移行前後で比較したところ、`scripts/gates/packaging/check-skill-frontmatter.test.ts` の 1 ファイルだけで桁の位置が 1 桁ずれた。
このファイルの 23 行目にある先頭に UTF-8 の BOM（U+FEFF）を含む文字列リテラルで、移行前の `node.text` は先頭の U+FEFF を保っていたが、移行後の `node.text` では落ちていた。

## 根本原因

1. なぜ移行後の `node.text` から先頭の U+FEFF が落ちたか: `typescript/sync` がバイナリ応答から文字列を復元する `Wtf8Decoder` が、先頭の BOM を取り除いて返すためである。
2. なぜ `Wtf8Decoder` が BOM を取り除くか: `wtf8.js` で `Wtf8Decoder` が `TextDecoder` を継承し、`api.js` が引数なしで `new Wtf8Decoder()` を生成しているためである。
   `TextDecoder` は `ignoreBOM` のデフォルトが `false` であり、先頭の U+FEFF を落とす。
3. なぜこのリポジトリのコードでは直せないか: デコーダの生成は `typescript` パッケージの内部にあり、呼び出し側から `ignoreBOM: true` を渡す手段が無い。根本原因は上流の `typescript` にある。

## 根拠

確信度の理由: `node_modules/typescript/dist/api/node/wtf8.js` の実装と、`check-skill-frontmatter.test.ts` の該当箇所で 1 桁を補正すると移行前の SHA-256 と完全一致することを手元で再現して確かめた。

- 観測: TypeScript 6.0.3 と 7.1.2 の出力比較スクリプトで、全 918 ファイルのうち 1 ファイル（23 行目の BOM を含む文字列リテラル）だけで `columns` と `starts` が 1 桁ずれた。`lint-prose` の検出結果には影響が無かった。
- KEDB 照合: `"TextDecoder" "BOM"` で照合し、一致する学びは無かった。

## 既存の規約

- 扱い: なし
- 場所: なし
- 照合した範囲: `AGENTS.md`・`docs/`・`.agents/rules/`・`.agents/AGENTS.md`・`.agents/GEMINI.md` を `TextDecoder`・`ignoreBOM` で検索した

## 食い違い

- 相手: なし
- 判断: なし

## 提案

`typescript/sync` の API（`node.text`）で先頭に BOM（U+FEFF）を含む文字列リテラルを読むときは、先頭の U+FEFF が落ちる上流の挙動を前提にし、上流の `Wtf8Decoder` が修正されたら確認し直す。

- 原因は上流の `typescript` にあるので、リポジトリ内に回避のチェックは作らない。
- `typescript` の上流で `Wtf8Decoder` に `ignoreBOM: true` が入ったバージョンへ更新した時点で、この学びを整理する。
