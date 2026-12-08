---
paths:
  - "scripts/gates/**"
  - "scripts/hooks/**"
  - "lefthook.yml"
  - ".github/workflows/**"
  - "**/*.mutations.json"
  - "skills/*/scripts/**/*-check.*"
  - "skills/*/scripts/**/*-gate.*"
  - "skills/*/scripts/**/*-guard.*"
  - "skills/*/checks.json"
  - ".claude/settings.json"
  - ".codex/**"
  - ".github/hooks/**"
  - ".agents/hooks.json"
applyTo: "scripts/gates/**,scripts/hooks/**,lefthook.yml,.github/workflows/**,**/*.mutations.json,skills/*/scripts/**/*-check.*,skills/*/scripts/**/*-gate.*,skills/*/scripts/**/*-guard.*,skills/*/checks.json,.claude/settings.json,.codex/**,.github/hooks/**,.agents/hooks.json"
trigger: model_decision
description: "チェックを作る前に、効果と費用を書く。対象: scripts/gates/**, scripts/hooks/**, lefthook.yml, .github/workflows/**, **/*.mutations.json, skills/*/scripts/**/*-check.*, skills/*/scripts/**/*-gate.*, skills/*/scripts/**/*-guard.*, skills/*/checks.json, .claude/settings.json, .codex/**, .github/hooks/**, .agents/hooks.json"
---

# チェックを作る前に、効果と費用を書く

新しいチェック（pre-commit・CI・Hook）は、作り始める前に効果と費用を Issue か PR の本文に書き、見合うときだけ作る。
仮想の懸念からチェックを作り、レビューが判定の抜けを指摘するたびに例外と分岐を足すと、効果に比べて費用の大きいチェックが残る。

## 作る前に書く効果と費用

効果として、次の 2 つを書く。

- 実際に起きた誤りの記録（Issue・PR・kaizen の学び）と、同じ種類の誤りが繰り返されているか。記録が無く、起きうると考えただけなら、そう書く。
  記録が 1 回だけなら、チェックを作らずに規約の追記で閉じることを基本にする。
- チェックが無いときに、その誤りが起きやすいか。頻度と、ほかに気付く手段（レビュー・CI や実行時のエラー）があるかを書く。

費用として、次の 3 つを書く。

- 例外の一覧（免除・対象外のファイル）が要るか
- 判定する対象の書き方（表記・構文・入力の形）の数だけ、分岐が要るか
- 実行時間。pre-commit と Hook は毎回実行されるので、特に書く

## 判断

効果が小さいか、費用が効果に見合わないときは、チェックを作らずに規約の追記（`AGENTS.md`・rule・`docs/`）で終える。
追記で終えたことと、その理由を Issue か PR に残す。

チェックを作ると決めたら、`state-space-and-mutation-proof.md` の手順で入力の状態を列挙してから書く。

## レビューが判定の抜けを続けて指摘したとき

チェックを作る PR で、レビューが判定の抜け（扱っていない書き方・入力の状態）を続けて指摘したら（目安は 3 巡。1 回のレビューを 1 巡と数える）、それ以上直し続ける前に、チェックをやめて規約の追記に切り替えるかを利用者に確かめる。
利用者に確かめられない実行（自律実行のループ、`pr-finalize-loop` の `--defer-decisions` など）では、その時点の状況と切り替える案を、`pr-finalize-loop` の判断待ちの印を付けて PR に残し、決めるのを利用者に任せる。
呼び出し側で入力の形を読む検査は、配布スキル `kaizen` の `references/apply.md`「機構の置き場所は原因を持つ側から選ぶ」の 2 巡の基準を、この 3 巡より先に当てる。
抜けの指摘が続くのは、判定する対象の書き方が、費用を見積もったときより多いからである。
入力の形式を変える（構造化する）案があれば、同じ確認に並べる（`state-space-and-mutation-proof.md`「入力を構造化するか、自由記述を解析するか」）。

## ミューテーションテストの定義

ミューテーションテストの定義を作るかは、判定ごとに `docs/testing.md`「定義を作る対象」の 3 つの条件で決める。ここへ転記しない。
チェックを作ると決めたことは、そのチェックのすべての判定に定義を作る理由にならない。

## kaizen の提案

kaizen が機構（Hook・lint・CI のチェックなど）を提案するときも、提案に効果と費用を書き、同じ基準で作るかを決める。
kaizen の側の基準は、配布スキル `kaizen` の `references/apply.md`「機構を作る前に効果と費用を書く」で定義する。

## チェックの置き場所

新しいチェックは、チェックする対象で `scripts/gates/` の分類を選び、どれにも当たらなければ分類を足す。分類は次のとおりである。

| 分類 | チェックする対象 |
| --- | --- |
| `docs/` | 文書の構造・参照・階層・サイズ |
| `prose/` | 文章の表現（使わない語・時期に依る記述） |
| `packaging/` | スキル・rule・eval の宣言・frontmatter・索引と、インストール済みのコピーの整合 |
| `code/` | コード・設定ファイルの中身（拡張子・配置・制御文字・YAML・抑止コメント） |
| `types/` | 型の検査を外す書き方（JSDoc の型） |
| `tooling/` | lint と整形のツールの対象範囲と起動 |
| `supply-chain/` | 依存とツールの取り込み（mise のツールが公開から期間を経たか） |

## 実行中のセッション自身をチェックする仕組みの範囲を広げるとき

Hook や commit 前のチェックのように、実行中のセッション自身の呼び出しをチェックする仕組みの範囲を広げるときは、自分の呼び出しが新たに何に当たるかを先に 1 行で述べる。
