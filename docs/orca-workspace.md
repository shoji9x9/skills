# Orca でワークスペースを作って削除する

Orca の画面から、Issue に着手するワークスペースを作り、作業が終わったら削除する手順。
Orca が読む設定は、リポジトリの直下の `orca.yaml` と `.worktreeinclude` に置く。
Orca を使わないときの手順は、`issue-start` スキルと `git-worktree` スキルにある。

## 設定の中身

| ファイル | 設定 | 役割 |
| --- | --- | --- |
| `orca.yaml` | `scripts.setup` | ワークスペースを作った後に `scripts/orca/setup.sh` を実行する |
| `orca.yaml` | `scripts.archive` | ワークスペースを削除する前に、primary checkout の `scripts/orca/archive.sh` を実行する |
| `orca.yaml` | `setupAgentStartupPolicy` | `wait-for-setup` にして、作成画面で選んだエージェントに、セットアップが終わってから作業を始めさせる |
| `.worktreeinclude` | — | git が無視するファイルのうち、新しいワークスペースにコピーするもの（`git-worktree` の `carry_in` と同じ） |

`issueCommand`（Issue から作るときの最初の指示のテンプレート）は書かない。
作成画面で書いた指示を、Orca が Issue の URL を付けてエージェントに送るので、テンプレートは要らない（下の「作る」）。

設定の項目と書き方は、Orca のドキュメント（<https://orca.dev/docs/model/orca-yaml>）にある。

コマンドの出所（`orca.yaml` とローカルの設定のどちらのスクリプトを実行するか）は、`orca.yaml` には書けず、Orca の設定で決める。
設定の「Project Settings」でプロジェクト（`skills`）を開き、「Hooks & cleanup」の「詳細設定」の「コマンドソース」で「orca.yaml のみ」を選ぶ。
Orca のドキュメントは、この項目を Settings → Repository の「Command source & orca.yaml」、選択肢を「orca.yaml only」と書いている。
同じ画面の「セットアップが完了するまで待ってから Agent を開始してください」もオンにする。
`orca.yaml` の `setupAgentStartupPolicy` とこの画面のスイッチのどちらが優先されるかは Orca のドキュメントに書かれていないので、両方をそろえる。
選んでいなければ、Orca はローカルの設定の setup が空でないときにローカルのほうを実行し、`orca.yaml` の setup を実行しない。

`scripts/orca/setup.sh` と `scripts/orca/archive.sh` は、mise が入れない `jq` と、認証済みの `gh`（GitHub CLI）を使う。
`jq` が無ければ、どちらのスクリプトも何もせずに失敗する。セットアップは失敗と表示され、削除は止まる。

`scripts/orca/setup.sh` は、次の 3 つを行う。

1. `jq` があることを確かめ、`mise trust`・`mise install`・`pnpm install --frozen-lockfile` を実行する。
2. ワークスペースに GitHub の Issue が紐付いていれば（`orca reference list` で確かめる）、Orca が作ったブランチを消し、同じ commit の detached HEAD にする。
   upstream を持つブランチ、origin に同じ名前のブランチがあるブランチ、remote に無い commit を持つブランチは、既存のブランチで作業するので残す。
   ブランチの reflog が作った記録の 1 件だけでないとき、作った時刻がワークスペースを作った時刻の 5 分前より前のとき、ワークスペースを作った時刻を取得できないときも、既存のローカルのブランチとして残す。
3. 紐付いた Issue を、`orca tab create` で内蔵ブラウザのタブに開く。
   `orca reference list` が Issue の番号だけを返して URL を返さないときは、`gh issue view <番号>` で URL を取得する。

エージェントは起動しない。Orca が作成画面の指示を付けて起動するので、`setup.sh` も起動すると、同じ Issue で 2 つのエージェントが動く。

1 か 2 が失敗すると、セットアップは失敗する。そのときの対処は、下の「セットアップが失敗したとき」にある。
紐付きを取得できないときは、ブランチを残し、警告を出してセットアップを終える。
セットアップは失敗と表示されず、エージェントは `issue-start` を始めるので、残ったブランチ（`<利用者名>/<名前>`）は、`issue-start` が `feature/` のブランチに移った後に `git branch -d <ブランチ>` で消す。
3 は画面の補助なので、失敗しても（`gh` で URL を取得できないときを含む）警告を出してセットアップを終える。

## 作る

1. Orca の作成画面の入力欄で `#` を入力し、対象の Issue を選ぶ。
   Issue の URL は貼らない。URL を貼るだけでは Issue がワークスペースに紐付かず、タブが開かず、Orca が作ったブランチも残る。
2. エージェント（Claude Code・Codex・Antigravity のいずれか）を選ぶ。
3. 指示に、Claude Code と Antigravity なら `/issue-start`、Codex なら `$issue-start` を書く。追加の指示があれば、その後に続けて書く。
4. 送信する。

Orca は、指示の後に空行と Issue の URL を付けて、選んだエージェントに送る（Orca 1.4.326 で確かめた）。エージェントは、セットアップが終わってから `issue-start` を始める。
指示を書かずに Issue だけを選ぶと、Orca は URL をエージェントの入力欄に入れるだけで送らないので、作業は始まらない。
そのときは、入力欄の URL の前に `/issue-start`（Codex は `$issue-start`）と空白を書き足して送る。

Orca は、ワークスペースの名前から作ったブランチ（`<利用者名>/<名前>` の形）を checkout する。
画面から Issue に紐付けて作るときは、このブランチの名前を決められないので、`scripts/orca/setup.sh` が消す。
その後、`issue-start` が `gh issue develop` で `feature/<番号>-<説明>` のブランチを作り、checkout する。

### セットアップが失敗したとき

セットアップが失敗しても、Orca はエージェントに指示を送る（Orca 1.4.326 で確かめた）。
依存が入っていないまま、または Orca が作ったブランチが残ったまま `issue-start` が始まるので、セットアップのターミナルに失敗が出ていたら、次の順に対処する。

1. エージェントを止める。
2. 失敗の原因を直し、ワークスペースで `bash scripts/orca/setup.sh` を実行し直す。
3. エージェントに `/issue-start <Issue の URL>`（Codex は `$issue-start <Issue の URL>`）を送る。
   手で送るときは Orca が URL を付けないので、URL も書く。作成画面で追加の指示を書いていたら、URL の後に続けて一緒に送る。

止める前にエージェントが `feature/` のブランチに移っていたら、`setup.sh` は Orca が作ったブランチ（`<利用者名>/<名前>`）を消さない。`git branch -d <ブランチ>` で消す。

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
