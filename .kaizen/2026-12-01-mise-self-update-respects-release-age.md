---
date: 2026-12-01
type: doc
priority: low
confidence: medium
status: forgotten
applied-to: []
session: claude-code
---

# mise self-update は minimum_release_age に従うので、手元の mise は CI の最新の mise にそろわない

## 事象

Issue #1170 で pnpm と zizmor を上げるとき、`docs/package-manager.md` の手順 1 に従って `mise self-update` を実行しようとした。
エージェントが実行すると、Claude Code の auto mode が破壊的な操作として止めたので、利用者に `! mise self-update -y` で実行してもらった。
このコマンドは、使っていない古いツール（pnpm 12.18.0・node 26.13.0 など）も消した。
更新先は `Selected mise 2026.11.13 (minimum release age: 7d)` と表示された 2026.11.13 で、その時点の最新の 2026.11.16 ではなかった。

## 根本原因

1. なぜ手元の mise が最新にならなかったか → `mise self-update` が `mise.toml` の `minimum_release_age = "7d"` に従い、公開から 7 日未満のバージョンを選ばなかった
2. なぜ手順がそれを想定していなかったか → `docs/package-manager.md`「lock を作る mise を CI とそろえる」は、`mise self-update` で手元の mise が最新になり、CI の `jdx/mise-action` が使う最新の mise とそろうと書いている
3. なぜ食い違いに気付けなかったか → 手順を書いたとき、公開から 7 日以内の mise のリリースがあり、かつ lock の書き方が変わる状況で、手元と CI の mise を比べていない ← 根本原因

## 根拠

`mise self-update` の出力に `minimum release age: 7d` と選んだバージョンが出たことと、`gh release list --repo jdx/mise` で 2026.11.16 が 2026-11-30 に公開済みだったことを確かめた。
CI の `mise-action` が `minimum_release_age` に従わず最新を使うかは確かめていないので、confidence は medium とした。
手元の lock は空のデータディレクトリの `mise install --locked` で通り、作業は止まらなかったので priority は low とした。
KEDB 照合: 「self-update」と「mise」、「minimum_release_age」と「mise」のどちらでも一致は無かった（exit 1）。

## 既存の規約

- 扱い: 部分的
- 場所: `docs/package-manager.md`「pnpm を bump する」の手順 1 と「lock を作る mise を CI とそろえる」
- 照合した範囲: `AGENTS.md`・`docs/`・`.agents/rules/` を「self-update」と「minimum_release_age」で検索した

## 食い違い

- 相手: なし
- 判断: なし

## 提案

`docs/package-manager.md`「lock を作る mise を CI とそろえる」に、`mise self-update` が選ぶ mise は CI より古いことがあるので、PR の CI で lock を確かめると書き足す。

- 古くなる理由: `mise self-update` は `minimum_release_age` に従い、公開から 7 日未満の mise を選ばない

- 横断スコープ: `mise self-update` を手順に書くのは `docs/package-manager.md` だけである
- エージェントが `mise self-update` を実行すると auto mode が止め、ほかのツールのアンインストールも伴うので、手順に利用者が `!` で実行すると添える
