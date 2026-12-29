# レビューツールの選択と再レビュー依頼

このスキルは、レビューに対応した後、AI レビュアーに再レビューを依頼する。
姉妹スキルの pr-review-handle と pr-finalize-loop は、同じ解決規則を使う。

## 設定の解決

次の優先順位で、最初に設定されている値を使う。
受け付ける値は `copilot`・`claude-code`・`claude-code-action`・`codex`・`local`・`none` の 6 つだけで、それ以外の値なら、警告なしにデフォルトの値を使うことはせず止まる。

1. pr-finalize-loop の `--review-tool <tool>`（その 1 回だけ変える）
2. `.config/skills/shoji9x9/common.local.jsonc` の `review_tool`（このリポジトリで、自分だけが使う値）
3. `${XDG_CONFIG_HOME:-~/.config}/skills/shoji9x9/common.jsonc` の `review_tool`（自分のすべてのリポジトリで使う値）
4. `.config/skills/shoji9x9/common.jsonc` の `review_tool`（リポジトリの全員が使う値）
5. デフォルトの `copilot`

層と置き場所の決まりは [`config-files.md`](config-files.md) にある。

| 値 | 意味 |
| --- | --- |
| `copilot`（デフォルト） | GitHub Copilot。`requested_reviewers` API に bot の login を渡して依頼する |
| `claude-code` | Claude Code。PR のトップレベルのコメントで mention して依頼する |
| `claude-code-action` | リポジトリに置いた GitHub Actions のワークフロー（`anthropics/claude-code-action` を使う同梱の雛形）。`workflow_dispatch` で依頼し、ワークフローが PR に書く目印のコメントで完了を判定する |
| `codex` | OpenAI Codex。PR のトップレベルのコメントで mention して依頼する |
| `local` | 今使っているエージェント自身が手元でレビューし、レビューした HEAD の SHA と指摘の件数を PR に記録する。PR に投稿する AI レビュアーを使わないリポジトリ向け |
| `none` | AI レビュアーに再レビューを依頼しない。人だけがレビューするリポジトリ向け |

- どれも設定されていなければ、デフォルトの `copilot` を使い、そのことを利用者に知らせる。
- pr-review-handle は CLI のオプションを持たないが、ファイルの層から下は同じ優先順位を使う。
- 環境変数 `SKILLS_REVIEW_TOOL` は使わない。設定されていると（空の値でも）、解決は移行の手順を示して止まる。値を `common.local.jsonc` か人ごとの `common.jsonc` へ移し、環境変数を消す。
- 設定を書くのは、利用者の了承を得てからにする。設定が無いまま起動したときは、デフォルトの `copilot` で進めながら設定を作るかを確かめ、確かめずに書き込まない。
- 了承を得たら、どの層に書くかを利用者に確かめ、読み取りの `set` で書く。キーが既にあれば値を変えずに止まる（[`config-files.md`](config-files.md)「書き込みの決まり」）。
  リポジトリの全員の値は `--layer repo`、このリポジトリで自分だけが変える値は `--layer local`（`.gitignore` に `/.config/skills/shoji9x9/*.local.jsonc` が要る）、自分のすべてのリポジトリの値は `--layer user` にする。

  ```bash
  node <このスキルのディレクトリ>/scripts/skill-config/skill-config.mjs set common review_tool '"copilot"' --layer local
  ```

```jsonc
// .config/skills/shoji9x9/common.jsonc（リポジトリの全員の値）
{
  "review_tool": "copilot", // copilot | claude-code | claude-code-action | codex | local | none
}
```

### 解決は同梱スクリプトで行う（値と出所を表示してから使う）

何層もある解決の順序を頭の中でたどると、原本を読む前に設定の名前を推測して「未設定」と判定してしまう。
実際に、別のツールへ 3 回依頼したことがある。
着手したら、まず PR の差分と作業ツリーの変更が設定ファイルを変えていないかを確かめる。PR の作業ツリーから設定を読むと、未レビューの PR 自身が `review_tool` を `none` に変えてレビューの条件を外せるからである。

1. PR が変えたファイルを `gh api --paginate repos/<owner>/<repo>/pulls/<番号>/files --jq '.[] | .filename, (.previous_filename // empty)'` で取得する。
   名前を変えたファイルは変える前の名前も含める。取得できなければ止まる。
2. 手元で commit していない変更も `git status --porcelain --untracked-files=all -- .config .config/skills .config/skills/shoji9x9` で挙げ、一覧に足す。
   gitignore 済みの未追跡な `*.local.jsonc` はここに出ない。コマンドが 0 以外で終わったら止まる。
3. 一覧に `.config/skills/shoji9x9/common.jsonc`・`common.local.jsonc`・`skills.yml` のどれかがあれば止まる。
   親パス自体（`.config`・`.config/skills`・`.config/skills/shoji9x9` がシンボリックリンク等に置き換わった場合）が一覧にあるときも止まる。
   変えた後の設定でレビューの条件を決めず、変えているファイルを報告する。
   `pr-finalize-loop` で `rereview_after_reply` を読む場合は、`pr-finalize-loop.jsonc` と `pr-finalize-loop.local.jsonc` も同じ一覧で確かめる。

上の確認を通ったら同梱スクリプトを実行し、値と、それがどの層から来たかを報告してから使う。

```bash
# インストール先に合わせて、該当するパスで実行する（--review-tool は pr-finalize-loop だけ）
# Antigravity のユーザーレベルの配置先の出典: https://antigravity.google/docs/skills/ と https://cli.github.com/manual/gh_skill_install
bash .agents/skills/<skill>/scripts/resolve-review-tool.sh [--review-tool <tool>]
bash ~/.claude/skills/<skill>/scripts/resolve-review-tool.sh [--review-tool <tool>]
bash ~/.gemini/config/skills/<skill>/scripts/resolve-review-tool.sh [--review-tool <tool>]          # Antigravity 共通
bash ~/.gemini/antigravity-cli/skills/<skill>/scripts/resolve-review-tool.sh [--review-tool <tool>] # Antigravity CLI
bash ~/.gemini/skills/<skill>/scripts/resolve-review-tool.sh [--review-tool <tool>]                 # Antigravity CLI
bash ~/.gemini/antigravity/skills/<skill>/scripts/resolve-review-tool.sh [--review-tool <tool>]     # gh skill install --agent antigravity --scope user
```

出力は `value=<tool>` と `source=<cli|local|user|repo|default>` の 2 行である。
受け付けない値、設定の誤り、旧い場所の設定（`skills.yml` や `SKILLS_REVIEW_TOOL`）が残っているときは、デフォルトの値を使わずに exit 2 で止まる。そのときは、エラーの内容を添えて報告する。
設定ファイルがあるのに Node.js が無いときも、exit 2 で止まる。設定ファイルが 1 つも無ければ、Node.js なしでデフォルトの `copilot` を返す。
`source=default` のときは、上に書いたとおり、デフォルトの値を使うことを利用者に知らせる。

## ツールごとの再レビュー依頼

依頼を出す条件とタイミング、依頼した後の待ち方（上限のあるポーリング）、進行中のレビューの扱いは、各スキルの `SKILL.md` の流れに従う。
ここでは、どう依頼し、依頼が成立したことをどう確かめるかだけを、ツールごとに定める。

`copilot` 以外の bot がレビューやコメントを投稿するときの login は、導入した GitHub App によって変わるので、決まった名前を前提にしない。
HEAD がレビュー済みかの判定と、レビューが進行中かの検出には、ツール固有の login に依存しない次の 3 つのシグナルを使う。
`claude-code-action` と `local` は、この 3 つのシグナルを使わず、それぞれの節の判定を使う。

- 現在の HEAD に、PR の作成者以外のレビューが届いた。レビュー済みの判定に数えるのは、bot か、リポジトリへの書き込み権限を持つ人のレビューである（`pr-finalize-loop` の `references/review-status.md`「HEAD のレビュー済み判定」）。
- レビューするエージェントの bot がコメントした。
- レビュー用の check-run がある。

`pr-finalize-loop` の `references/review-request.md`「レビュー進行中の検出」に、これを詳しく書いている。
pr-review-handle は専用の節を持たないので、これらのシグナル（直近の push より後に現れた、作成者以外のレビューと bot のコメント）を直接使う。

### copilot

`requested_reviewers` API に bot の login を渡して依頼する。すでに依頼中でも、同じ結果になる。

```bash
gh api --method POST \
  repos/<owner>/<repo>/pulls/<番号>/requested_reviewers \
  -f "reviewers[]=copilot-pull-request-reviewer[bot]"
```

- 依頼に使う login は `[bot]` の付いた `copilot-pull-request-reviewer[bot]` である。
  表示名の `Copilot` と、slug の `copilot-pull-request-reviewer` は渡さない。`Copilot` を渡すと 200 が返るのに警告なしに無視され、slug を渡すと 422 になる。
- 作成者の login は API によって書き方が違う。REST の中でも API ごとに違う（PR のレビューで実測）。
  レビュー（`pulls/<番号>/reviews` の `user.login`）は `copilot-pull-request-reviewer[bot]` である。
  行のコメント（`pulls/<番号>/comments`）とタイムラインは `Copilot`、GraphQL の `author.login` は `copilot-pull-request-reviewer` である。
  レビューの API の応答を `Copilot` で絞ると、届いたレビューを 0 件と数える。依頼に使うのは `copilot-pull-request-reviewer[bot]` である。
- `requested_reviewers` が空でも、依頼が成立しなかったとは判断しない。Copilot はレビューに着手するとすぐ依頼を消すので、正常なときも空になる（実測）。
  成立は、タイムラインにある Copilot 宛ての `review_requested` イベント（REST での表記は `Copilot`）で確かめる。

  ```bash
  gh api --paginate repos/<owner>/<repo>/issues/<番号>/timeline \
    --jq '.[] | select(.event=="review_requested" and .requested_reviewer.login=="Copilot") | {created_at, requested_reviewer: .requested_reviewer.login}'
  ```

- リポジトリの設定によっては、PR の作成時や push のときに、この依頼が自動で出る（実測）。
  基準の時刻より後に Copilot 宛ての `review_requested` があり、その HEAD に作成者以外のレビューがまだ無ければ、自動で依頼され進行中であるとみなし、重ねて依頼しない。
  最新のイベントの日時だけで判定せず、前の HEAD への依頼を根拠にしない。
- 出典は次の 2 つである。
  - `requested_reviewers` の REST API: <https://docs.github.com/en/rest/pulls/review-requests>
  - 成立の確認に使う issues の timeline API（`event` や `requested_reviewer.login` などの応答の形）: <https://docs.github.com/en/rest/issues/timeline>

### claude-code

PR のトップレベルのコメントに `@claude review` を投稿して依頼する。差分の行に付けるコメントではない。

```bash
gh api --method POST \
  repos/<owner>/<repo>/issues/<番号>/comments \
  -f body="@claude review"
```

- Claude Code の GitHub App か Action が `@claude review` を見つけて、レビューを投稿する。`requested_reviewers` は使わない。
- 本文は `-f`（raw-field）で渡す。`-F`（field）は先頭の `@` をファイルの参照として扱うので使わない。本文は決まった文字列である。
- レビューの結果がどこに置かれるかに注意する。
  このレビュアーは、総評と軽い指摘をトップレベルのコメント（`issues/<番号>/comments`）に置き、`reviews[].body` を空、`state` を `COMMENTED` にすることがある。
  行に付けたコメントが 0 件なら、`reviews[]` にレコードそのものを作らず、結果をトップレベルのコメントか check-run だけに載せることもある。
  レコードが無いことは実測で確かめた。公式のドキュメントも、指摘が 0 件なら check-run を更新し、確認のコメントを投稿する場合があると説明している。
  指摘は、[`review-threads.md`](review-threads.md)「スレッドの外の指摘の形と集める対象」に従って集め、トップレベルのコメントは切り詰めずに読む。
- 依頼の成立、進行中かどうか、レビューが届いたかは、各スキルが使う 3 つのシグナル（作成者以外のレビュー、bot のコメント、check-run）で判定する。
  bot の login（例: `claude[bot]`）は導入した App によって変わるので、決まった名前を前提にしない。
- 出典は次の 2 つである。
  - Claude Code Review: <https://code.claude.com/docs/en/code-review>。指摘が 0 件なら check-run を更新し、確認のコメントを投稿する場合がある。手動で起動するには、トップレベルのコメントに `@claude review` と書く。
  - GitHub Actions: <https://code.claude.com/docs/en/github-actions>

### claude-code-action

`claude-code` とは別の値である。`claude-code` は、Claude の GitHub App（マネージドの Code Review）に `@claude review` で依頼する。
`claude-code-action` は、リポジトリに置いた GitHub Actions のワークフロー `.github/workflows/claude-review.yml` が、`anthropics/claude-code-action` で PR をレビューする。`@claude review` は投稿しない。
ワークフローは、`pull_request`（opened・synchronize・ready_for_review・reopened）で自動にレビューし、`workflow_dispatch`（入力は `pr`・`sha`・`effort`・`dry_run`）で依頼を受ける。
`dry_run` は、プロンプトを変える前後で同じ commit の指摘を比べるための入力で、PR に何も書かずに結果を artifact `claude-review-result` に残す。目印を書かず、run-name の先頭も `Claude review (dry run)` になるので、`check` は数えない。レビューの依頼には使わない。
レビューの観点（文書と実装の食い違い・条件の抜け・記録の項目の抜け・テストが固定していない分岐など）と、差分の外を読む手順は、雛形の `prompt` にある。

#### 導入

ワークフローの雛形は、pr-finalize-loop に同梱した `assets/claude-review.yml` である。pr-review-handle は雛形を同梱しないので、pr-finalize-loop の雛形を使う。

1. リポジトリに `.github/workflows/claude-review.yml` が無いときだけ、利用者に確かめてから雛形をコピーする。既にあるファイルは上書きしない。中身が雛形と違うときは、差分を示して扱いを利用者に任せる。
   ファイル名は `claude-review.yml` から変えない。同梱のスクリプトは、この名前で run を探し、依頼する。
2. secret `CLAUDE_CODE_OAUTH_TOKEN` は、利用者が登録する。値は、利用者が手元で `claude setup-token` を実行して作る token である（[Claude Code GitHub Actions](https://code.claude.com/docs/en/github-actions)）。エージェントは token を作らず、登録もしない。
3. リポジトリ変数は任意で、無くても動く。設定も利用者が行う。
   変数は、`CLAUDE_REVIEW_SKIP`・`CLAUDE_REVIEW_AUTO`・`CLAUDE_REVIEW_EFFORT`・`CLAUDE_REVIEW_MODEL`・`CLAUDE_REVIEW_MAX_TURNS` である。
   `CLAUDE_REVIEW_SKIP` が `on`・`true`・`yes`・`1` なら一時停止する。`CLAUDE_REVIEW_EFFORT` は `pull_request` のレビューの effort で、無ければ `high` である。
   `CLAUDE_REVIEW_AUTO` が `off`・`false`・`no`・`0` なら、`pull_request` の自動のレビューをせず、`request` の依頼でだけレビューする。
   `review_tool` が `claude-code-action` のときだけレビューを受けたいリポジトリで使う。切った回の run は `skipped` で終わり、`check` はそれを状態の判定に数えない（出力の `runs` には含む）。
4. `workflow_dispatch` は、ワークフローがデフォルトブランチに入るまで起動できない（GitHub の仕様）。雛形をコピーした PR が merge されるまでは、`pull_request` の自動のレビューだけが動く。`CLAUDE_REVIEW_AUTO` で自動のレビューを切っていれば、その間はレビューされない。

ワークフローが `GITHUB_TOKEN` で作った PR（依存を更新するワークフローの PR など）は、作成者も run の actor も `github-actions[bot]` になる。
GitHub は、この PR の `pull_request` の run を、書き込み権限を持つ人が PR の画面で承認するまで動かさない（GitHub の仕様）。
承認した run は、CI と同じようにレビューも動く。雛形は `claude-code-action` の `allowed_bots` に `github-actions[bot]` だけを指定しているからである。
承認しない run は、PR の画面に承認待ちとして残り、レビューされない。Dependabot の PR は、この bot の PR とは別に扱い、レビューの対象から除く（`dependabot[bot]` は `allowed_bots` に足さない）。

使用量は、secret の token の持ち主の Claude のプランの上限から使う。同じ token を使うほかのワークフローや手元のセッションと、同じ上限を共有する。
fork と Dependabot の PR を除く条件、エージェントに与えるツールの制限、資格情報を投稿しない検査などの危険と対策は、雛形の各ステップのコメントに書いてある。導入する前に利用者と読む。

#### 目印と判定

ワークフローは、レビューが成功した回だけ、総評のコメントの 1 行目に次の目印を書く。失敗・時間切れ・取り消し・一時停止の回は書かない。

```text
<!-- claude-review sha=<レビューした commit の完全な SHA> findings=<指摘の件数> open=<総評に書いた指摘の件数> effort=<effort> run=<run の ID> -->
```

総評とインラインコメントは、どちらも `github-actions[bot]` が投稿する。同じ login で投稿するほかのワークフローのコメントと取り違えないよう、HEAD がレビュー済みかは同梱のスクリプトの `check` で判定する。

```bash
bash <スキルのディレクトリ>/scripts/claude-review-action.sh check --pr <PR URL> [--effort <effort>] [--since <時刻>]
```

`check` は、目印の `run` を、ワークフロー `claude-review.yml` の run の一覧と突き合わせる。
数えるのは、run-name が `Claude review PR #<番号> <HEAD の SHA>` で、成功で終わった run の目印だけである。
人が同じ形を書いたコメント、別の SHA や別のワークフローの run を指す目印、失敗した run の目印は数えない。
`--effort` を渡すと、目印の `effort` がその値と一致するものだけを数える。`--since` を渡すと、その時刻より前に作られた run の目印を数えない。

| `status` | 意味 | 依頼 |
| --- | --- | --- |
| `reviewed`（exit 0） | HEAD をレビューし終えた。出力の `findings`・`open`・`effort`・`run` は、その目印の値である | しない |
| `in-progress` | HEAD を対象にした run が終わっていない | しない。終わるまで待つ |
| `paused` | HEAD を対象にした最後の run が成功したのに、目印が無い（一時停止の変数で止めた回） | しない。依頼しても同じになる |
| `failed` | HEAD を対象にした最後の run が、失敗した `workflow_dispatch` の run である | しない。同じ原因で止まりうる |
| `not-reviewed` | 上のどれでもない（run が無い、目印の effort が違う、`--since` より前の run しか無いなど） | してよい（`requestable=yes`） |

- exit 2 は判定できないことを表すので、レビュー済みとも未レビューとも扱わずに取得し直す。exit 3 は、ワークフローがリポジトリに無いことを表す（「導入」に戻る）。
- `findings` が 0 の回も、目印を書いた総評を投稿する。指摘が 0 件のときにレビューのレコードが無くても、目印で完了を判定できる。
- 総評に書いた指摘（`open` の件数）とインラインコメントは、ほかのツールの指摘と同じように集めて対応する（[`review-threads.md`](review-threads.md)「スレッドの外の指摘の形と集める対象」）。目印は、レビューし終えたかの判定だけに使う。
- `@claude review` のコメント・bot のコメントの本文・check-run は、判定に使わない。`workflow_dispatch` の run の check-run は、PR の HEAD ではなく起動した ref の commit に付くことがある。総評のコメントは、SHA を目印の行にしか書かない。
- `paused` と `failed` は、同じ HEAD のままでは変わらない。利用者が原因（一時停止の変数・run の失敗の原因）を取り除いた後は、`--since` にその後の時刻を渡すと、それより前の run を数えないので依頼できる。新しい commit を push しても依頼できる。

#### 依頼

依頼は `request` で行う。`request` は、`check` と同じ判定で `requestable=yes` のときだけ、`workflow_dispatch` を PR の head のブランチで起動し、起動した run の ID を出す。
同じ HEAD に run が進行中か済んでいれば依頼しないので、同じ HEAD のレビューを重ねて起動しない。

```bash
gh pr view <番号> --repo <owner>/<repo> --json headRefOid --jq .headRefOid > <SHA を保存するファイル>
bash <スキルのディレクトリ>/scripts/claude-review-action.sh request --pr <PR URL> --sha-file <SHA を保存したファイル> [--effort <effort>] [--since <時刻>]
```

- SHA は、表示から書き写さずにファイルで渡す。ファイルは作業ツリーの外（`mktemp` で作るファイルなど）に置く。
- exit 0 は依頼が成立した（出力の `run` が起動した run）。exit 4 は状態が依頼を許さない（出力の `status` を上の表で読む）。
  exit 1 は、渡した SHA が PR の今の HEAD と違う（取得し直してから依頼する）。exit 2 は取得か依頼に失敗した（間隔を空けて数回やり直す）。
  exit 3 は、ワークフローがリポジトリか PR の head のブランチに無い（ブランチのワークフローが `workflow_dispatch` を持たないときも含む。GitHub は 422 を返す）。ブランチに無いときは、デフォルトブランチを取り込むと依頼できる。
- exit 5 は、依頼は受け付けられたが、起動した run を一覧で確かめられなかったことを表す。依頼し直さずに、`check` で run が現れるのを待つ。依頼し直すと、レビューが重なる。
- push した直後は、`pull_request` の自動の run がまだ一覧に現れていないことがある。そのとき `check` は `not-reviewed`（`runs=0`）を返すので、push した後は、すぐに依頼せず、上限を決めて run が現れるのを待つ（各スキルの手順）。
- `gh workflow run claude-review.yml --ref <PR の head のブランチ> -f pr=<番号> -f sha=<SHA> -f effort=<effort>` でも同じ依頼ができる。`--ref` を省くと、デフォルトブランチのワークフローで起動する。ただし、重ねて依頼しないかの判定を含まないので、使う前に `check` を実行する。
- 出典は次の 2 つである。
  - workflow の run の一覧（`display_title`・`created` の条件）と `workflow_dispatch` の起動の REST API: <https://docs.github.com/en/rest/actions/workflow-runs>、<https://docs.github.com/en/rest/actions/workflows>
  - claude-code-action の入力と認証: <https://github.com/anthropics/claude-code-action/blob/main/docs/setup.md>

### codex

PR のトップレベルのコメントに `@codex review` を投稿して依頼する。

```bash
gh api --method POST \
  repos/<owner>/<repo>/issues/<番号>/comments \
  -f body="@codex review"
```

- Codex は `@codex review` を見つけると、👀 のリアクションを付けた後で正式なレビューを投稿する。
  mention は必ず `@codex review` にする。`review` 以外を付けた mention は、cloud chat の起動など別の動作になる。`requested_reviewers` は使わない。
- 指摘が無いときは、👀 のリアクションを外し、`Reviewed commit` の短縮 SHA と「指摘なし」を書いたトップレベルの bot のコメントだけを投稿して、`reviews[]` を作らないことがある（実測）。
  短縮 SHA は GitHub API で完全な SHA に解決してから、現在の HEAD と照合する。
- claude-code と同じく、本文は `-f` で渡す。依頼の成立、進行中かどうか、届いたかは、各スキルが使う 3 つのシグナルで判定する。
- 出典: Codex code review in GitHub <https://developers.openai.com/codex/integrations/github>

### mention で依頼する方法（claude-code と codex）は、繰り返すと結果が変わる

copilot の `requested_reviewers` と違い、mention のコメントは、同じ依頼を投稿し直すと新しいレビューがもう 1 つ起動し、余計なレビューとコメントが増える。
そのため、現在の HEAD を push した後に `@claude review` か `@codex review` のコメントがすでにあれば、投稿した人に関わらず、この HEAD には依頼済みでレビューが進行中であるとみなし、投稿し直さない。
これは、copilot のタイムラインの `review_requested` にあたる、この HEAD への依頼済みのシグナルである。人が手で mention した場合も依頼済みとして扱い、レビューを重ねて起動しない。

この依頼のコメントは bot ではなく通常のアカウントが投稿するので、bot のコメントによる進行中のシグナルには現れない。
依頼する前に issue のコメントを取得し、`@<tool> review` のコメントを、投稿した人に関わらず並べる。
並べた結果の `created_at` を push が終わった時刻と比べ、それより後のものだけを依頼済みとみなす。古い mention を依頼済みと誤って判定しないためである。
`gh api` の `--jq` は jq の `--arg` を受け取れないので、時刻は jq の中では比べず、並べた後でエージェントが比べる。copilot の `review_requested` を基準の時刻と比べるときと同じ扱いである。

```bash
gh api --paginate repos/<owner>/<repo>/issues/<番号>/comments \
  --jq '.[] | select(.body | test("^@(claude|codex) review")) | {login: .user.login, created_at, body: .body[:60]}'
```

### local

依頼の代わりに、今使っているエージェント自身が PR の HEAD をレビューし、その結果を PR に記録する。
手元のレビューは、指摘が 0 件だと PR に何も投稿しないことがある。記録が無いと、HEAD をレビューしたのかを GitHub の上で確かめられないので、件数に関わらず記録を残す。

1. レビューする HEAD の完全な SHA を、`gh pr view <番号> --repo <owner>/<repo> --json headRefOid --jq .headRefOid > <SHA を保存するファイル>` で取得してファイルに保存する。手元の HEAD がこれと一致することも確かめる。
   3 の記録には、このファイルを `--sha-file` で渡す。表示された短い SHA から組み立てた値や、指摘を直して push した後に取得し直した値を渡すと、レビューしていない HEAD を記録しうるからである。
   ファイルは作業ツリーの外（`mktemp` で作るファイルなど）に置く。作業ツリーに置くと、次の `git status --porcelain` が空にならず、レビューできない。
   作業ツリーに commit していない変更が無いこと（`git status --porcelain` が空）も確かめる。手元のレビューの機能は、commit していない変更もレビューの対象に入れることがあり、記録の SHA が表す内容とずれる。
   どちらかを満たさなければレビューしない。HEAD が一致しなければ、push が反映されるのを待って間隔を空けて取得し直す。
   commit していない変更があれば、先に commit と push を済ませる。commit と push をしてよいかは各スキルの取り決めに従う（pr-finalize-loop は手順 5 で行う。pr-review-handle は `--push` が無ければ利用者に確かめる）。
   それでも満たさなければ、記録せずに止まる（pr-finalize-loop では「行き詰まり」）。
2. エージェント自身の機能でレビューする。別のエージェントに自動で切り替えない。機能を使えなければ、レビューしたことにせず止まる。
   最初のレビューは、PR の変更全体を対象にする。2 回目からは、前の記録の SHA から今の HEAD までの差分（直した commit）だけを対象にし、前の回の指摘と対応（解決したスレッドと記録の本文）をレビューに渡す。
   前の記録の SHA は、`check` の出力の `previous` を使う。コメントを手で探さない。`check` が形と書き手を確かめた記録だけから取るためである。
   `previous` が無い、`previous` が HEAD の祖先でない（rebase した）、`previous` から HEAD までに merge commit がある（ベースブランチを取り込んだ）ときは、PR の変更全体をレビューする。
   差分にベースブランチの変更が入ると、PR に無い変更まで指摘の対象になる。祖先かは `git merge-base --is-ancestor <previous> HEAD`、merge commit の有無は `git rev-list --merges <previous>..HEAD` で確かめる。
   毎回 PR の全体をレビューし直すと、直すたびに前の回と別の指摘が出て、収束しないまま反復の上限に達しやすい。
   - Claude Code: 組み込みの `/code-review` に、対象の PR の番号と `--comment` を渡す（例: `/code-review high <PR の番号> --comment`）。指摘は PR の行に付いたコメントとして投稿される（[Claude Code commands](https://code.claude.com/docs/en/commands)）。
     PR の番号を渡さないと、upstream との差分をレビューする。push した後はこの差分が空になり、PR の変更をレビューしないまま指摘 0 件になる。
     2 回目からの差分の範囲は、引数の説明（前の記録の SHA から HEAD まで）として渡す。
   - Codex: `git fetch origin <PR のベースブランチ>` の後に、`codex review --base origin/<PR のベースブランチ>`。`--base` の意味は、ローカルの `codex review --help` でも確かめる（[OpenAI Developers](https://developers.openai.com/codex/cli/reference)）。
     手元のベースブランチは古いことがあり、そのまま渡すと PR に無い変更まで差分に入る。下の Copilot CLI の `<base>` にも、同じように fetch した `origin/<PR のベースブランチ>` を渡す。
     2 回目からは、`--base` に前の記録の SHA を渡す。
   - GitHub Copilot CLI: 次のコマンドを使う（[GitHub Docs](https://docs.github.com/en/copilot/how-tos/copilot-cli/automate-copilot-cli/run-cli-programmatically#code-review-a-branch)）。
     2 回目からは、`<base>` に前の記録の SHA を渡す。

     ```bash
     copilot -p '/review the changes on this branch compared to <base>. Focus on bugs and security issues.' -s --allow-tool='shell(git:*)'
     ```

   - Antigravity CLI: 組み込みのレビュー用コマンドを持たないので、実装した会話から切り離した新しい会話として `agy -p`（ヘッドレスモード）を実行する（[Headless mode](https://antigravity.google/docs/cli/headless)）。
     子の `agy -p` は、terminal sandbox の外で `git` 実行の許可がある環境から起動する（agy 1.5.27 のセッション内から `git diff` とファイル読み取りが動くことを実測した）。
     子の `agy -p` には `--dangerously-skip-permissions` を付けず、ファイル編集・`git commit`・`git push`・`gh` など読み取りと `git` の参照以外の許可を与えない。`--mode=plan` は `--disable-slash-commands` と併用すると無効になることを実測した。
     プロジェクトに Hook（kaizen の Stop Hook など）があると、レビュー用の会話でも Hook が動き、別の会話の記録（kaizen が `.kaizen/` の下に作る、抽出していない記録を表すファイル）を残すことがある。
     その後の commit がそのファイルで止まったときは、kaizen の手順に従い、レビュー用の会話の記録から抽出するか、抽出する学びが無いと確かめてファイルを消す。
     初回は `git fetch origin <PR のベースブランチ>` の後に下の 1 つ目のコマンドを使う。
     2 回目からは、`mktemp -d` で作業ツリーの外に専用の一時ディレクトリを作って前の回の指摘と対応を書き出し、`--add-dir <一時ディレクトリ>` を添えて下の 2 つ目のコマンドを使う（クォートや記号を含む指摘でシェルが失敗するのを防ぎ、作業ツリー外の読み取りの許可拒否を避ける）。
     `--effort=<effort>` は、pr-finalize-loop で段階の effort を渡すときだけ付ける（pr-review-handle では付けない。[Effort command](https://antigravity.google/docs/cli/commands/effort)）。
     `--effort` の値が未対応か、使用中のモデルが effort を調整できないときは、`agy` が終了コード 1 で終わり、stderr に `invalid model selection` や `has no "<effort>" effort` のようなメッセージを出す（agy 1.5.27 で実測）。
     このメッセージで終了コード 1 になったときだけ、エージェントはレビューの失敗として止まらず、pr-finalize-loop の手順に従う。最初の段階なら対応する段階に変えるか `--effort` を外して実行し直し、段階を下げるときに今の段階より下に対応している段階が無ければ「最大反復到達」で止まる。その他の終了コード 1（認証や通信の失敗など）はレビューの失敗として止まる。
     次の 4 つをすべて確かめ、1 つでも欠けていればレビューしたことにせず止まる。

     1. 終了コードが 0 である（時間切れを含む失敗は 0 以外で終わり、agy 1.5.27 では時間切れが 3）。
     2. 出力にレビューしたファイルの一覧と指摘の節があり、対象のファイルが一覧に入っている。
     3. stderr に `git` やファイル読み取りの許可拒否が無い（ヘッドレスモードでは拒否されても終了コード 0 で終わり stderr に通知が出る。[Headless mode](https://antigravity.google/docs/cli/headless)）。
     4. レビューの後も `git status --porcelain` が空（手順 1 で空であることを確かめている）で、HEAD の SHA が変わっていない。
        Hook が `.gitignore` に載っていない決まったパスのファイルを残したときは、Hook の設定（`.agents/hooks.json` など）に照らして Hook の出力だと確かめる。
        そのうえで、Hook が定める手順（kaizen なら上の段落の手順）で解消し、それ以外の変化が無いことを確かめる。
        なお、この確認は作業ツリーと HEAD の変化だけを確かめるので、外部への送信や作業ツリー外への書き込みは上の権限の制限で防ぐ。

     ```bash
     # 初回（PR 全体の差分）
     agy --print-timeout=15m --disable-slash-commands [--effort=<effort>] -p 'Review only the changes in origin/<PR のベースブランチ>...HEAD. Inspect the diff with git diff origin/<PR のベースブランチ>...HEAD and read related files as needed. Focus on bugs, security issues, and missing edge cases. Do not edit files, commit, push, or post to GitHub. Output a Files Reviewed section listing every file you reviewed and a Findings section reporting each finding with file path, line number, and concrete reason.'

     # 2 回目以降（前の記録の SHA から HEAD まで）
     agy --print-timeout=15m --disable-slash-commands --add-dir <一時ディレクトリ> [--effort=<effort>] -p 'Review only the changes in <前の記録の SHA>..HEAD. Inspect the diff with git diff <前の記録の SHA>..HEAD and read related files as needed. Read the previous findings and responses from <一時ファイルのパス>. Focus on bugs, security issues, and missing edge cases. Do not edit files, commit, push, or post to GitHub. Output a Files Reviewed section listing every file you reviewed and a Findings section reporting each finding with file path, line number, and concrete reason.'
     ```

3. 同梱のスクリプトで、記録を PR のトップレベルのコメントとして投稿する。
   PR の行に付いていない指摘（Codex・Copilot CLI・Antigravity CLI の指摘のすべてと、Claude Code が差分の外の行や総評として出した指摘）は、記録を投稿する前に 1 件ずつ判断して対応（直す・見送る・判断待ち）を決める。
   指摘と対応を書いたファイルを `--details` で渡し、記録の本文に残す。直すと決めた件数と判断待ちの件数の合計を、`--open` に渡す。
   記録は PR の作成者か担当者が投稿し、トップレベルのコメントから指摘を集める処理（[`review-threads.md`](review-threads.md)「スレッドの外の指摘の形と集める対象」）は記録を読まない。
   そのため、行に付いていない指摘は、記録の `open` だけが追う。`check` は `open` が 0 の記録だけをレビュー済みと判定するので、直すと決めた指摘を残したまま収束と判定されない。
   人の判断が要る指摘は、記録の本文では「判断待ち」と書く。pr-finalize-loop の `--defer-decisions` のときは、加えて同じ指摘を、判断待ちの印（`<!-- pr-finalize-loop:deferred -->`）で始まるトップレベルのコメントで残す（pr-finalize-loop の「自律性ポリシー」）。
   `--defer-decisions` を付けない実行では、ほかの指摘と同じように、その 1 件を利用者に確かめる。

   ```bash
   bash <スキルのディレクトリ>/scripts/local-review-record.sh post --pr <PR URL> --sha-file <1 で SHA を保存したファイル> \
     --findings <指摘の件数> --open <直すと決めた件数と判断待ちの件数の合計> \
     --reviewer '<2 で使った機能>' [--details <指摘と対応を書いたファイル>]
   ```

   記録は、そのレビューの指摘を直して push するより前に投稿する。push した後は HEAD が進むので、レビューした HEAD の記録を残せない。

   `post` が投稿しないときの終了コードと対処は、次のとおりである。
   - exit 1: 渡した SHA が PR の今の HEAD と違う。今の HEAD をレビューし直してから記録する。SHA を今の HEAD に合わせて投稿し直さない。
   - exit 2: PR の取得か投稿に失敗した。間隔を空けて実行し直す。
   - exit 3: gh のユーザーが PR の作成者でも担当者でもない。`check` はその人の記録を読み飛ばすので、投稿しても HEAD はレビュー済みにならない。
     利用者に確かめる。自分を PR の担当者に加えない。持ち主を変える操作は利用者が決める（`references/pr-ownership.md`）。
   - exit 4: 自分の login を取得できない（ユーザーでないトークンで認証している）。この環境では記録を残せないので、`local` を使わずに止まり、その理由を報告する。
4. 行に付いた指摘は、ほかのツールのレビューと同じように、スレッドとして 1 件ずつ判断して対応する。記録の本文に書いた指摘は、3 で決めた対応のとおりに直す。
   行に付いた指摘は PR の作成者の名前で投稿されることが多く、作成者以外のレビューを見る整合検証（`pr-finalize-loop` の `references/review-status.md`「レビュー内容との整合検証」）には入らない。
   代わりに、2 のレビューの機能が投稿したと報告した行の指摘の件数と、そのレビューが作ったスレッドの数を突き合わせ、足りなければ反映の遅れとして取得し直す。
   直して push したら、新しい HEAD は記録の SHA と一致しないので、もう一度 1 から行う。

HEAD がレビュー済みかは、次の判定で決める。exit 0 のときだけレビュー済みとし、出力の `head` が判定に使う HEAD と一致することも確かめる。

```bash
bash <スキルのディレクトリ>/scripts/local-review-record.sh check --pr <PR URL>
```

- exit 0（`status=reviewed`）は、手元でレビューする本人（gh のユーザー）が、今の HEAD の完全な SHA と `open=0` を書いた記録を残していることを表す。本人は PR の作成者か担当者である。
  本人以外の記録は数えない。他の人が書いた PR を担当者としてレビューするとき、その PR の作成者が自分の HEAD をレビュー済みとする記録を書けるからである。
- exit 1 は、レビュー済みでないことを表す。`status=not-reviewed` は、記録が無いか、前の HEAD の記録しか無い。
  `status=open` は、今の HEAD の記録に未対応の指摘が残っている。直すと決めた指摘が残っていれば、直して push し、新しい HEAD をレビューし直す。
  残りが判断待ちだけなら、ほかの判断待ちと同じように扱う（pr-finalize-loop での扱いは、`pr-finalize-loop` の `references/review-status.md`「HEAD のレビュー済み判定」に書いてある）。
  判断待ちの指摘を後で見送ると決めたなど、コードを変えずに未対応が減ったときは、同じ SHA に `--open` を減らした記録を投稿し直す。`check` は同じ SHA の記録のうち後のものを使う。
  投稿し直す記録には、前の記録の指摘と対応を、決まった対応に直して `--details` で書く。pr-finalize-loop では、SKILL.md の手順 4 が `check` の `record`（後の記録）の本文だけを読むので、書かないと残りの指摘の内容が失われる。
- exit 2 は判定できないことを表すので、レビュー済みとも未レビューとも扱わずに取得し直す。
- exit 4 は、自分の login を取得できない（ユーザーでないトークンで認証している）ことを表す。本人の記録を見分けられないので、`local` を使わずに止まり、その理由を報告する。
- 記録は PR の作成者が投稿することが多い。作成者のレビューとコメントを判定から除く規則（各スキルの「HEAD のレビュー済み判定」など）は、この記録には当てない。
  この判定が数えるのは、記録の 1 行目に書いた SHA と件数だけだからである。
- 記録を数える条件は 1 行目だけで、記録の時刻は見ない。手元のレビューは、指摘に返信して解決したエージェント自身が行うので、返信だけで終わった後にもう一度レビューしなくてよい。
  コードを変えて push したら SHA が変わるので、必ずもう一度レビューする。
- 出力の `findings` は、記録した時点の指摘の件数で、見送った指摘も数える。`findings` が 1 以上であることを、merge できない理由にしない。未対応の指摘は `open` が表す。
- 記録の 1 行目は `<!-- pr-finalize-loop:local-review sha=<40 桁の SHA> findings=<件数> open=<件数> -->` である。
  スクリプトはこの形の行だけを数える。次の記録は、理由を stderr に出して読み飛ばす。形の違う行、目印の前に空白か改行があるもの、`open` が `findings` より大きいもの、作成者でも担当者でもない人の記録、手元でレビューする本人でない人の記録である。
  本文の途中で目印を引用しただけのコメント（Quote reply など）は、記録の候補にせず、読み飛ばした件数にも入れない。
- レビューはエージェント自身が実行して終わるので、依頼の成立を待つ処理と、自分のレビューが進行中かの検出は要らない。
  PR に別のエージェントの進行中のレビューがあるかは、`claude-code`・`codex` と同じように確かめる。

### none

- AI レビュアーには、再レビューを一切依頼しない。未解決のスレッドへの返信と解決は、通常どおり行う。
- 完了の判定から「HEAD がレビュー済み」の条件を外す。CI がすべて成功し、未解決のスレッドが無く、スレッドの外の指摘にも対応していれば完了とする。
- 再レビューを依頼するかの確認（pr-review-handle）と、push した後の再レビューの依頼（pr-finalize-loop）は行わない。
