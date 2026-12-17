# Orca でワークスペースを作って削除する

Orca の画面から、Issue に着手するワークスペースを作り、作業が終わったら削除する手順。
Orca が読む設定は、リポジトリの直下の `orca.yaml` と `.worktreeinclude` に置く。
Orca を使わないときの手順は、`issue-start` スキルと `git-worktree` スキルにある。

## 設定の中身

| ファイル | 設定 | 役割 |
| --- | --- | --- |
| `orca.yaml` | `scripts.setup` | ワークスペースを作った後に `scripts/orca/setup.sh` を実行する |
| `orca.yaml` | `scripts.archive` | ワークスペースを削除する前に、primary checkout の `scripts/orca/archive.sh` を実行する |
| `orca.yaml` | `setupAgentStartupPolicy` | `wait-for-setup` にして、作成の画面のエージェントをセットアップが終わってから起動する |
| `.worktreeinclude` | — | git が無視するファイルのうち、新しいワークスペースにコピーするもの（`git-worktree` の `carry_in` と同じ） |

`issueCommand`（Issue から作るときの最初の指示のテンプレート）は書かない。
Issue の一覧から作ると、Orca は `issueCommand` を使わず、エージェントのチャットの入力欄に Issue の URL を入れるだけで送らない（Orca 1.4.302 で確かめた。shoji9x9/quipcam#217）。
URL を入れたチャットは、最初のメッセージを送るまでエージェントのセッションにならないので、外から指示を送ることもできない。
そのため、`setup.sh` が同じエージェントを `issue-start` の指示付きで別に起動する（下の 4 つ目の処理）。

設定の項目と書き方は、Orca のドキュメント（<https://orca.dev/docs/model/orca-yaml>）にある。

コマンドの出所（`orca.yaml` とローカルの設定のどちらのスクリプトを実行するか）は、`orca.yaml` には書けず、Orca の設定で決める。
設定の「Project Settings」でプロジェクト（`skills`）を開き、「Hooks & cleanup」の「詳細設定」の「コマンドソース」で「orca.yaml のみ」を選ぶ。
Orca のドキュメントは、この項目を Settings → Repository の「Command source & orca.yaml」、選択肢を「orca.yaml only」と書いている。
同じ画面の「セットアップが完了するまで待ってから Agent を開始してください」もオンにする。
`orca.yaml` の `setupAgentStartupPolicy` とこの画面のスイッチのどちらが優先されるかは Orca のドキュメントに書かれていないので、両方をそろえる。
選んでいなければ、Orca はローカルの設定の setup が空でないときにローカルのほうを実行し、`orca.yaml` の setup を実行しない。

`scripts/orca/setup.sh` と `scripts/orca/archive.sh` は、mise が入れない `jq` と、認証済みの `gh`（GitHub CLI）を使う。
`jq` が無ければ、どちらのスクリプトも何もせずに失敗する。セットアップは失敗と表示され、削除は止まる。

`scripts/orca/setup.sh` は、次の 4 つを行う。

1. `jq` があることを確かめ、`mise trust`・`mise install`・`pnpm install --frozen-lockfile` を実行する。
2. ワークスペースに GitHub の Issue が紐付いていれば（`orca reference list` で確かめる）、Orca が作ったブランチを消し、同じ commit の detached HEAD にする。
   upstream を持つブランチ、origin に同じ名前のブランチがあるブランチ、remote に無い commit を持つブランチは、既存のブランチで作業するので残す。
   ブランチの reflog が作った記録の 1 件だけでないとき、作った時刻がワークスペースを作った時刻の 5 分前より前のとき、ワークスペースを作った時刻を取得できないときも、既存のローカルのブランチとして残す。
3. 紐付いた Issue を、`orca tab create` で内蔵ブラウザのタブに開く。
   `orca reference list` が Issue の番号だけを返して URL を返さないときは、`gh issue view <番号>` で URL を取得する。
4. 作成の画面で選んだエージェントを、`issue-start` を始める指示を付けて `orca agent launch` で起動する。
   選んだエージェントは、Orca がワークスペースに記録する `createdWithAgent`（2 と同じ `orca reference list` の出力で読む）で決める。
   指示は、Claude Code と Antigravity なら `/issue-start <Issue の URL>`、Codex なら `$issue-start <Issue の URL>` にする。
   作成の画面で注記を入力していれば、その後に、注記を利用者の追加の指示として扱うことを書いた文と、注記を元の文字のまま足す。
   注記は Orca がワークスペースに記録する `comment`（2 と同じ `orca reference list` の出力で読む）で決め、空白と改行だけの注記は入力しなかったとみなす。
   作成の画面が開いたチャットにも注記は入るが、そのチャットは送らずに閉じるので、作業するエージェントに注記を渡すのは、この指示だけである。
   Chat と CLI のどちらで起動するかは、Orca のエージェントの設定に従う。
   セットアップの中から呼んだ `orca agent launch` は、セットアップの終わりを待たずに終わる（Orca 1.4.302 で確かめた。shoji9x9/quipcam#217）。
   Orca が変わって launch がセットアップの終わりを待つようになると、セットアップが止まるので、起動を待つ時間に上限を置く。
   上限は環境変数 `ORCA_SETUP_LAUNCH_TIMEOUT`（秒。デフォルトは 60）で変えられ、`timeout`（GNU coreutils）で切る。
   `timeout` が無い環境（coreutils を入れていない macOS など）では、警告を出して上限なしで起動する。そのとき launch が終わらなければ、セットアップも終わらない。

1 か 2 が失敗すると、セットアップは失敗する。
紐付きを取得できないときは、ブランチを残し、警告を出してセットアップを終える。3 は画面の補助なので、失敗しても警告を出して 4 に進む。
4 は、次のときはエージェントを起動せずにセットアップを終える。警告を出すかは項目ごとに書く。

- Issue が紐付いていない（PR だけが紐付いているときを含む）。警告は出さない。
- 紐付きを取得できない。2 の前に警告を出して終わる。
- 紐付いた Issue の URL を決められない。3 で警告を出し、4 も行わない。
- エージェントを選ばずに作った（ブランクターミナルなど）。警告は出さない。
- Claude Code・Codex・Antigravity のほかのエージェントを選んだ。警告を出す。
- エージェントを起動できなかった。`orca agent launch` が上限（デフォルトは 60 秒）までに終わらないときも含む。警告を出す。

Issue が紐付いていて、Claude Code・Codex・Antigravity のいずれかを選んで作ったのに起動しなかったときは、エージェントが起動していないことを確かめてから、作成の画面が開いたチャットで送る。
URL の前に、Claude Code と Antigravity なら `/issue-start`、Codex なら `$issue-start` を付ける。
そのチャットには注記も入っているので、注記を消さずに送る。

## 作る

1. Orca の画面で、Issue からワークスペースを作る画面を開き、対象の Issue を選ぶ。
2. エージェント（Claude Code・Codex・Antigravity のいずれか）を選び、作成する。

セットアップの最後に、`setup.sh` が選んだエージェントをもう 1 つ起動し、そのエージェントが `issue-start` を始める。
作成の画面が開いた、入力欄に Issue の URL だけが入ったチャットは使わないので、送らずに閉じる。送ると、同じ Issue で 2 つのエージェントが動く。

Orca は、ワークスペースの名前から作ったブランチ（`<利用者名>/<名前>` の形）を checkout する。
画面から Issue に紐付けて作るときは、このブランチの名前を決められないので、`scripts/orca/setup.sh` が消す。
その後、`issue-start` が `gh issue develop` で `feature/<番号>-<説明>` のブランチを作り、checkout する。

## 削除する

Orca の画面で、ワークスペースの「ワークツリーを削除」を選ぶ。
Orca は、primary checkout の `orca.yaml` の archive を、ワークスペースを作業ディレクトリにして実行する。
`orca.yaml` は、ブランチで変えたスクリプトで削除を判定しないように、primary checkout の `scripts/orca/archive.sh` を指す。
primary checkout は Orca に登録したフォルダ（`ORCA_ROOT_PATH`）で、この変数が無ければ git の main worktree を使う。primary checkout にこのスクリプトが無ければ、archive が失敗し、Orca はワークスペースを削除しない。

primary checkout の `.worktreeinclude` に挙げたファイルがワークスペースで primary checkout のものと違うか、ワークスペースにだけあれば、archive.sh は失敗し、Orca はワークスペースを削除しない。archive.sh は、確かめた後に変えられたファイルも見つけるように、ブランチを消す直前か、ブランチを残して終わる直前に比べる。
これらのファイルは git が無視するので、git はワークスペースを消すときに変更を確かめないからである。
ワークスペースに無いファイルは、消しても何も失わないので、削除を止めない。
`.worktreeinclude` を CRLF で保存していても、行末の `\r` を取り除いてから比べる。
削除の前に `scripts/orca/archive.sh` が、`feature/` で始まる今のブランチを、次の 3 つをすべて満たすときに消す。

- このリポジトリの同じ名前のブランチの PR が merge 済みである。fork の PR は数えない。
- このリポジトリの同じ名前のブランチの open の PR が無い。
- ブランチの commit が、すべて PR のベースに取り込まれている。

満たさなければ、ブランチを残して 0 で終わる。
同じブランチを別の worktree も checkout しているとき（`git worktree add --force` など）も、その worktree が使っているので、local と remote のブランチを残して 0 で終わる。
PR を squash merge か rebase merge で取り込むと、ブランチの commit が PR のベースの祖先にならないので、ブランチを残す。このリポジトリの PR は merge commit で取り込む。
消すときは、remote を消してから local を消す。remote を消せなければ、local も残してスクリプトが失敗する。
確かめた後に local のブランチへ commit されていれば、local のブランチを消さずにスクリプトが失敗する。
remote のブランチが local と違う commit を指すときは、別の場所から push した commit が取り込まれたかを確かめていないので、remote のブランチを残す。
Orca のドキュメントには、画面から削除したときに local のブランチを消すかが書かれていないので、local もこのスクリプトが消す。PR の状態を確かめてから消すのは、`git-worktree` スキルの `references/cleanup.md` と同じ取り決めである。

次のときは、何も消さずにスクリプトが失敗し、Orca はワークスペースを削除しない。

- `jq` が無い。
- PR の一覧を `gh` で取得できないか、JSON の配列として読めない（空の出力を含む）。
- PR のベースを fetch できず、取り込まれたかを判定できない。
- worktree の一覧を取得できない。
- commit していない変更（untracked のファイルを含む）が残っている。ブランチを残すときも、Orca はワークスペースを削除して変更が失われるので止める。
- remote のブランチを消せない。

失敗の理由はスクリプトの出力にある。理由を取り除いてから、もう一度削除する。
merge していないワークスペースを削除するときは、スクリプトはブランチを残して 0 で終わり、Orca がワークスペースだけを削除する。
commit していない変更を捨ててよいなら、`git restore` や `git clean` で消してから削除する。
