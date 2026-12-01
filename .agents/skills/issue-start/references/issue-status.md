# Issue の status を In progress にする

基本フローの step 7 の最後の項で、Issue の status を In progress にする手順と、結果の扱いを定義する。

GitHub は、PR を紐付けると Issue の status を変える（draft の PR なら In progress、open の PR なら In review）。
`gh issue develop` でブランチを紐付けても status は変わらないので、PR を作るまでの間、着手した Issue と着手していない Issue を一覧とボードで区別できない。
そのため、ブランチを用意した時点でこのスキルが In progress にする。In review への変更は GitHub に任せる。

`gh` には status を設定するコマンドが無いので、GraphQL の `setIssueStatus` を `gh api graphql` で呼ぶ。
status の ID はリポジトリごとに違うので、`repository.planningStatuses` から名前（`In progress`）で取得する。
分類（`category.key`）では In progress と In review がどちらも `started` になり区別できないので、名前で選ぶ。
API の形は、GitHub が公開する GraphQL のスキーマ（<https://docs.github.com/public/fpt/schema.docs.graphql> の `setIssueStatus` と `planningStatuses`）と、Issue の status を実際に設定した結果で確かめた。
`planningStatuses` は、status を使えないリポジトリと利用者には null を返す。
スキーマの説明に preview と書かれているので、API の形が変わることがある。

## 手順

同梱の `scripts/issue-status.sh` を実行する。スキルのディレクトリに置いたまま、`bash <絶対パス>` で起動する。
GitHub Enterprise Server では `--hostname <ホスト名>` を付ける。付けないと github.com に問い合わせるので、1 の取得が失敗する。

```bash
bash <このスキルのディレクトリ>/scripts/issue-status.sh '<owner>/<repo>' '<番号>'
```

スクリプトは次の 4 つを順に行う。

1. In progress の status の ID を、status の一覧（`planningStatuses`）を全ページ読んで名前で探す
2. Issue の ID・設定できるか（`viewerCanSetStatus`）・今の status を取得する
3. 今の status で分ける。In progress なら何もしない。空・Backlog・Todo だけを In progress にし、In review・Done などから戻さない
4. `setIssueStatus` で設定し、応答の status で確かめる

2 で今の status を読んでから 4 で設定するまでの間（API の呼び出し 1 回分）に、別の処理が status を In review や Done に進めると、4 がそれを In progress に戻す。
`setIssueStatus` には今の status を条件にして更新する引数が無いので、この間を手順で無くすことはできない。
この手順はブランチを用意した直後に実行し、同じ作業が PR を作るのはその後なので、この作業の PR の紐付けで GitHub が status を変えることは、この間には起きない。

| 終了コード | 観測 | 扱い |
| --- | --- | --- |
| 0 | In progress にした。または既に In progress だった | そのまま続ける |
| 1 | 設定しなかった（status を使えない・今の status が In review や Done など・API の呼び出しが失敗した）。理由は stderr の 1 行 | 設定せずに続け、設定しなかったことと stderr の理由を利用者に伝える |
| 2 | 引数の誤り | 引数を直して実行し直す |

- **0 と 1 のどちらでも、ブランチの作成と後の手順を止めない。** status は一覧とボードに着手を示す補助であり、作業の結果を左右しないからである。
- 1 のときは、設定しなかったことを `--branch-only` の報告や最終報告に書く。利用者に伝えられない呼び出し元（無人の実行）は、記録に残す。
