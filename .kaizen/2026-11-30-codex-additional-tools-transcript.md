---
date: 2026-11-30
type: hook
priority: high
confidence: medium
status: applied
applied-to: [skills/kaizen/scripts/kaizen-candidate-scan.sh, scripts/skills/kaizen/hooks/kaizen-precommit-gate.test.ts, scripts/skills/kaizen/hooks/kaizen-precommit-gate.mutations.json]
session: codex
recurrence-of: [2026-09-09-codex-transcript-schema-drift-blocks-kaizen.md]
---

# Codex がツール定義を記録するとコミット前の kaizen チェックが停止する

## 事象

Dependabot PR #1169 の修正をコミットするとき、kaizen が `unsupported or malformed record` を返して操作を止めた。

## 根本原因

走査ツールは、判定できないレコードが 1 件でもあると終了コード 2 を返す。
該当行は `response_item` 内の `additional_tools` であり、この形を走査ツールは認識しない。
既存の回帰テストで扱う Codex のレコードに、この形が含まれていない。

## 根拠

手元の走査とレコードの構造から停止箇所を確認した。定義の内容ごとの挙動は未確認なので、確信度は medium とした。
過去にも Codex が追加した別のレコードで同じチェックが停止した（Issue #322）。

2026-11-30 に、Issue #1171 で原因を再現した。手元の Codex の transcript のうち、`additional_tools` を含む 17 件では、payload の欄がすべて id・role（developer）・tools（配列）・type だった。
`additional_tools` だけを含む合成の transcript で、走査ツールは exit 2 を返した。
同じ 17 件のうち 5 件は、`item_completed` の `McpToolCall`・`ImageView` でも exit 2 になったので、同じ Issue で 2 つの形も読むようにした。
直した後は、11 月以降の Codex の transcript 23 件がどれも exit 2 にならなかった。

## 既存の規約

- 扱い: 明確
- 場所: `skills/kaizen/references/extract.md`「抽出手順」は、解釈できないセッション記録を候補 0 件として扱わないよう定めている。
- 照合した範囲: kaizen の走査ツール、抽出手順、リポジトリのテストとルールで `additional_tools` を検索した。

## 食い違い

- 相手: なし
- 判断: なし

## 提案

Codex がツール定義だけを記録する `additional_tools` の構造を確かめ、既存の回帰テストに追加する。

- 定義だけを運ぶ形と、会話を運ぶ未知の形をそれぞれ試す。後者を受け取った場合は停止することを確かめる。
- 今回は学びの記録までを行う。
