---
date: 2027-01-02
type: doc
priority: low
confidence: medium
status: pending
applied-to: []
session: claude-code
---

# PR のレビューへの返信と Issue・PR の本文は、応答の文体（です・ます）に合わせず「である」調で書く

## 事象

PR #1359 のレビューの指摘への返信を「〜ました」「〜します」で書き、投稿の前の `lint-prose.ts` が `ja-technical-writing/no-mix-dearu-desumasu` で止めた。
2 件の返信を「である」調に書き直して投稿した。投稿・push は止まった後に実行したので、誤った本文は外に出ていない。

## 根本原因

- なぜ止まったか → 返信の文末が「です・ます」の現在形で、本文を「である」調に限る textlint の規則に当たった
- なぜ「です・ます」で書いたか → レビュアーのコメントと、利用者への応答の文体に合わせた
- なぜ事前に気付かなかったか → 文章の規約（`skills/writing-style/references/rules.md` と `docs/writing-style.md`）に文体の記述が無い。エラーを見るまで分からない

## 根拠

確信度は medium。1 回の観測だが、エラーの出力が規則の名前と箇所を示し、文末を直すと同じチェックが通った。
同じ 2 件のうち、「〜ました」だけの返信は指摘されなかった。規則は「です・ます」の形をすべて検出するわけではない。
KEDB 照合（「no-mix-dearu-desumasu 返信」「です 文体」「ですます lint」「ですます 投稿」）で、同じ事象の記録は見つからなかった。

## 既存の規約

- 扱い: なし
- 場所: なし
- 照合した範囲: `AGENTS.md`・`docs/`・`skills/writing-style/`・`.agents/rules/` を「ですます」「である調」「常体」「敬体」「文体」「no-mix」で検索した

## 食い違い

- 相手: なし
- 判断: なし

## 提案

`docs/writing-style.md` に、Markdown・Issue と PR の本文・レビューへの返信は「である」調で書き、利用者への応答だけは「です・ます」でもよい、と足す。

- 新しいチェックは作らない。投稿の前に `lint-prose.ts` を通す手順が既にあり、今回もそこで止まった
