# 週次の処理

GitHub Actions の `schedule` と Dependabot で毎週動く処理の、曜日・時刻・処理どうしの依存と、ワークフローが使う資格情報と止め方を一覧にする。
各ワークフローの cron の横のコメントは、この文書を参照する。
`kaizen-schedule.yml` だけは、配布するテンプレートと同じ内容に保つので、この文書を参照しない（「時刻を決めるときの決まり」）。

## 一覧

| 曜日 | JST（UTC） | 系統 | 処理 |
| --- | --- | --- | --- |
| 月 | 09:30（00:30） | 依存 | Dependabot（npm・github-actions）・`outdated.yml`・`ignored-advisories.yml`・`mise-audit.yml` |
| 月 | 10:30（01:30） | 振り返り | `kaizen-schedule.yml` |
| 火 | 09:30（00:30） | セキュリティ・全件の測定 | `codeql.yml`・`mutation-proof.yml`・`prose-lint.yml` |
| 火 | 09:30（00:30） | 点検 | `check-cost-metrics.yml` |
| 火 | 10:30（01:30） | 点検 | `self-review.yml` |
| 火 | 11:30（02:30） | セキュリティ | `security-audit.yml` |
| 水 | 09:30（00:30） | 点検 | `self-review-fix.yml` |

月に 1 回の処理は、曜日ではなく日で決める。

| 日 | JST（UTC） | 系統 | 処理 |
| --- | --- | --- | --- |
| 毎月 1 日 | 09:30（00:30） | 点検 | `check-pricing-drift.yml`（[`pricing-drift.md`](pricing-drift.md)） |

毎日の処理は、時刻だけで決める。

| 頻度 | JST（UTC） | 系統 | 処理 |
| --- | --- | --- | --- |
| 毎日 | 09:30（00:30） | CI のキャッシュ | `mise-cache.yml`（PR の CI が読む mise のキャッシュを main に作る） |

月曜には、人の対応が要る依存の処理を集める。
`mutation-proof.yml` の全件の実行は、依存のバージョンを上げて検査が変わった宣言を確かめるためのものなので、月曜に依存の PR をマージした後の火曜に置く。
`prose-lint.yml` は、PR で変えたファイルだけを見る文章のチェックを全件に当てる。全件の測定の系統なので、`mutation-proof.yml` と同じ時刻に置く。
`security-audit.yml` は、`self-review.yml` と同じ Claude のプランの使用量で、エージェントを数十分動かす。2 つのエージェントが同時に動きにくいよう、`self-review.yml` の 1 時間後に置く。同じ時間帯の利用上限を分け合うため、前の処理や手元の作業と使用量が重なると、上限に達して失敗することがある。

## 処理どうしの依存

`self-review.yml` は、`check-cost-metrics.yml` が書いた追跡 Issue（`Check cost metrics to review`）の本文を入力に使う。
そのため、`check-cost-metrics.yml` の 1 時間後に置く。終わるのを待つ仕組み（`workflow_run`）は使わず、時刻で順序を決める。
`check-cost-metrics.yml` は 2〜3 分で終わり、最も遅い場合も、起動の遅れ（:00 の起動で実測した最大 28 分）と timeout（30 分）の合計で 1 時間以内に終わる。
それでも遅れたときや失敗したときに前の週の本文を読まないよう、`self-review.yml` は追跡 Issue のタイトルの日付が今日（UTC）のときだけ本文を使い、そうでなければ入力なしで点検する。

`self-review-fix.yml` は、`self-review.yml` の結果（artifact）を読んで、指摘を直す PR を作る。
`self-review.yml` は、起動の遅れと timeout（60 分）を合わせると、火曜の JST の午前中に終わらないことがある。そのため、翌日の水曜に置く。
前の日（UTC）の点検の run が成功していなければ、`self-review-fix.yml` は前の週の指摘を読まずに失敗する。

ほかの処理は、結果をやり取りしない。

## 資格情報と一時停止

どのワークフローも、`gh workflow disable <ファイル名>` で止め、`gh workflow enable <ファイル名>` で再開できる。
エージェントを動かすワークフローは、ほかに、commit を伴わずに止めるリポジトリ変数を持つ。
次の表に挙げていないワークフローは、デフォルトの `GITHUB_TOKEN` だけを使い、止めるリポジトリ変数を持たない。

| ワークフロー | 資格情報 | 止めるリポジトリ変数 | 詳細 |
| --- | --- | --- | --- |
| `kaizen-schedule.yml` | 設定で選んだエージェントの secret。claude は `ANTHROPIC_API_KEY` か `CLAUDE_CODE_OAUTH_TOKEN`、codex は `schedule_codex_auth` で選んだもの（`OPENAI_API_KEY`・`CODEX_ACCESS_TOKEN`・`AWS_BEARER_TOKEN_BEDROCK`）、copilot は `COPILOT_GITHUB_TOKEN` | `KAIZEN_SCHEDULE_SKIP` | `kaizen` スキルの [`references/setup.md`](../skills/kaizen/references/setup.md)「エージェントの選択」「止め方（凍結したプロジェクト・レートリミットに近いとき）」 |
| `self-review.yml` | `CLAUDE_CODE_OAUTH_TOKEN` | `SELF_REVIEW_SKIP` | [`self-review.md`](self-review.md)「資格情報」「一時停止」 |
| `security-audit.yml` | `CLAUDE_CODE_OAUTH_TOKEN`・`SECURITY_AUDIT_STATE_KEY` | `SECURITY_AUDIT_SKIP` | [`security-scanning.md`](security-scanning.md)「資格情報と設定」 |
| `self-review-fix.yml` | `CLAUDE_CODE_OAUTH_TOKEN`・GitHub App（Client ID をリポジトリ変数 `AUTOFIX_APP_CLIENT_ID` に、秘密鍵を secret `AUTOFIX_APP_PRIVATE_KEY` に置く） | `SELF_REVIEW_FIX_SKIP`（定期実行は `SELF_REVIEW_SKIP` でも止まる） | [`self-review.md`](self-review.md)「ジョブと資格情報」 |

## 時刻を決めるときの決まり

週次と月次の処理を足すときや時刻を変えるときは、次に従い、上の一覧も同じ変更で直す。

- JST の 09:00〜11:59（UTC の 00:00〜02:59）に置く。この時間帯なら UTC と JST で曜日が変わらないので、一覧と各ファイルのコメントを曜日 1 つで書ける。
  追跡 Issue を書くワークフローは、タイトルの日付を UTC で採り（`date -u +%F`）、JST でも同じ日付になることを前提にしている。
  当たるのは、`outdated.yml`・`kaizen-schedule.yml`・`ignored-advisories.yml`・`mise-audit.yml`・`check-cost-metrics.yml` である。
  `check-pricing-drift.yml`・`self-review.yml`・`security-audit.yml` も当たる。
  `self-review-fix.yml` も、点検の run の日付を UTC で採り、前の日の日付と比べる
- 分は :00 を避けて :30 にする。GitHub の[ドキュメント](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule)は、`schedule` が毎時 0 分に混みあって遅れると書いている。
  このリポジトリでも、:00 の起動は 6〜28 分遅れた
- 同じ系統の処理は、同じ時刻か続けた時刻に置く。ほかの処理の結果を読む処理は、読む先が終わる時間を見込んで後ろに置き、上の「処理どうしの依存」に書く
- `kaizen-schedule.yml` は、配布するテンプレート `skills/kaizen/assets/kaizen-schedule.yml` とバイト単位で同じ内容に保つ。時刻を変えるときは、テンプレートも同じ時刻に変える（配布先の起動の時刻も変わる）
- Dependabot は、`.github/dependabot.yml` の `schedule` に `day`・`time`・`timezone` を書く。書かないと、`time` を Dependabot が決めるので、PR が作られる時刻が決まらない
