---
date: 2026-12-08
type: doc
priority: low
confidence: medium
status: forgotten
applied-to: []
session: claude-code
---

# 使い捨てのスクリプトで YAML を読むときは、リポジトリの共有モジュールか、そこと同じ import の形で js-yaml を使う

## 事象

PR #1241 のレビューの指摘を確かめるため、ワークフローのジョブごとに依存を入れるかを数える使い捨てのスクリプトを書いた。
python3 の `yaml` を使うと `ModuleNotFoundError`、次に `js-yaml` を default import すると `SyntaxError` で失敗し、3 回目に名前空間の import（`import * as yaml from "js-yaml"`）で通った。

## 根本原因

- なぜ失敗したか → 実行環境に無いモジュールと、`js-yaml` に無い default export を使った
- なぜ使ったか → リポジトリが YAML を読む方法（共有モジュールの `scripts/lib/text/yaml-as.ts`。`js-yaml` は読み込む名前を指定して import する）を確かめずに、記憶で書いた
- なぜ確かめなかったか → 使い捨てのスクリプトは 1 回で捨てるので、既存のコードを調べる手間を省いた

## 根拠

確信度は medium である。観測は 1 回で、失敗はどちらもツールのエラーとして transcript に残っている。
KEDB 照合（「YAML」と「使い捨て」）では `2026-10-05-adhoc-script-labels-unverified.md`（applied）が当たったが、分類のラベルの検証の学びで、原因は別である。

## 既存の規約

- 扱い: 近いものがある
- 場所: `AGENTS.md`「シェルの書き方」の「外部プロセスを動かすツールを書く前に、本番と同じ呼び出しで小さく試す」
- 照合した範囲: `AGENTS.md`・`docs/agent-workflow.md` を「使い捨て」「js-yaml」で検索した。使うライブラリの選び方を扱う規約は無い

## 食い違い

- 相手: なし
- 判断: なし

## 提案

使い捨てのスクリプトで構造化したファイル（YAML・JSON）を読むときは、先にリポジトリの既存のコードを grep し、共有モジュール（YAML なら `scripts/lib/text/yaml-as.ts`）を import するか、同じライブラリを同じ import の形で使う。

- 影響は 2 回の失敗と再実行だけなので、今は規約を足さない
- 同じ失敗が繰り返したら、`AGENTS.md`「シェルの書き方」への追記を検討する
