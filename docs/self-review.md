# 週次のセルフ点検

決定論的なチェック（textlint・`check-doc-refs.ts`・`check-time-sensitive-prose.ts`・fallow・jscpd）では判定できないものを、LLM で毎週点検する。
対象は、不要物・文書の間の食い違いと重複・やりすぎな記述とチェック・回帰 eval の妥当性・効果の無い GitHub Actions・分かりにくい語と旧称・機械的に判定できるのにチェックの無い規約・守るもののないテストと重複したテストである。
指摘は追跡 Issue（`Self review findings`）に載せる。直すか、決定論的なチェックに移すかは人が決める。

点検の項目と、エージェントが書く結果の形は [`self-review-procedure.md`](self-review-procedure.md) にある。

## 構成

ワークフロー `.github/workflows/self-review.yml` が、毎週火曜に実行する。手動では `workflow_dispatch` で実行できる。
費用の指標の追跡 Issue（`check-cost-metrics.yml` が同じ日に書く）を入力に使うので、その 1 時間後に置いている。時刻は [`weekly-schedule.md`](weekly-schedule.md) にある。
追跡 Issue のタイトルの日付が今日（UTC）でなければ、前の週の本文とみなして使わず、入力なしで点検する。手動で実行するときに費用の指標を入力に使うなら、同じ日に `check-cost-metrics.yml` を先に実行する。
同じタイトルの Issue は誰でも開けるので、`github-actions[bot]` が作った Issue のときだけ入力に使う。本文に仕込まれた指示に、エージェントが従うのを防ぐためである。

ジョブは 2 つに分ける。

- `review`: Claude Code（`anthropics/claude-code-action`）が手順を読み、結果を JSON に書く。
  エージェントに許すのは、リポジトリの中を読むこと（`Read`・`Grep`・`Glob`）と、結果のファイルを書くこと（`Edit`・`Write`。書き先は結果のファイルだけに限る）である。
  使えるツールそのものを `--tools` でこの 5 つに限り、サブエージェント（`Agent`）なども使えなくする。
  サブエージェントをバックグラウンドで起動したまま、エージェントが結果を待たずに終わることがあるためである。
  リポジトリの外（資格情報のある場所）は読めず、結果のファイルのほかは書けない。git も許さないので、履歴の件名とファイルの一覧は点検の前のステップが入力に書き出す。
  テストの項目が点検する、行数の増えたテストのファイルの表も、点検の前のステップが `scripts/weekly/cost-metrics/test-lines.ts` で書く。費用の指標の追跡 Issue は候補が 0 件の週に閉じるので、その本文には頼らない。
  リポジトリの `.claude/settings.json` の Hook と `.mcp.json` の MCP サーバーは `--tools` の制限の外で動くので、`--setting-sources user` と `--strict-mcp-config` で読まない。
  そのため `CLAUDE.md` も読み込まれないことがあり、点検の手順が規約の文書を最初に読ませる。
  ジョブの権限は `contents: read` と `issues: read` である
- `tracking-issue`: `review` の結果を artifact で受け取り、`scripts/weekly/self-review-issue.ts` で本文を作って、追跡 Issue を作成・更新・クローズする。
  エージェントが書き換えた作業ツリーを使わないよう、checkout し直したスクリプトだけを実行する

## 資格情報

secret `CLAUDE_CODE_OAUTH_TOKEN` に、Claude のサブスクリプションの OAuth トークンを登録する。点検にかかる使用量は、サブスクリプションの枠に数えられる。
トークンは手元の端末で `claude setup-token` を実行して作り、`gh secret set CLAUDE_CODE_OAUTH_TOKEN` で登録する。
トークンが画面に表示されるので、エージェントとの会話の中では実行しない。

## モデル

リポジトリ変数 `SELF_REVIEW_MODEL` に、エージェントのモデルの名前（`opus` などの別名か、モデルの ID。Claude Code の `--model` に渡す値）を入れる。
変数が無ければ Opus 5.6（`claude-opus-5-6`）を使う。
値は Claude Code の引数に入るので、英数字と `.`・`_`・`:`・`-` だけを受け付け、先頭は英数字に限る。ほかの文字があれば、点検せずに理由を追跡 Issue に書いて失敗させる。

```bash
gh variable set SELF_REVIEW_MODEL --body opus
gh variable delete SELF_REVIEW_MODEL
```

軽いモデルは、入力のファイルを途中までしか読まずに結果を書くことがある。
既知の食い違いを持つ文書まで読まなかった週は、その文書への指摘が無いとして失敗する（「点検できなかったときの扱い」）。
その文書より後を読み残した週は、ワークフローは失敗しないので、結果の `notes` に「点検していない」項目やファイルが無いかを人が確かめる。
読み残しが続いたら、変数でより大きいモデルを選ぶ。

## 一時停止

リポジトリ変数 `SELF_REVIEW_SKIP` を `true` にすると、点検も追跡 Issue の更新もしない。再開するときは変数を消すか `false` にする。

```bash
gh variable set SELF_REVIEW_SKIP --body true
gh variable delete SELF_REVIEW_SKIP
```

## 点検できなかったときの扱い

指摘が 0 件の週と、点検が動いていない週を区別する。

- `review` は、エージェントを動かす前に、既知の食い違いを持つ文書（どこからも参照されず、存在しないスクリプトを起動するよう書いたファイル）を作業ツリーに置く。
  名前は実行ごとに変える。結果にこの文書への指摘が無ければ、点検が機能していないものとして扱う。この文書への指摘は追跡 Issue に載せない。
  この文書で捕まえるのは、起動に失敗した実行や、何も読まずに空の結果を書いた実行である。意図して手を抜くエージェントは想定しないので、エージェントからは隠さない
- 次のときは、追跡 Issue を閉じずに、理由をコメントしてからジョブを失敗させる。追跡 Issue が無ければ、理由を本文にして作る
  - secret が未設定
  - `SELF_REVIEW_MODEL` に、モデルの名前に使わない文字がある
  - エージェントの実行が失敗した（Claude のプランの利用上限や HTTP 429 に達したときは、その理由を追跡 Issue に残す）
  - 結果を受け取れない、結果の JSON の形が違う、または本文が GitHub の上限に近い（60,000 字を超える）
  - 結果に資格情報（secret の値か、`sk-ant-` で始まる文字列）がある。この週の結果は Issue に載せない
  - 既知の食い違いへの指摘が無い

点検できなかった原因は、エージェントの実行記録（全メッセージとツールの結果）で確かめる。
エージェントが動いて終わった実行では、`review` が実行記録を artifact `self-review-execution-<試行の番号>` に 14 日間残す。
時間切れで止めた実行には、実行記録が無い。claude-code-action は実行の終わりに実行記録を書くので、途中で止めると書かれない。
公開リポジトリの artifact はログインした人が読めるので、資格情報を `[REDACTED]` に伏せてから残す。
伏せるのは、Claude の OAuth token と GitHub の token の値と、資格情報の形の文字列（`sk-ant-`・`ghp_` などの GitHub の token・`github_pat_` で始まるもの）である。
伏せた後にも残っていれば、実行記録は残さず、run に警告の注釈を出す。

```bash
gh run download <run の ID> --name self-review-execution-<試行の番号> --dir <保存先>
```

## 追跡 Issue の読み方

本文の表は、項目・対象のファイル・内容・根拠・直し方の案・前回からの状態（新規・継続）を並べる。
表の前の「項目ごとの件数」の行は、指摘の無い項目も 0 件と書く。表に出ない項目の件数を、この行で読む。
件数は指摘から数えるので、0 件の項目を点検したかは、この行では分からない。点検していない項目は、「点検のメモ」に書かれる。
前回との差分は、項目と対象のファイルの組で数える。同じファイルへの同じ項目の指摘は、内容が変わっても「継続」になる。
指摘にしなかったものは「点検のメモ」に畳んで載せる。

繰り返し出る指摘のうち機械的に判定できるものは、決定論的なチェック（`scripts/gates/<分類>/`）に移し、手順の項目から外す。
チェックを作る前に、`.agents/rules/check-cost-benefit.md` の基準で効果と費用を書く。

## 点検が確かめないもの

点検は、[`self-review-procedure.md`](self-review-procedure.md)「点検の項目」に挙げたものだけを確かめる。
指摘が 0 件の週は、項目の範囲で指摘が見つからなかったことを示す。項目に無いものに問題が無いことは示さない。
追跡 Issue の本文と、指摘が 0 件の週に Issue を閉じるときのコメントは、この節へのリンクを載せる。

| 確かめないもの | 扱う別の仕組み |
| --- | --- |
| 文書に書いた内容が事実として正しいか（外部のツールの挙動・API の形など）。点検は文書の間の食い違いを見るだけで、外部の事実とは比べない | 無い。外部ツールの形は、書く人が公式のドキュメントで確かめる（`.agents/rules/external-tool-format-verification.md`） |
| コードの誤り（バグ） | ユニットテストとミューテーションテスト（[`testing.md`](testing.md)）、`oxlint`・`tsc`、push の前のレビュー |
| セキュリティ（リポジトリのコード・ワークフロー） | `security-audit.yml`・CodeQL・zizmor・`/security-review`（[`security-scanning.md`](security-scanning.md)） |
| 依存の脆弱性 | Dependabot alerts（[`vulnerability-handling.md`](vulnerability-handling.md)） |
| 文章の表現（使わない語・時期に依る記述） | textlint（`scripts/gates/prose/lint-prose.ts`）と `check-time-sensitive-prose.ts` |
| 文書の参照・節名の実在と、参照の向き | `check-doc-refs.ts` |
| JavaScript・TypeScript の使われていないコードと、重複したコード | fallow と jscpd |
| インストール済みのスキルのコピーと `skills/` の一致 | `check-skills-sync.ts`。点検はコピーを対象にしない |
| スキルが eval で期待どおりに振る舞うか | 回帰 eval の実行（[`skill-development.md`](skill-development.md)）。点検は eval の定義だけを読む |
| Issue と PR の状態に依る記述（「Issue #N が閉じている」など） | 無い。エージェントは Issue と PR を読めないので、気づいたものは「点検のメモ」に書く |
| 過去の記録（`.kaizen/archive/`・`tests/`） | 無い。書き換えない記録なので、点検の対象から外している |

## 指摘を直す PR

ワークフロー `.github/workflows/self-review-fix.yml` が、点検の指摘のうち文の書き換えで直せるものを、エージェントに直させて PR にする。
点検の翌日の水曜に実行する。時刻は [`weekly-schedule.md`](weekly-schedule.md) にある。
定期実行では、前の日（UTC）に作られ、`main` で成功した点検の run の指摘を読む。前の日の点検が成功していなければ、前の週の指摘を直し直さないよう、PR を作らずに失敗させる。
手動では `workflow_dispatch` で実行し、入力の `run_id` に指摘を読む点検の run を渡す。空なら、`main` で最後に成功した点検の run を読む。
読む run は、このリポジトリの `main` で、定期実行か手動で実行して成功した `self-review.yml` の run に限る。
run の `head_branch` は PR の head の branch 名で、fork の PR でも `main` にできるので、イベントの種類と head のリポジトリも確かめる。
渡した run がこの条件に当たらなければ、PR の run が作った artifact を読まないよう、失敗させる。
エージェントの手順は [`self-review-fix-procedure.md`](self-review-fix-procedure.md) にある。

### 直す範囲

直す候補は、`scripts/weekly/self-review-fix.ts` がエージェントの前に選ぶ。
候補にするのは、項目が不要物・文書の食い違いと重複・やりすぎな記述・分かりにくい語と旧称で、対象が `docs/` の Markdown・`README.md`・`evals/<name>/README.md` の指摘である。
やりすぎなチェック・回帰 eval・GitHub Actions・チェックの無い規約・テストの指摘と、`AGENTS.md`・`.agents/rules/`・`skills/` の指摘は、エージェントやチェックの振る舞いを変えるので、人が直す。
1 回の PR に入れる候補は 10 件までにする。

エージェントの後で、同じスクリプトが、変わったファイルとエージェントが「直した」と書いた指摘のファイルを突き合わせる。
食い違うとき（ほかのファイルの変更、ファイルの追加・削除・名前の変更、直したと書いたのに変わっていないファイル）は、差分を捨ててジョブを失敗させる。
エージェントに書き込みを許すのも、ツールの規則で同じ範囲に限る。

### ジョブと資格情報

- `fix`: 点検の run の結果を artifact から読み、候補を選んでエージェントに直させる。ジョブの権限は `contents: read` と `actions: read` で、差分を artifact で渡す
- `publish`: checkout し直した作業ツリーに差分を当て、GitHub App のトークンで branch に push して PR を作るか更新する。
  デフォルトの `GITHUB_TOKEN` で push して作った PR では、PR のワークフローが起動せず、必須チェックが実行されないためである。
  App のトークンで作った PR では、必須チェックが起動する。ルールセットが承認を求めない間は、必須チェックが通れば人がマージできる。
  承認を求める設定（承認の数や、帰属の無い変更への追加の承認）を足したら、マージの前に人が PR を承認する

GitHub App は、このリポジトリだけにインストールし、Repository permissions の Contents と Pull requests に「Read and write」を与える。
ワークフローは、トークンを作るときに権限をこの 2 つに絞る。
App の Client ID をリポジトリ変数 `AUTOFIX_APP_CLIENT_ID` に、秘密鍵（App の設定の「Private keys」で作る `.pem`）を secret `AUTOFIX_APP_PRIVATE_KEY` に登録する。
秘密鍵は手元で作るので、エージェントとの会話の中では登録しない。

```bash
gh variable set AUTOFIX_APP_CLIENT_ID --body <Client ID>
gh secret set AUTOFIX_APP_PRIVATE_KEY <~/autofix-app.private-key.pem
```

エージェントのモデルは、点検と同じ `SELF_REVIEW_MODEL` を使う。リポジトリ変数 `SELF_REVIEW_FIX_SKIP` を `true` にすると、PR を作らずに止まる。
定期実行は、点検を止める `SELF_REVIEW_SKIP` が `true` のときも止まる。点検を止めている間の点検の run は、結果の artifact を残さずに成功するからである。

### PR の扱い

open の自動の PR は、常に 1 本にする。branch は `self-review/fixes-<点検の日付>-<run の ID>` で、Issue から作る branch ではないので、`feature/<番号>-...` の規約から外す。
PR を作るか、同じ PR に commit を足すかは、`scripts/weekly/self-review-fix.ts` が次の順で決める。

| PR の状態 | 扱い |
| --- | --- |
| open の自動の PR が無い | その週の日付の branch で PR を作る |
| `main` とコンフリクトしている | commit を足さない |
| 人がレビューかコメントをした | commit を足さない。人が扱っている PR に、エージェントの変更を重ねないためである |
| 3 週続けて処理されていない | commit を足さず、セルフ点検の追跡 Issue にコメントする |
| それ以外 | その週の修正を commit して、タイトルの日付を更新する。修正が branch の内容に当たらなければ、commit を足さない |

続けた週の数は、ワークフローが週ごとに PR に書くコメント（先頭に `<!-- self-review-fix:update <点検の日付> -->` の目印がある）で数える。
点検の日付が同じ週（月曜から日曜）のコメントは、手動で何度実行しても 1 週と数える。
force push と `--amend` は使わない。PR をマージするかは、人が決める。
リポジトリの設定でマージした branch を自動で消していなければ、マージした人が PR の画面で branch を消す。
ワークフローは PR の branch に `main` を取り込まない。取り込むと、その間に `main` に入った `.github/workflows/` の変更が merge commit に含まれ、workflows の権限を持たない App の push が拒否される。
ルールセットはマージの前に PR の branch が `main` の最新を含むことを求めるので、マージする人が PR の「Update branch」で `main` を取り込む。

## prompt-audit

`/doctor prompt-audit`（`CLAUDE.md`・skills・agents 向け）と `/claude-api prompt-audit`（プロンプト・ツールの説明向け）は、どちらも `claude -p` で非対話で実行できる。
週次の点検には入れない。指摘の多くが、週次の点検の「文書の間の食い違いと重複」と重なり、使用量だけが増えるためである。
モデルを替えたときや、`AGENTS.md` を大きく書き換えたときに、手で実行する。

`/claude-api harness-audit` は、古いモデル向けに書いたハーネスのコード（ループの上限・サブエージェント・注入するリマインダー・セッション開始時のコード）を探し、直し方を示す。
これも週次の点検には入れない。手順がシェル（`find`・`test -L`・`git blame`）を前提にするので、`Read`・`Grep`・`Glob` だけを使う週次の点検のエージェントでは、手順どおりに動かないためである。
このリポジトリには Claude API を呼ぶコードが無いので、指摘は上限の値（`claude-review.yml` の `DEFAULT_MAX_TURNS`・各ワークフローの `timeout-minutes`・`CLAUDE_REVIEW_EFFORT`）を測り直す案になる。
モデルを替えたときに、`prompt-audit` と一緒に手で実行する。
`/claude-api` のほかのサブコマンド（`migrate`・`cost-optimize` など）は、対象のコード（SDK・Messages API・Managed Agents）が無いので使わない。
