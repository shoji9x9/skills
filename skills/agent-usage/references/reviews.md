# PR のレビューの回数と費用

collect は、更新された PR のレビューを、レビューの作者からツールを判定して記録する。費用の取り方は、レビューが実行される場所で決まる。

| レビュー | 実行される場所 | 費用 |
| --- | --- | --- |
| Claude Code の Action（`anthropics/claude-code-action`） | 自分のリポジトリの GitHub Actions | 実行結果を artifact に残せば、モデル別の費用を記録する |
| Codex の Action（`openai/codex-action`） | 自分のリポジトリの GitHub Actions | ログを artifact に残せば、トークン数 × 単価表で記録する |
| `@codex review` | OpenAI のクラウド | 取得できない。回数を記録し、設定の `reviewPricing` があれば推定額を付ける |
| GitHub Copilot のレビュー | GitHub のクラウド | 取得できない。回数 × 1 回あたりの推定額（同梱の $0.52）。課金 API の実額は任意 |

## 1 回あたりの推定額

推定額は、リポジトリの設定の `reviewPricing`、同梱の `assets/pricing.json` の `reviews` の順に探す。どちらにも無いツールは、費用を空欄にして回数だけを記録する。
後から推定額を足せば、report が記録済みのレビューにも当てて推定し直す。

- Copilot: 1 回のレビューで premium request を 13 消費し、追加の premium request は 1 件 $0.04 なので、$0.52 を同梱する（[About premium requests](https://docs.github.com/en/copilot/concepts/billing/copilot-requests)）。
  プランの枠の中のレビューは追加の請求にならないので、上限の推定である
- `@codex review`: ChatGPT のプランの中で動き、1 回あたりの単価が公開されていないので、同梱しない

## レビューツールの判定

PR に付いたレビューの作者（GitHub の login）から決める。対応は同梱の `assets/review-tools.json` にあり、リポジトリの設定の `reviewTools` で足せる。

- 自分の Actions で実行するレビューは、workflow が使うトークンの持ち主（`github-actions[bot]` や、使っている GitHub App の bot）が作者になる。その login を `reviewTools` に足す
- 1 回のレビュー（PR に付いたレビュー 1 件）を 1 回として数える。人のレビューは数えない（自分のレビューは、人の活動として記録する）

## 自分の Actions で実行するレビューの費用を残す

レビューする job の最後に、同梱の [`assets/review-usage-steps.yml`](../assets/review-usage-steps.yml) の手順を足す。
手順は、使用量のファイルと `meta.json`（ツールの名前と PR の番号）を、ツールごとの名前（`agent-usage-review-claude`・`agent-usage-review-codex`）の artifact にする。
1 回の workflow の実行で両方を使っても、名前が重ならない。collect はこの 2 つの名前の artifact を取得する。

公開リポジトリの artifact は、GitHub にログインした誰でも取得できる。
実行記録の全文にはエージェントのメッセージやツールの結果が含まれるので、雛形は全文を上げず、使用量の集計に要る項目だけを取り出して残す。

- Claude Code の Action: Action の出力 `execution_file` から、最後の `result` の使用量とモデルの項目（`total_cost_usd`・`usage`・`modelUsage`・所要時間・往復回数など）だけを取り出して残す
- Codex の Action: Action の入力 `codex-home` の下の `sessions/` にある各 `.jsonl` から、使用量の集計に要る行だけを取り出して残す。残すのは、モデルの切り替え（`turn_context` の `turn_id` と `model`）と使用量（`token_usage_record` と `token_count` のトークン数）である
- collect は、この使用量だけを取り出した形と、以前の手順で上げた全文の形の両方を読める
- artifact の保存期間（GitHub のデフォルトは 90 日）を過ぎる前に collect する。過ぎた artifact は取得できない

雛形は、Action の入力・出力の名前を公式の定義（`action.yml`）で確かめて書いたものである。実際の workflow で 1 回実行し、collect がその artifact を記録することを確かめてから使う。

## 課金 API の実額（任意）

`setup --billing user` を付けた人は、collect が GitHub の個人のプランの premium request の日別の実額（`/users/<login>/settings/billing/premium_request/usage`）を記録する。

- 内訳は日・モデル・製品の単位で、リポジトリや PR の単位ではない。レビュー以外の利用も含む
- 組織のプランの実額は、組織の管理者の権限が要るので取得しない
- 取得に失敗した日は、collect の出力にステップの名前が出る（他のステップは続ける）

参考: [REST API endpoints for billing usage](https://docs.github.com/en/rest/billing/usage)
