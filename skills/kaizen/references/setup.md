# kaizen セットアップガイド

インストールした後の初回だけ実行する。kaizen が自動で回る状態にするための設定をまとめる。

## 3 つの Hook の役割

Hook からエージェント自身を呼び出して LLM を動かすことはできないので、役割を 3 つに分ける。

- タスク終了時の Hook（記録の役）: センチネルファイル `.kaizen/.pending-extract<agent suffix>.<session key>` を残し、未抽出の活動があることを記録する。
  センチネルは session 単位で、中身に解消のための識別情報（transcript のパス・エージェント・session id）を持つ。
- コミット前の PreToolUse のチェック（実行の役）: このプロジェクトに対する `git commit` を捕まえ（コマンド行から外部のリポジトリに対するものと分かる場合は対象外）、まず lifecycle の整合を検査する。
  - 未抽出のセンチネルがあり、Hook から transcript のパスを取得できる場合は、checkpoint より後だけを走査する。候補が 0 件だと確かめられたらそのまま通し、候補がある・形式が分からない・timeout のときは `kaizen --current` を促す。
  - commit を止める動作は、すべてのエージェント（Claude Code / Codex / Copilot / Antigravity CLI）で機能する。transcript を渡さない Copilot では、候補 0 件のときに通す動作だけを使わず、安全側（`kaizen --current` を促して止める）として扱う。
- セッション開始時の Hook（参照を注入する役）: `.kaizen/` の未適用（`status: pending`）の学びの要約を stdout に出し、エージェントのコンテキストに参照データとして渡す。
  これで、過去の学びを踏まえて作業を始められる（KEDB 照合の起点）。
  注入する件数の上限は、設定の `inject_max_entries` で決められる（`references/housekeeping.md`「注入する件数の上限」）。
  - Claude Code は、SessionStart の stdout をコンテキストに注入する。
  - Codex は、plain text の stdout を extra developer context として追加する（[Codex Hooks — SessionStart](https://learn.chatgpt.com/docs/hooks#sessionstart)）。
  - Copilot は、注入されるかがドキュメントからは分からない。注入されれば役に立ち、されなくても害は無い、という扱いにする。
  - Antigravity CLI（`agy`）は、同梱の変換の処理が stdout を `injectSteps` の `systemMessage` にして渡す。`agy` 1.5.27 の `agy -p` で、未適用の学びがエージェントに届くことを確かめた。

> echo による行動のリマインダーや、`AGENTS.md` への文章での指示は、エージェントの行動を確実には変えられず、守られない確率が高い。そのため主な起動の手段にはしない。詳細は末尾の「使わない方式」を参照する。

Hook の設定がすでにある場合は、上書きしない。既存の設定を更新するかを、ユーザーに確認する。

## 手順

### 1. 対象エージェントの確認

```bash
ls -d .agents .claude .github .codex .agents/AGENTS.md .agents/GEMINI.md .agents/hooks.json 2>/dev/null
```

Antigravity CLI は `.agents/` を Codex と共有するので、`.agents/` があるだけでは対象かを決められない。
`.agents/AGENTS.md`・`.agents/GEMINI.md`・`.agents/hooks.json` のどれかがあれば Antigravity CLI を使っているとみなし、どれも無ければ次の手順で利用者に確かめる。

### 2. 設定するエージェントをユーザーに確認

対象のエージェントが明示されていない場合だけ、[`user-confirmation.md`](user-confirmation.md) の手順で確認する。

### 3. 基底ドキュメントにエージェントの自己設定編集の制約を追記する（既存なら除く）

プロジェクトの基底ドキュメントに、下の「エージェントの自己設定編集について」の節がまだ無ければ追記する（すでにあれば何もしない）。

- 基底ドキュメントは、常に読み込まれる指示のドキュメントである。マルチエージェントの構成と Antigravity のみの構成では `AGENTS.md` で、それが無ければ実際に使っている `CLAUDE.md` / `.github/copilot-instructions.md` である。
  定義と判断は、`multiagent-setup` の `references/component-selection.md`「基底ドキュメントとは」で定義する（Antigravity は `.agents/AGENTS.md` と `.agents/GEMINI.md` も読む）。
- この内容は特定のエージェントに固有ではなく、すべてのエージェントに関わる一般原則なので、スキルの中ではなく基底ドキュメントに置く。
- kaizen は配布するスキルなので、この追記をインストールの手順に含めて、インストール先のプロジェクトにも伝える。
  `AGENTS.md` を持たないプロジェクト（`CLAUDE.md` だけ、`.github/copilot-instructions.md` だけ）でも、その基底ドキュメントに追記すれば伝わる。

基底ドキュメントに追記する内容は、次のとおりである。

```markdown
## エージェントの自己設定編集について

コーディングエージェントは自身の設定ファイルの編集が制限される場合がある（自己改変ガード）。
設定ファイルを書き換える作業（kaizen の Hook セットアップ等）でブロックされたら、適用すべき内容を
一時ファイルに書き出し、ユーザーに `! cp <tmp> <設定ファイル>` 等での適用を依頼する。

**ブロックされないこともある。** ガードが効くかはバージョンと権限モードに依るので、
**権限・検査を緩める設定変更は、止められるかどうかに関わらず人に確認する。**
下表の可否は前提にせず、その場で実測した結果を優先する。

| エージェント | 自己設定ファイル | 編集可否 |
|------------|---------------|---------|
| Claude Code | `.claude/settings.json` と `~/.claude/settings.json` | **バージョンと権限モードで変わる。前提にせず実測する**（あるバージョン × `defaultMode: auto` では確認なく両方書けた。1 環境 1 回の実測なので「可」の側にも一般化しない） |
| Codex | `.codex/config.toml` / hooks | 現状は可（ただし credentials/auth/profile 等の上書きは制限） |
| GitHub Copilot | `.github/agents/`（指示） | 不可（ハードブロック） |
| GitHub Copilot | `.github/hooks/`（フック） | 可（手動承認ガードの設定を推奨） |
| Antigravity CLI | `.agents/hooks.json` | 確かめていない。止められるものとして扱い、適用する内容を一時ファイルに書いて人に適用してもらう |
```

### 4. 各エージェントに 3 つの Hook を設定する

> 設定ファイルを編集するときの注意: この手順は、`.claude/settings.json` などのエージェントの設定ファイルを編集する。Step 3 のとおり、自己改変ガードで止められることも止められないこともあるので、できるかどうかを前提にせず、実際の結果で分ける。
>
> - 止められたら、適用する JSON を一時ファイルに書き出し、ユーザーに `! cp <tmp> .claude/settings.json` での適用を頼む。Codex（`.codex/hooks.json`）と Copilot（`.github/hooks/...`）は直接編集できる。Antigravity CLI（`.agents/hooks.json`）も、止められたら同じく一時ファイルに書いて適用を頼む。
> - 止められずに書けた場合は、そのまま適用してよい（この手順が足すのは、PreToolUse のチェックなど検査を増やす変更である）。ただし、既存の設定を保ったまま hook のキーを増やせたときに限る。
>   `permissions` を緩める変更や、既存の hook（他のスキルのチェック等）の削除・置き換えが含まれるなら、止められなくても人に確認する（Step 3 の「権限・検査を緩める設定変更は、止められるかどうかに関わらず人に確認する」）。
>   書いた後は差分を見て、検査を増やす変更だけになっていることを確かめる。

タスク終了時の Hook、PreToolUse のチェック、参照を注入するフックは、どれもスキルに同梱したスクリプトの実体（`kaizen-stop-mark.sh` / `kaizen-precommit-gate.sh` / `kaizen-context-inject.sh`）をフックから直接参照する。プロジェクトへのコピーは要らない。

これらのスクリプトは、`.kaizen/` を、いま作業している作業ツリーの root を基準に解決する。そのため、フックがサブディレクトリの cwd で起動しても、センチネルが別の場所に作られたり、取り違えたりしない。

- 解決の順は、Hook の payload の `cwd` からたどった git root、プロセスの cwd からたどった git root、`$CLAUDE_PROJECT_DIR`、cwd である。
- git root を使うのは、`$CLAUDE_PROJECT_DIR` と同じリポジトリ（本体かその worktree）だと、共有の git ディレクトリが一致することで確かめられたときだけである。入れ子になった別のリポジトリへ cd した状態でフックが起動しても、そこには書かない。
- git worktree で作業している場合も、コミットする側のリポジトリの `.kaizen/` に書く（セッションを始めた場所が worktree の外でも、チェックと抽出側の書き込み先が分かれない）。

制御ファイル（センチネル・checkpoint・抽出完了マーカー）の探索と解消は、リポジトリのすべての作業ツリーに広げてある。

- 置き場所は作業ディレクトリから決まるので、セッションが共有のツリーで始まって worktree で続くと、センチネルを立てたツリーと `git commit` を実行するツリーが分かれる。
  自分のツリーの `.kaizen/` しか見ない形だと、worktree での commit がチェックを通り抜け、そのことは出力にも終了コードにも現れない。
- チェックは、`git worktree list` が返すすべてのツリーの `.kaizen/` から、センチネル・マーカー・checkpoint を探す。`kaizen-extract-done.sh` は、同じ範囲からセンチネルを消す。
- `kaizen-extract-done.sh` は、削除が空振りしたら stderr に警告を出す。`rm -f` は対象が無くても正常に終わるので、終了コードだけでは「解消した」と「解消するものが無かった」を区別できない。
  警告が出たら、抽出の対象にしたセッションと、`--session-id` / `--sentinel-suffix` が一致しているかを確かめる。

まず、kaizen の scripts ディレクトリを特定する。`<KAIZEN_SCRIPTS_DIR>` は、いま読み込んでいる kaizen スキル本体（この `setup.md` の 1 つ上＝`../`）の直下の `scripts/`（＝`../scripts/`）の絶対パスである。
インストール先（エージェント・スコープ）で場所が違うので、下のスニペットで主な置き場所を調べ、最初に見つかったパスを `<KAIZEN_SCRIPTS_DIR>` として、下の JSON の該当箇所を実際のパスに置き換える。
どこにも無ければ、実際の kaizen のインストール先の `scripts/` を使う（特定できなければユーザーに確認する）。

```bash
for d in .agents/skills/kaizen/scripts .claude/skills/kaizen/scripts \
         .github/skills/kaizen/scripts \
         "$HOME/.claude/skills/kaizen/scripts" "$HOME/.codex/skills/kaizen/scripts" \
         "$HOME/.gemini/config/skills/kaizen/scripts" \
         "$HOME/.gemini/antigravity-cli/skills/kaizen/scripts" \
         "$HOME/.gemini/skills/kaizen/scripts" \
         "$HOME/.gemini/antigravity/skills/kaizen/scripts"; do
  [ -d "$d" ] && (cd "$d" && pwd) && break
done
```

> フックの起動は cwd に依存させない。Stop / PreToolUse のフックは、エージェントが `cd` したサブディレクトリの cwd を引き継いで起動することがある。
> このとき `bash <KAIZEN_SCRIPTS_DIR>/...` が相対パスだと、スクリプトそのものが見つからず起動に失敗する。そのため、`<KAIZEN_SCRIPTS_DIR>` は絶対パスにする（上の `cd … && pwd` が絶対パスを返す）。
> プロジェクトの中に置いていて、絶対パスを書き込みたくない場合の書き方はエージェントごとに分ける。
> Claude Code と Copilot は Hook に `CLAUDE_PROJECT_DIR` を渡すので、`${CLAUDE_PROJECT_DIR}/...` で解決する。
> Codex はプロジェクトの Hook に `CLAUDE_PROJECT_DIR` を渡さず、linked worktree ではメインのチェックアウトの `.codex/hooks.json` を worktree の cwd で実行する。
> そのため Codex では `git rev-parse --show-toplevel` や `.` へのフォールバックを使わない。絶対パスか、`GIT_DIR`・`GIT_COMMON_DIR`・`GIT_WORK_TREE`・`CDPATH` を外した `git rev-parse --git-common-dir` の親（メインのチェックアウト）から解決する。
> これはスクリプト本体の場所を解決するための前置きで、書き込み先の `.kaizen/` は、各スクリプトが上のとおり作業ツリーを基準に別に解決する。

3 つの hook は、エージェントごとに同じファイルにマージする（重要）。

- 4-1〜4-3 の JSON は、エージェントごとに同じ 1 つの設定ファイルに対するキーの一部を示している。
  設定ファイルは、Claude Code が `.claude/settings.json`、Codex が `.codex/hooks.json`、Copilot が `.github/hooks/kaizen-session.json` である。
  Antigravity CLI は `.agents/hooks.json` である。
  各ブロックをそのままファイルに書き込んで置き換えると、先に設定した hook のキーが上書きされ、1 つしか残らない。
- 既存の設定（他のスキルの hook を含む）を保ったまま、3 つの hook のキーを同じファイルの中にマージする。
  Claude Code・Codex・Copilot は、`hooks` オブジェクトの下にイベントのキーを並べる。Antigravity CLI の形は、下の Antigravity CLI の項目にある。
  Claude Code と Codex は同じ構造（イベント→（任意の `matcher`＋）`hooks` 配列→`type: command`）である。`matcher` は任意で、省くとすべてに一致する。Copilot は、加えてトップレベルに `version` を持つ。
- Codex の `matcher` は正規表現で、PreToolUse は `Bash` に限る。SessionStart は `startup` / `resume` / `clear` / `compact` のすべてでマーカーを管理する必要があるので、省いてすべてに一致させる。`Stop` も matcher が無視されるので省く。
- Codex は、設定ファイルをマージしただけでは Hook を実行しない。3 つの定義をマージした後、4-4 の信頼の手順まで済ませる。
- Copilot CLI は、`.github/hooks/*.json` に加えて `.claude/settings.json` の Hook も実行する（[GitHub Copilot hooks configuration](https://docs.github.com/en/copilot/reference/hooks-configuration)）。
  `.claude/settings.json` の Hook だけを止める設定は無い。
  そこで、引数なしで呼ばれた `kaizen-stop-mark.sh`・`kaizen-precommit-gate.sh` と `kaizen-context-inject.sh` は、
  Copilot が `.claude/settings.json` の登録として呼んだと見分けたら、何もせずに exit 0 で終える。
  見分ける条件は、入力の最上位に `timestamp` と `hook_event_name` があり、環境変数 `COPILOT_CLI` が空でないことである。
  Copilot は、PascalCase のイベント名で書いた登録（`.claude/settings.json` の形）にだけ `hook_event_name` を入れる
  （[GitHub Copilot hooks reference](https://docs.github.com/en/copilot/reference/hooks-reference)）。
  そのため、`.github/hooks/kaizen-session.json` の `sessionStart` に引数なしで登録した `kaizen-context-inject.sh` は、判定に当たらずに処理を続ける。
  `.github/hooks/` のイベント名は、下の例のとおり camelCase で書く。
  Copilot も Hook に `CLAUDE_PROJECT_DIR` を渡すので、`CLAUDE_PROJECT_DIR` の有無では見分けられない。
  最上位のキーは、入力を JSON として読んで確かめる（`jq` があれば `jq`、無ければ `python3`）。
  どちらも無い環境では見分けられないので、3 つのスクリプトはこれまでどおり動く。`kaizen-precommit-gate.sh` は、Copilot の commit を拒否することがある。Copilot を使うなら、`jq` か `python3` を入れる。
  Copilot のセッションの記録とチェックは、`.github/hooks/kaizen-session.json` の登録（`-copilot` 付き）だけが行う。
  そのため、Copilot を使うプロジェクトでは、`.claude/settings.json` があっても Copilot の Hook を省かない。
- Antigravity CLI（`agy`）は、`.agents/hooks.json` の Hook だけを実行し、`.claude/settings.json` の Hook は実行しない。
  `.agents/hooks.json` は `hooks` オブジェクトを持たず、最上位に自分で付けた Hook の名前（`kaizen` など）を置き、その下にイベントを並べる。
  形の定義は、`multiagent-setup` の `references/hooks.md`「Antigravity の Hook」にある。
- `agy` の Hook は、入力の欄名と止め方が Claude Code と違う。そこで、3 つのスクリプトを同梱の変換の処理 `<KAIZEN_SCRIPTS_DIR>/agy-hook-adapter.sh` で包んで登録する。
  変換の処理は、入力を Claude Code の形にしてスクリプトに渡し、スクリプトの出力を `agy` の形にする。
  `agy` がツールの呼び出しを止めるのは、stdout の `{"decision":"deny"}` だけである。変換の処理は、チェックの exit 2 をこの形にする。
- 変換の処理は、`jq` か `python3` で入力を読む。どちらも無いと入力を変換できないので、PreToolUse の matcher に当たる `run_command` をすべて止める。
  `agy` を使うなら、`jq` か `python3` を入れる。
- `kaizen-stop-mark.sh` と `kaizen-precommit-gate.sh` には、第 1 引数に `-agy` を必ず渡す。スクリプトは、エージェントをこの引数と transcript の形で見分け、環境変数では見分けない。
  Claude Code から `agy` を起動すると、`agy` の Hook も `CLAUDECODE=1` などの環境変数を引き継ぐので、環境変数では Claude Code と区別できないからである。
  `-agy` を省くと、`agy` のセッションのセンチネルを Claude Code のものとして記録する。

#### 4-1. タスク終了時の Hook（センチネルの記録だけ）

##### Claude Code — Stop (`.claude/settings.json`)

```json
{
  "hooks": {
    "Stop": [
      {
        "matcher": "",
        "hooks": [
          {
            "type": "command",
            "command": "bash <KAIZEN_SCRIPTS_DIR>/kaizen-stop-mark.sh"
          }
        ]
      }
    ]
  }
}
```

##### Codex — Stop (`.codex/hooks.json`)

```json
{
  "hooks": {
    "Stop": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "bash <KAIZEN_SCRIPTS_DIR>/kaizen-stop-mark.sh -codex"
          }
        ]
      }
    ]
  }
}
```

詳細な形式は [Codex Hooks ドキュメント](https://learn.chatgpt.com/docs/hooks) を参照する。

##### Antigravity CLI — Stop (`.agents/hooks.json`)

第 1 引数の `-agy` は必須である（上の Antigravity CLI の項目）。

```json
{
  "kaizen": {
    "Stop": [
      {
        "type": "command",
        "command": "bash <KAIZEN_SCRIPTS_DIR>/agy-hook-adapter.sh Stop -- bash <KAIZEN_SCRIPTS_DIR>/kaizen-stop-mark.sh -agy"
      }
    ]
  }
}
```

- 変換の処理は、入力の `conversationId` を session id に、`transcriptPath` を transcript のパスにして渡す。センチネルは `.kaizen/.pending-extract-agy.<conversationId>` になる。
- transcript は `~/.gemini/antigravity-cli/brain/<conversationId>/.system_generated/logs/transcript_full.jsonl` にあり、ファイル名はどの会話でも同じである。
- `agy` 1.5.27 の `agy -p` を Claude Code から起動したときも、センチネルは `-agy` の名前で、`conversationId` を key にして立った。

##### GitHub Copilot — sessionEnd (`.github/hooks/kaizen-session.json`)

```json
{
  "version": 1,
  "hooks": {
    "sessionEnd": [
      {
        "type": "command",
        "bash": "bash <KAIZEN_SCRIPTS_DIR>/kaizen-stop-mark.sh -copilot",
        "cwd": ".",
        "timeoutSec": 5
      }
    ]
  }
}
```

詳細な形式は [GitHub Copilot Hooks reference](https://docs.github.com/en/copilot/reference/hooks-reference) を参照する。

#### 4-2. コミット前の PreToolUse のチェック（自動で実行する主な手段）

`git commit` を捕まえ、lifecycle の不整合か、処理していない学びの候補があれば止めて、エージェントに `kaizen --current` の実行を促す。
Claude Code / Codex / Copilot / Antigravity CLI のどれも、ツールの実行前に起動して止められる Hook（PreToolUse / preToolUse）を持つので、すべてのエージェントで機能する。

判定は、スキルに同梱した `kaizen-precommit-gate.sh` が行う。

- 事前の絞り込みは、Hook の入力のうち、ツールの名前と入力（`tool_name`・`toolName`・`tool_input`・`toolArgs`・`input`・`command` の文字列の値）を見る。
  そこに文字列 `git` と `commit` がこの順で現れず、行継続（`\` と改行）も無い呼び出しは、Bash の組み込みの照合だけで終わる。jq / python / git は起動しない。
  `cwd`・`transcript_path` の値にだけ語がある呼び出し（パスに語を含む worktree の中のセッション）も、ここで終わる。入力が `\u` を含むときと、これらのキーが 1 つも無いときは、入力の全体で同じ照合をする。
  現れれば（`grep -rn 'git commit' docs` など）、commit でなくても jq か python3 でコマンドを読んで判定する。`transcript_path` などの取り出しと、`git rev-parse` でプロジェクトの直下を求める処理は、commit と判定した後に行う。
- commit のときだけ `kaizen-status-check.sh` を実行し、未抽出のセンチネルがあるときだけ `kaizen-candidate-scan.sh` が `transcript_path` の未処理の範囲を走査する。
- 時間は、チェック全体で 1 つの締め切り（デフォルトは 8 秒）で区切る（後の「チェックの締め切りとフックの timeout」）。
- 走査の結果は、`0` が候補あり、`1` が検証したうえで 0 件、`2` が不明である。`1` のときだけそのまま通し、候補あり・読めない形式・jq が無い・timeout のときは、exit code 2 と stderr で止める。

走査の判定には、次の決まりがある。

- `user correction` の判定に使うのは、文字列の `content` と `text` 要素だけで、`tool_result` 要素は除く。
  Claude Code はツールの結果も `role: "user"` のレコードに載せるので、つなげて読むと、ツールの出力の本文にある修正の語（「ではなく」等）を拾い、実際には無いユーザーの修正で commit が止まる。
  同じ分岐で tool error を取り出す処理が `tool_result` に絞っているのと、対称にしてある。
- 未知の `type` は、名前ではなく構造で区別する。会話を運ぶ入れ物（`message` / `payload` / `content`）を持たないレコードは候補の判定に関係しないので読み飛ばし、持つものだけを `2`（判定できないので止める）にする。
  - 不正な JSON は `fromjson` の失敗として別に見つけるので、この読み飛ばしとは区別できる。
  - 既知の入れ物（`response_item` / `event_msg`）は例外で、`payload` がまるごと欠けていても読み飛ばさず、`2` にする。subtype が欠けた場合と同じ不正な形を、形によって「止める」と「通す」に分けないためである。
  - 型名を 1 つずつ許可する形にすると、エージェントが内部のレコードを 1 種類増やすたびに、候補が 0 件のセッションでも判定できないと判定されてしまい、止まったままになる。
- 止める理由に載せる候補の根拠は、カテゴリ（`user correction` / `tool error` / `repeated edit`）と transcript の行番号だけで、transcript の本文は出さない。
  止められたエージェントは自分のセッションの transcript を読めるので、位置さえ分かれば内容は自分で取得できる。stderr は端末のスクロールバックやログに残るので、秘密の値をそこに出さない。
- 候補が 0 件のときは、transcript のレコードの形式から Claude Code / Codex / Antigravity CLI を見分け、そのエージェントで、かつ自分のセッションの `.pending-extract<suffix>.<session key>` だけを消す。

##### 止めるのは自分のセッションのセンチネルだけ

commit を止めるかどうかは、自分のセッションのセンチネルだけで決める。他のセッションのセンチネルが残っていても、commit は通して知らせるだけにする。

- 学びを抽出できるのは、そのセッションで何が起きたかを知っている当人だけである。他のセッションの分を引き受けさせると、記録の確かさが「読んだ人の推測」に変わる。止めた相手が解消できないなら、止める意味が無い。
- センチネルは作業ツリーの単位で立ち、読み取りしかしていないセッションでも Stop フックが立てる。そのため、1 つの作業ツリーで複数のセッションを動かすと、互いを止めたままにしていた。

チェックの終了コードは次のとおりである。`0` は通す。`1` は通すが警告がある（他のセッションのセンチネルが残っている）。`2` は止める。

- PreToolUse を止めるのは `2` だけで、ほかの 0 以外は「止めない失敗」として stderr が表示される（[Claude Code](https://code.claude.com/docs/en/hooks) / [Codex](https://learn.chatgpt.com/docs/hooks) の両方で確かめた）。
- Copilot だけは違い、`preToolUse` は timeout 以外の 0 以外をすべて拒否する。
  [GitHub Copilot Hooks reference](https://docs.github.com/en/copilot/reference/hooks-reference) には、次のようにある。
  "a non-zero exit (other than exit 2) denies the tool call with `Denied by preToolUse hook (hook errored)`"
  警告の exit 1 がそのまま commit の拒否になり、しかも理由が hook errored になって案内が届かない。
  そのため Copilot のフックには第 1 引数に `-copilot` を渡し、チェックは警告を exit 0 で返す（`kaizen-stop-mark.sh` と同じ suffix の決まり）。
- key を持たない古い形式のセンチネルは、持ち主を特定できないので、自分の側として扱う（止める）。

Copilot では、lifecycle の検査の警告が届かない（既知の制約）。

- 警告は 0 以外で終えることで表示させる仕組みなので、0 以外がすべて拒否になる Copilot では、`-copilot` で exit 0 にするしかなく、その結果 stderr も表示されない。
- 止める（exit 2）動作は Copilot でも機能するので、`applied-to` の不整合など、止める側の検査は働く。
  届かないのは「止めないが知らせたい」警告だけで、これに当たるのは「`type` が機構なのに `applied-to` がドキュメントだけ」の 1 種類である。
- Copilot を主に使うプロジェクトでは、`kaizen-status-check.sh` を lefthook や CI からも実行して、警告を表示する別の方法を用意する（起動の方法は [`checks.json`](../checks.json)。人のコミットもこの方法でだけ検査される）。

自分のセッションの分が止める理由でなくなったら、他のセッションの未解決のセンチネルも、同じ差分の走査にかける（センチネルが transcript のパスと session id を持ち、そのセッションの checkpoint も残っているため）。候補が 0 件だと確かめられたものは、そこで解消する。

- センチネルに記録したパスに transcript が無ければ、記録したパスのディレクトリと並ぶ各ディレクトリ（記録したパスが `<A>/<B>/<名前>` なら `<A>/*/<名前>`）から、同じファイル名の transcript を探す。worktree へ移ったセッションの transcript は、別のディレクトリへ移るからである。
  Claude Code のファイル名は session id である。Antigravity CLI のファイル名はどの会話でも `transcript_full.jsonl` なので、探す先は同じ会話の `.system_generated/*/transcript_full.jsonl` だけになる。
  ちょうど 1 件見つかったときだけ、それを走査する。0 件か 2 件以上なら、決められないので解消せずに残す。見つけたファイルが同じ transcript の続きかは、走査ツールが処理位置の指紋で確かめる

- 走査に使えるのは、チェックの締め切りの残りだけである。打ち切った分はそのまま残し、打ち切ったことを出力する（警告なしに諦めると、すべて見たうえで報告していると読めてしまうため）。
- 前回と同じ結論になる走査はくり返さない。候補が残っている（打ち切りも同じ）センチネルは解消されないので、そのままだと commit のたびに同じ範囲を走査し直し、締め切りの残りを使い切る。
  - チェックは、走査の結論を、それを決めた入力（transcript の大きさ・checkpoint・走査ツール・`jq`）と一緒に、センチネルの隣の `.kaizen/.extract-checkpoint.<session key>.foreign-scan` に残す。入力がどれも変わっていなければ走査せず、省いたことを出力する。
  - transcript は追記だけなので、大きさが変わっていなければ、前回と同じ結論になる。打ち切ったものは、前回より長い時間を使えるときだけ走査し直す。
  - 判定できない（走査ツールの exit 2）結果は、一時ファイルの作成の失敗など、一時的な失敗と区別できないので残さず、毎回走査し直す。
  - 省くのは「解消しない」側の結論だけである。解消（センチネルの削除）は、走査ツールがその場で候補 0 件を確かめたときに限るので、キャッシュが commit を通すかどうかを左右することはない。

##### 他のセッションのセンチネルは保持期間で回収する

放置されたセンチネルには解消できる人がいないので、時間で回収する方法を持つ。
チェックは commit のたびに、他のセッションのセンチネルのうち、1 行目の UTC のタイムスタンプから保持期間を過ぎたものを消す（自分のセッションの分と古い形式は対象外）。

- 消しても学びは失われない。センチネルは「未抽出である」という印で、transcript は残る（後から `kaizen extract` で読み直せる。失うのは印だけ）。
- 基準は時間だけにする。「判定できないので消す」にはしない。実際に未抽出の学びがある場合と区別できなくなるからである。
- 対応する checkpoint は消さない。持ち主が戻ってきたときの差分の走査の起点で、消すと全体の走査に戻る。

保持期間のデフォルトは 7 日である（1 週間あれば、持ち主が自分で抽出する機会があるという想定）。kaizen の設定ファイル（リポジトリの `.config/skills/shoji9x9/kaizen.jsonc` など）の `foreign_sentinel_retention_days` で変えられる。

```jsonc
{
  // 他セッションのセンチネルを回収するまでの日数。既定 7。"never" で回収しない。
  "foreign_sentinel_retention_days": 14
}
```

- 設定ファイルの層・置き場所・読み書きの決まりは `references/config-files.md` にある。このキーは、3 つの層（リポジトリ・人ごと・リポジトリ限定・人ごと）のどれにも置ける。
- 不正な値（知らないキー・型の誤り）を書くと、コミット前のチェックはデフォルトの値で判定せずにコミットを止める（exit 2）。設定したつもりの日数で回収されていると読めてしまうのを避けるためである。

##### 解消コマンドの案内

止める理由（と、他のセッションについての警告）には、残っているセンチネルごとに、そのまま実行できる `kaizen-extract-done.sh` のコマンド（センチネルが持つ transcript のパス・エージェント・session id 入り）を並べる。
立てた本人が戻らなくても、引き受ける人がいれば、抽出して解消できるようにするためである。

案内は、記録された transcript の状態で 3 つに分ける。

- 実在するが読めない（権限・ファイルシステムの状態）場合だけ、`<transcript>` を埋める必要がある。抽出せずに解消する方法は出さない。
- 実在しない（剪定・削除・移動）場合と記録が無い場合は、探しても見つからないことがある。そのため、transcript 無しの解消コマンドも並べる（出さないと、解消する手段の無いまま止まり続ける）。

確かめる元の情報は次のとおりである。

- Claude Code の Hook の入力は、[Claude Code Hooks reference](https://code.claude.com/docs/en/hooks) を原本とする。handler に `if` を付けない理由は、下の「Claude Code — PreToolUse」の実測による。
- Codex の matcher・`transcript_path`・exit code は、[Codex Hooks reference](https://learn.chatgpt.com/docs/hooks) を原本として確かめ直す。
- Copilot は、[GitHub Copilot Hooks reference](https://docs.github.com/en/copilot/reference/hooks-reference) を原本とする。
- Antigravity CLI の Hook の入出力は、`multiagent-setup` の `references/hooks.md`「Antigravity の Hook」を原本とする（agy 1.5.26 と 1.5.27 で実測した）。

同じセッションで複数回 commit しても、前回の抽出の後に増えた活動を毎回検査する。

- 抽出の完了時に、`kaizen-extract-done.sh` が checkpoint を transcript の終わりまで進める。そのため、Stop フックがターンの終わりごとにセンチネルを立て直しても、次の commit で走査されるのは、その位置より後の未処理の範囲だけになる。
- 新しい活動が無ければ、候補 0 件として自動で通る。1 本のブランチで複数回 commit しても、最初の commit までの活動しか抽出されない、という取りこぼしは起きない。

ただし、そのセンチネルに対応する抽出完了マーカー `.kaizen/.extract-done.<session key>` があり、かつそのセッションの checkpoint が無い間は、チェックを通す。
マーカーもセンチネルも session 単位なので、あるセッションの抽出の完了が、他のセッションの未抽出の印を隠すことはない。

- マーカーは、抽出の完了時に checkpoint を記録できなかった場合（transcript を渡されない・読めない・書き込みに失敗した）だけ、`kaizen-extract-done.sh` が記録する。
  差分の走査の起点が無いと、commit のたびに全体を走査することになり、止まったままになる。それを避けるための安全策である。セッションの開始時に、SessionStart のフック（`kaizen-context-inject.sh`）が、自分のセッションの分だけを消す。
- checkpoint を記録できたときはマーカーを書かず、既にあるマーカーも無効にする（残すとチェックが通してしまい、checkpoint より後の活動を取りこぼす）。
- 逆に、マーカーを書くときは古い checkpoint を消す。残すと、チェックがマーカーを尊重せず（上の条件）、古い起点から同じ候補を見つけて止まり続ける。抽出をやり直しても同じ状態に戻るので、安全策が機能しない。
- 制御ファイルが在るツリーに書けないとき（エージェントの sandbox が元のツリーへの書き込みを許さないなど）は、`kaizen-extract-done.sh` が自分のツリーの `.kaizen/` に書く。
  元のツリーに消せずに残ったファイルが新しい記録を隠さないよう、消せなかったときだけ印を足す。
  センチネルを消せなかったら checkpoint の 6 行目に `supersedes-sentinel` を、checkpoint を消せなかったらマーカーの 2 行目に `supersedes-checkpoint` を書く。
  チェックは、印を持つ記録より更新時刻が古いセンチネルや checkpoint を、消せなかった残りとして扱う。更新時刻が同じなら、印が無いときと同じに判定する。
  SessionStart が消せなかったマーカーは、自分のツリーの `.expired` より新しくなければ使わない（「4-3. セッション開始時の参照を注入するフック（過去の学びをコンテキストに渡す）」）。
- key を持たない古い形式のセンチネルだけは、マーカーで通す。key の無い checkpoint は 1 つのファイルで、そのセンチネルの transcript を指しているとは限らず、「新しい活動がある」根拠にできないためである。
- 複数のエージェントや複数のセッションが同時に動く場合は、抽出の完了時に、チェックが表示する `--sentinel-suffix` / `--session-id` 付きのコマンドを使い、他のセンチネルを消さない。

> 運用上の注意: チェックは、`git commit` を含む Bash の呼び出し全体を、実行の前に止める。
>
> - ただし、コミット先のリポジトリがこのプロジェクトの外だとコマンド行から分かる形（`git -C <外部dir>` / `--git-dir=<外部dir>`）は、チェックの対象外で、そのまま実行できる（テストの fixture として使い捨てのリポジトリにコミットする形。同じリポジトリの別の worktree に対するものは対象になる）。
> - コミット先がコマンド行から決まらない形（`cd <dir> && git commit`・パスの指定なし・変数の展開や glob を含むパス）は、判定できないものとして止める。
> - この対象外の判定は、Hook の入力からコマンド行を構造として取り出せた場合に限る。`jq` も `python3` も無く、生の JSON の照合に機能を減らして動く環境では判定せず、外部に対する形も止める。
> - `--work-tree` はリポジトリではなく作業ツリーだけを差し替える（`git --work-tree=<外部dir> commit` はプロジェクトのリポジトリにコミットされる）ので、それだけでは対象外にならない。`cd` と相対パスを一緒に使う形も、`git` が動く cwd が決まらないので、判定できないものとして扱う。
> - 逆に、コミット先のリポジトリが外部でも、`--work-tree` がプロジェクトの中を指す形（`git --git-dir=<外部dir>/.git --work-tree=<プロジェクト> commit`）は止める。コミットされる内容はこのプロジェクトの作業ツリーそのもので、抽出を求めている活動に当たるからである。
>
> そのため、`git add` などのコミットの前の準備や、センチネルの削除・マーカーの記録（`bash <KAIZEN_SCRIPTS_DIR>/kaizen-extract-done.sh`）を `git commit` と同じコマンドにまとめると、それらは実行されないまま止められる。
>
> - コミットの前の準備は、必ず `git commit` と別のコマンドに分ける。コミットした後は、`git log` / `git show` で対象が実際に入ったかを確かめる。
> - 同じ理由で、`git commit -F <msg>` のメッセージファイルを、`git commit` と同じコマンドの中の heredoc で作らない（止められたときに作られず、後の `-F` がファイルが無くて失敗する）。メッセージは別のコマンドで先に作り、使う直前にあることを確かめる。
> - 論理的なコミットを続けて分けるときは、各 `git commit` が成功したことを確かめてから、次を stage する。失敗したコミットは stage を残すので、次のコミットに巻き込まれ、無関係な変更が混在したり、誤ったラベルが付いたりする。
> - 通常は `kaizen --current` がセンチネルを消すので、手で消す必要はない。

##### コミットと判定しない形と、止めすぎる形

チェックは、エージェントが普段書く形の `git commit` を判定する。
普段書かない形まで判定を広げると、形ごとに判定の分岐が増え、広げるたびに新しい誤検知と見逃しが見つかる。
そのため、判定を直さず、見逃す形と止めすぎる形の主な例を次の 2 つの表に挙げる。
表は網羅していない。表に無い形でも、見逃しや止めすぎは起こる。

次の表は、プロジェクトへの commit でもチェックが commit と判定せずに通す形の主な例である。
チェックに止めさせたい commit は、`git commit` か `git -C <dir> commit` を、行の先頭か区切りの文字（`;`・`&`・`|`・`(`・`)`・`{`・バッククォート・改行）の直後に書く。

| 形 | 例 | チェックの読み方 |
| --- | --- | --- |
| 前の代入の値を引用で囲み、その中の置換が空白を含む | `X="$(date +%s)" git commit`・``X="`date +%s`" git commit`` | 代入を空白の手前までの 1 語として読むので、後ろの `git` をコマンドの先頭として読まない。置換が空白を含まない形（`X="$(date)"`）と、空白が置換の外にある形（`X="a $(date)"`・`X="a b"`）は止める |
| シェルの予約語の後ろ | `if git commit; then …`・`if …; then git commit; fi`・`elif git commit`・`else git commit`・`while git commit`・`until git commit`・`do git commit`・`! git commit`・`coproc git commit` | `if`・`then`・`elif`・`else`・`while`・`until`・`do`・`!`・`coproc` の後ろを、コマンドの先頭として読まない。`{`・`(` の後ろは読む |
| `eval` の引数 | `eval git commit`・`eval "git commit"` | `eval` をラッパーとして読まないので、後ろの `git` をコマンドの先頭として読まない |
| 前の代入やラッパーの引数の置換の中に `git -C <外部>` がある | `env X="$(git -C <外部> rev-parse HEAD)" git commit` | 置換の中の `-C <外部>` を、実行される git の `-C` として読み、外部宛てとして通す |
| git の名前を、引用やエスケープで書く | `\git commit`・`"git" commit`・`timeout 60 "git" commit` | 引用を外さずに `git` の名前と比べる |
| 別のコマンドの引数の中に書く | `env -S 'git commit'`・二重引用符の中の関数置換（`"${ git commit; }"`） | 引用の内側として読み飛ばす（`bash -c "git commit"` と同じ扱い） |
| 環境変数でリポジトリを差し替える | `GIT_DIR=<プロジェクト>/.git git -C <外部> commit` | コミット先は `GIT_DIR` で決まるが、チェックは `-C` だけを読み、外部宛てとして通す |
| `jq` と `python3` が無い環境で、git の直前にタブを置く | `nice<タブ>git commit`・`true;<タブ>git commit`・`<タブ>git commit` | 生の JSON ではタブが `\t` の 2 文字になり、空白として読まない。ラッパーの後ろ・区切りの後ろ・行の先頭のどれでも同じである |

次の表は、外部宛てか commit でない呼び出しでも、チェックが止める形の主な例である。
外部のリポジトリにコミットするときは、`jq` か `python3` がある環境で、`git -C <絶対パス> commit` の形で書く。
`<絶対パス>` には、引用の中でも `$`・バッククォート・先頭の `~`・glob の文字（`*`・`?`・`[`）を使わない。空白を含むときは、パス全体を引用符で囲む。
この形でも、チェックが止めることがある。
例えば、表の形を同じ呼び出しに含むときや、`<<`（heredoc・here string）を含む呼び出しの別の箇所に `git … commit` の形があるときである。
`<絶対パス>` がプロジェクトの作業ツリーか同じリポジトリの別の worktree の中にあるときも止める。
止められたら、外部宛ての `git -C <絶対パス> commit` だけを 1 つの呼び出しで実行する。

| 形 | 例 | 止める理由と、止められないための書き方 |
| --- | --- | --- |
| ラッパーで作業ディレクトリを変え、git にパスを渡さない | `env -C <絶対パス> git commit` | git の `-C`・`--git-dir` が無いので、コミット先を判定できないとして止める。`git -C <絶対パス> commit` と書く |
| ラッパーの引数に `git` という語がある | `sudo -u git git -C <外部> commit` | ユーザー名の `git` を git として読み、その後ろに `-C` を見つけられないので、コミット先を判定できないとして止める。ユーザーを uid で指定する（`sudo -u '#<uid>'`） |
| git のパスを調べる `command -v` | `command -v git commit` | `command` をラッパーとして読み飛ばし、後ろを commit と判定する。`command -v git` だけを書く |
| `jq` と `python3` が無い環境で、ラッパーの後ろに語が無い | Hook の入力が `{"tool_input":{"command":"timeout 60","input":"x git commit"}}` | 生の JSON でラッパーの後ろの語を読み飛ばすときに、`command` の値の終わりを越え、別のフィールドの `git commit` を読む。`jq` か `python3` を入れる |

止めすぎる形も、見逃すより止める側を選ぶ方針（上の運用上の注意と、下の「Claude Code — PreToolUse」の最後の段落）に従って残す。
止められた呼び出しは、表の書き方に直して実行する。

##### 判定にかかる時間

`git` と `commit` の語を含む呼び出しで、`jq` か `python3` でコマンド行を取り出せるときは、チェックはコマンドの文字列全体を bash の照合で読み、引用の範囲を決める。
読む時間は、コマンドの長さと、引用のエスケープ（`\"`）・置換（`$(...)`）の数につれて増える。
`jq` も `python3` も無いときは、生の JSON の照合だけで判定するので、長い本文でも時間はかからない。

ある環境で、`jq` と `timeout` コマンドがある状態で測ると、判定にかかった時間は次のとおりだった。
結果の列は、デフォルトの締め切り（8 秒）のときの終了コードである。

| コマンド | 宛先 | 判定にかかった時間 | 結果 |
| --- | --- | --- | --- |
| 前の代入に置換を 100 個含む | 外部 | 約 0.7 秒 | 通す（exit 0） |
| 前の代入に置換を 300 個含む | 外部 | 約 2 秒 | 通す（exit 0） |
| `-m` の引用が 100KB で、エスケープを含まない | 外部 | 約 4 秒 | 通す（exit 0） |
| `-m` の引用が 100KB で、`\"` を多く含む | 外部 | 1 分以上 | 通す（exit 0） |
| `-m` の引用が 40KB で、`\"` を多く含む | 外部 | 約 12 秒 | 締め切りを過ぎても、判定を終えた時点で通す（exit 0） |
| `-m` の引用が 40KB で、`\"` を多く含む | プロジェクト | 約 12 秒 | センチネルが無くても止める（exit 2） |

判定にかかった時間は、下の「チェックの締め切りとフックの timeout」の締め切り（`precommit_deadline_seconds`）に含まれる。
そのため、`timeout` コマンドがある環境では、エスケープを含む長い本文だけで、プロジェクト宛ての commit が締め切りを過ぎる。
このとき、チェックは「lifecycle 検査がチェックの締め切り…までに終わりませんでした」と出して止める。
`timeout` コマンドが無い環境では、lifecycle の検査を締め切りで区切らないので、センチネルが無ければ判定を終えた時点で通す（同じ 40KB で exit 0）。
外部宛ての commit は、`jq` か `python3` でコマンド行を取り出せるときだけ、判定を終えた時点で通す。どちらも無いときは、外部宛ての判定をせずに止める（上の運用上の注意）。
どの場合も、フックの timeout より長くかかると、チェックは打ち切られ、commit は止められずに通る。

stderr の案内のとおり、`precommit_deadline_seconds` を延ばせば、締め切りで止められた commit は通る。
ただし、長い本文の判定は commit のたびに同じ時間がかかり、フックの timeout も同じだけ延ばすことになる。
そのため、大きな本文はコマンドの中に書かない。
commit message はファイルに書いて `git commit -F <file>` で渡し、`git commit` を本文に含む手順書はファイルを編集するツールで書く。

##### チェックの締め切りとフックの timeout

フックが timeout で打ち切られると、チェックは commit を止められない。

- Claude Code は、timeout に達した command hook を、止めたものとして扱わない。
  [Claude Code Hooks reference](https://code.claude.com/docs/en/hooks) には、次のようにある。
  "A timed-out `command`, `http`, or `mcp_tool` hook doesn't block the tool call. The call continues through the normal permission flow"
- Copilot も、timeout のときだけ通す（[GitHub Copilot Hooks reference](https://docs.github.com/en/copilot/reference/hooks-reference)）。
- Antigravity CLI が timeout に達した Hook を通すか止めるかは、確かめていない。止められないものとして扱う。
- exit 2 で止めるはずの commit が、チェックが遅いとき（transcript が大きい長いセッション）ほど通り抜ける。

そのためチェックは、lifecycle の検査、自分のセッションの分の走査、他のセッションの分の走査を、開始からの経過時間で 1 つの締め切りに収める。

- 自分のセッションの分までで締め切りに当たったら、判定できないものとして止める（exit 2）。他のセッションの分は、打ち切ったことを出力して残す（もともと止めない処理である）。
- 締め切りのデフォルトは 8 秒で、kaizen の設定ファイルの `precommit_deadline_seconds`（2〜3600 の整数）で変えられる。
  マシンの速さとリポジトリの大きさで決まる値なので、全員に同じ値ならリポジトリの `kaizen.jsonc` に、自分だけの値なら `kaizen.local.jsonc` か人ごとの `kaizen.jsonc` に書く（`references/config-files.md`）。
  不正な値を書くと、デフォルトの値で判定せずにコミットを止める。

フックに timeout を付けるなら、締め切りより十分に長くする（目安は締め切りに 10 秒以上を足した値で、デフォルトの 8 秒なら 20 秒以上）。

- 締め切りの後にも、checkpoint の記録・センチネルの一覧・案内の出力が少し残るためである。締め切りを延ばしたら、timeout も同じだけ延ばす。
- 締め切りが短すぎると、走査が終わらず、自分のセッションの分で毎回止まる（通り抜けはしない）。
- `timeout` コマンドの無い環境では走査をせず、自分のセッションの分を止める。そのため、締め切りで区切れないのは lifecycle の検査 1 つだけになる。

各エージェントの PreToolUse（Bash ツールの実行前）に登録する。

##### Claude Code — PreToolUse (`.claude/settings.json`)

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash",
        "hooks": [
          {
            "type": "command",
            "command": "bash <KAIZEN_SCRIPTS_DIR>/kaizen-precommit-gate.sh"
          }
        ]
      }
    ]
  }
}
```

この例は `timeout` を持たないので、Claude Code のデフォルト（600 秒）になる。ほかのフックに合わせて `timeout` を付けるなら、上の「チェックの締め切りとフックの timeout」に従って、締め切りより十分に長くする（短いと、打ち切られた commit が警告なしに通り抜ける）。

handler に `if`（permission rule の形でツールの呼び出しを絞るフィールド）を付けない。スクリプトが止める形の `git commit` でも、`if` で絞るとスクリプトが起動しないためである。
Claude Code 2.1.302 で、使い捨てのリポジトリに Hook を置いて測った。

- `"if": "Bash(git commit *)"` は、`git -C <dir> commit` と heredoc の中の `git commit` で起動しない
- `"if": "Bash(git *)"` も、heredoc の中の `git commit` で起動しない

スクリプトはこの 2 つの形を止める（`git -C <dir> commit` は、`<dir>` がプロジェクトの中を指すときだけ止め、外を指すときは通す）。`bash -c "git commit …"` の中は引用の内側として読むので、`if` の有無に関わらず止めない。
代わりに、すべての Bash の呼び出しでスクリプトが起動する。事前の絞り込みで終わるのは、この節（4-2）の最初の箇条に書いた条件の呼び出しだけである。
スクリプトは、ラッパー（`timeout`・`time`・`nice`・`nohup`・`stdbuf`・`command`・`builtin`・`sudo`・`env`・`xargs`・`exec`）の後ろの `git commit` と、パスを付けた git（`/usr/bin/git commit`）も commit と判定して止める。
ラッパーの後ろの語は、値を取るオプションかどうかを区別せずに読み飛ばす。そのため、引数に `git commit` と書いただけの呼び出し（`timeout 5 echo git commit`）も止める。読み飛ばすのは同じコマンドの中の語だけで、区切り（`;`・`&`・`|`・改行）は越えない。
置換を含む引数（`sudo -u "$(id -un)"`・`env ${ true; }`）は 1 つの語として読み飛ばし、置換の中の `git commit` は別のコマンドとして判定する。
ラッパーが作業ディレクトリを変える形（`env -C <dir>`・`sudo -D <dir>`）で `git -C` に相対パスを渡すと、`cd` と同じく判定できないとして止める。
スクリプトは、引用の範囲を確定できない呼び出しでは、引用を外さずに元の文字列で判定する。確定できない入力には、`<<` の 2 文字があるもの（heredoc・here-string のほか、`$((1<<2))` や引用の中の `<<` も含む）、コマンド置換の中に `case … in` の構文があるもの、引用やコマンド置換（`$(`・バッククォート）が閉じていないもの、末尾が `\` のものなどがある。
`jq` も `python3` も無い環境でも、Hook の入力の生の JSON を、引用を外さずに判定する。
どちらの場合も、git を実行しない呼び出しで、引用の中の区切り（改行・`;`・`&`・`|` など）の後ろの `git commit` を commit として読む。そのため、`cat > f <<'EOF'` で本文の行頭に `git commit` がある手順書を書く呼び出しも、未抽出のセンチネルがあれば止める。
未抽出のセンチネルを置いて Hook の入力を渡して測ると、スクリプトはこの呼び出しを止め（exit 2）、本文に `git commit` が無ければ通す（exit 0）。
`if: Bash(git commit *)` を付けるとこの呼び出しではスクリプトが起動しないので、この誤検知は `if` を外すと新たに起きる。
`if` を付けるかは、取りこぼしたときの費用と、誤検知したときの費用を比べて決める。
取りこぼしたコミットの学びは、同じセッションで後にチェックが止めるコミットがあれば、その前に抽出される。そうしたコミットが後に無ければ、取りこぼしたコミットの学びは抽出されないまま残る。
heredoc の本文の誤検知でチェックが止めるのは、主に未抽出のセンチネルがあるときである。エージェントは、学びを抽出すれば同じコマンドをもう一度実行できる。後にコミットするなら、この抽出はどのみち要る。
そのほかの止まり方と避け方は、上の運用上の注意と「判定にかかる時間」にある。
誤検知の費用は、学びが抽出されないまま残る取りこぼしより小さいので、`if` を付けず、見逃すより止めて抽出を促す側を選ぶ。
heredoc の本文を読み飛ばす処理をスクリプトに足せば誤検知は減るが、引用や入れ子の形ごとに判定の分岐が増えるので足さない。

##### Codex — PreToolUse (`.codex/hooks.json`)

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash",
        "hooks": [
          {
            "type": "command",
            "command": "bash <KAIZEN_SCRIPTS_DIR>/kaizen-precommit-gate.sh"
          }
        ]
      }
    ]
  }
}
```

##### Antigravity CLI — PreToolUse (`.agents/hooks.json`)

```json
{
  "kaizen": {
    "PreToolUse": [
      {
        "matcher": "run_command",
        "hooks": [
          {
            "type": "command",
            "command": "bash <KAIZEN_SCRIPTS_DIR>/agy-hook-adapter.sh PreToolUse -- bash <KAIZEN_SCRIPTS_DIR>/kaizen-precommit-gate.sh -agy"
          }
        ]
      }
    ]
  }
}
```

> - matcher は `run_command` に絞る。変換の処理は、入力を変換できないと matcher に当たる呼び出しを止めるので、広げるとコマンド以外のツールも止める。
> - 第 1 引数の `-agy` は必須である（上の Antigravity CLI の項目）。
> - `agy` は Hook の終了コードを見ないので、チェックの警告（exit 1 と stderr）は `agy` のエージェントに届かない。止める（exit 2）動作は、変換の処理が deny にするので機能する。
>   警告を見るには、Copilot と同じく `kaizen-status-check.sh` を lefthook や CI からも実行する。
> - 変換の処理が `transcriptPath` を `transcript_path` に入れるので、候補が 0 件のときに通す動作も使える。
> - 包むコマンドのパスを書き間違えると、変換の処理は止めずに通すので、チェックが働かないまま commit できる。登録した後に、未抽出のセンチネルがある状態の `git commit` が止まることを `agy -p` で確かめる。

##### GitHub Copilot — preToolUse (`.github/hooks/kaizen-session.json`)

```json
{
  "version": 1,
  "hooks": {
    "preToolUse": [
      {
        "type": "command",
        "matcher": "bash",
        "bash": "bash <KAIZEN_SCRIPTS_DIR>/kaizen-precommit-gate.sh -copilot",
        "cwd": ".",
        "timeoutSec": 20
      }
    ]
  }
}
```

> - Copilot の `preToolUse` は止められるが、stderr や理由をエージェントのコンテキストに渡せるかは、ドキュメントからは分からない。
>   少なくともコミットは止められるので、エージェントは失敗に反応して `kaizen --current` を実行できる。
> - 第 1 引数の `-copilot` は必須である。Copilot は timeout 以外の 0 以外をすべて拒否するので、これが無いと「他のセッションのセンチネルが残っている」だけの警告（exit 1）でも commit が拒否される。
> - Copilot の matcher はツールの名前までで、コマンドの文字列では絞れないので、スクリプトの中の事前の絞り込みを使う。
> - `timeoutSec` は、チェックの締め切りより十分に長くする。デフォルトの締め切り 8 秒に、締め切りの後に残る処理の余裕を足して 20 秒にしてある（上の「チェックの締め切りとフックの timeout」）。
>   `precommit_deadline_seconds` で締め切りを延ばしたら、`timeoutSec` も同じだけ延ばす。
> - Copilot の `preToolUse` は timeout のときだけ通し、ほかの 0 以外は拒否する（[GitHub Copilot Hooks reference](https://docs.github.com/en/copilot/reference/hooks-reference)）。
>   短すぎる `timeoutSec` は、チェックを警告なしに通り抜けさせるので、止める動作が機能しなくなる。
> - 今の camelCase の `preToolUse` の payload は `toolArgs` を渡すが、`transcriptPath` を渡さない。そのため、commit でない呼び出しの速い絞り込みと commit の判定は機能するが、候補 0 件のときに通す動作は使わず、`kaizen --current` を促して止める動作になる。
> - 挙動は [GitHub Copilot Hooks reference](https://docs.github.com/en/copilot/reference/hooks-reference) で確かめる。

#### 4-3. セッション開始時の参照を注入するフック（過去の学びをコンテキストに渡す）

セッションの開始時に、`.kaizen/` の未適用（`status: pending`）の学びの要約を stdout に出し、エージェントのコンテキストに参照データとして渡す。
`AGENTS.md` に文章で指示するより確実に、`.kaizen/` を参照させられる（KEDB 照合の起点）。

- これは「kaizen を実行せよ」という行動のリマインダーではなく、過去の学びの中身そのものを渡すものである。この点が echo のリマインダーと違う（末尾の「使わない方式」参照）。
- 判定は同梱のスクリプト（`kaizen-context-inject.sh`）が行う。pending の学びがあるときだけ要約を出し、無ければ何も出さずに exit 0 で終える。
- このスクリプトは、要約を出すのに加えて、自分のセッションの抽出完了マーカー `.kaizen/.extract-done.<session key>` を消す役割も持つ。
  セッションの開始が、そのセッションのマーカーが無効になる時点である。これで、checkpoint を記録できずにマーカーでチェックを解除したセッションでも、新しいセッションでは再びコミット前のチェックが機能する。
- 他のセッションのマーカーは消さない。消すと、まだ動いている別のセッションが、抽出済みの活動で再び止められる。
- ただし、stdin の `source` が `compact`（自動の圧縮。同じセッションの続き）のときは、マーカーを残す。source を取り出せない場合は、消す側（止める場面が増える安全側）として扱う。
- 書き込めないツリー（エージェントの sandbox が元のツリーへの書き込みを許さないなど）のマーカーは消せずに残る。そのときは、自分のツリーに `.kaizen/.extract-done.<session key>.expired` を書く。
  コミット前のチェックは、どれかのツリーの `.expired` より新しくないマーカーを使わない。`kaizen-extract-done.sh` は、マーカーを書いた後に `.expired` を消す。

このフックは、追跡しているファイルを書き換えない（読み取りと、マーカーの削除と、`.gitignore` で除く `.expired` の記録だけ）。
注入が大きくならないように古い pending を忘却する処理は、`kaizen-extract-done.sh`（抽出の完了時）が受け持つ。リポジトリを変えるつもりのない調査だけのセッションで、作業ツリーに変更を残さないためである。詳細は下の「忘却の自動実行」にある。

> 注入されるかについての但し書き（PreToolUse のチェックの stderr の注入と同じ）:
>
> - Claude Code の `SessionStart` は、stdout をコンテキストに注入する。
> - Codex は、plain text の stdout を extra developer context として追加する（[Codex Hooks — SessionStart](https://learn.chatgpt.com/docs/hooks#sessionstart)）。
> - Copilot のセッション開始のフックは、stdout をコンテキストに注入できるかがドキュメントからは分からない。注入されれば役に立ち、されなくても害は無い、という扱いにする。
> - Antigravity CLI は、変換の処理が stdout を `injectSteps` の `systemMessage` にして渡す。`agy` 1.5.27 の `agy -p` で、エージェントに届くことを確かめた。

##### Claude Code — SessionStart (`.claude/settings.json`)

```json
{
  "hooks": {
    "SessionStart": [
      {
        "matcher": "",
        "hooks": [
          {
            "type": "command",
            "command": "bash <KAIZEN_SCRIPTS_DIR>/kaizen-context-inject.sh"
          }
        ]
      }
    ]
  }
}
```

##### Codex — SessionStart (`.codex/hooks.json`)

```json
{
  "hooks": {
    "SessionStart": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "bash <KAIZEN_SCRIPTS_DIR>/kaizen-context-inject.sh"
          }
        ]
      }
    ]
  }
}
```

詳細な形式は [Codex Hooks ドキュメント](https://learn.chatgpt.com/docs/hooks) を参照する。

##### Antigravity CLI — SessionStart (`.agents/hooks.json`)

変換の処理は、入力の `source` を `startup` にして渡す。そのため、セッションの開始のたびに、自分のセッションの抽出完了マーカーを消す。

```json
{
  "kaizen": {
    "SessionStart": [
      {
        "type": "command",
        "command": "bash <KAIZEN_SCRIPTS_DIR>/agy-hook-adapter.sh SessionStart -- bash <KAIZEN_SCRIPTS_DIR>/kaizen-context-inject.sh"
      }
    ]
  }
}
```

##### GitHub Copilot — sessionStart (`.github/hooks/kaizen-session.json`)

```json
{
  "version": 1,
  "hooks": {
    "sessionStart": [
      {
        "type": "command",
        "bash": "bash <KAIZEN_SCRIPTS_DIR>/kaizen-context-inject.sh",
        "cwd": ".",
        "timeoutSec": 5
      }
    ]
  }
}
```

詳細な形式は [GitHub Copilot Hooks reference](https://docs.github.com/en/copilot/reference/hooks-reference) を参照する。

#### 4-4. Codex の Hook 定義をレビューして信頼する

Codex の managed でない command Hook は、定義を設定ファイルに足しただけでは実行されない。
Codex CLI で `/hooks` を開き、`.codex/hooks.json` の参照元と、Stop / PreToolUse / SessionStart の各 command が意図した定義であることを確かめて、信頼する。
信頼されるまで Codex は対象の Hook を飛ばすので、このレビューまでを初回のセットアップの完了条件にする。

信頼は、Hook の定義の今のハッシュに対して記録される。command や matcher などの定義を変えた場合は、新しい定義としてレビュー待ちに戻るので、変えた後も `/hooks` でレビューし直して信頼する。
`--dangerously-bypass-hook-trust` は、事前に Hook を検査した一時的な自動化のためのもので、プロジェクトの恒久的なセットアップを済ませる代わりには使わない。

詳細は [Codex Hooks ドキュメント「Review and trust hooks」](https://learn.chatgpt.com/docs/hooks#review-and-trust-hooks) を参照する。

#### 4-5. 忘却の自動実行（Hook の設定は不要）

`kaizen-extract-done.sh`（抽出の完了時にエージェントが呼ぶ）は、センチネルを解消した後に `kaizen-forget.sh --auto` を実行する。
適用されないまま閾値の日数が過ぎ、優先度も上がらなかった pending を、`status: forgotten` にする。以後、その学びは SessionStart の注入に載らない。

Hook を新たに設定する必要はない。4-1〜4-3 の 3 つの Hook はそのままでよく、既存のインストールでもスクリプトを更新すれば有効になる。
忘却はファイルを動かさず、frontmatter の `status` を 1 行書き換えるだけで、忘却したノートは stderr に一覧で出る。

起動する位置をここにするのは、書き込むタイミングを「リポジトリを変える意思が確定した時点」にそろえるためである。

- SessionStart に置くと、リポジトリを変えるつもりのない調査だけのセッションでも、追跡しているファイルが書き換わる。
  その差分はステージされないまま残り、clean を確かめる工程（`git-worktree` の後片付け、`issue-batch` の収束）を止める。
- 抽出の完了時なら、呼び出し側はこの後に `.kaizen/` を stage して commit を実行し直すので、忘却の差分も新しいノートと同じ commit に入る。

判定の条件と呼び戻しの手順は、`references/housekeeping.md`「忘却」で定義する。閾値は、リポジトリの `.config/skills/shoji9x9/kaizen.jsonc` で変えられる（リポジトリの層だけに置けるキー）。

```jsonc
{
  // 自動忘却の有効・無効。既定 true。
  "forget_auto": true,
  // 記録からこの日数が過ぎた pending を候補にする。既定 30。
  "forget_after_days": 30,
  // この優先度までを候補にする（low | medium | high）。既定 medium。
  "forget_max_priority": "medium"
}
```

### 5. `.gitignore` に制御ファイルを追加する

kaizen の Hook（タスク終了時のセンチネルの記録・抽出完了マーカーの記録）は、`.kaizen/` の直下に一時的な制御ファイルを作る。これらはコミットの対象ではないので、プロジェクトの `.gitignore` に次を足す（すでにあれば何もしない）。

```gitignore
# kaizen の制御ファイル（Hook / 抽出完了時に作成する一時ファイル）
# ルートだけでなく、万一サブディレクトリに迷子で作られた場合も除外する（二重の防御）。
**/.kaizen/.pending-extract*
**/.kaizen/.extract-done*
**/.kaizen/.extract-checkpoint*
```

- `.kaizen/` ディレクトリそのものはコミットの対象で（学びの共有と履歴の追跡のため。`references/apply.md`「`.kaizen/` の Git 管理」参照）、除くのはこの 3 種類の制御ファイルだけである。
- kaizen の設定は `.kaizen/` に置かない（`.config/skills/shoji9x9/kaizen.jsonc`。`references/config-files.md`）。リポジトリの `kaizen.jsonc` は除かずにコミットし、自分だけの `kaizen.local.jsonc` は gitignore する。
- すでにこの 3 行を入れてあるプロジェクトは、追記しなくてよい。

`.extract-checkpoint.<session key>` は 5 行（と任意の 6 行目）で、セッションをまたいで差分の走査を成り立たせる。1 行目が処理した transcript のパス、2 行目がバイト位置、3 行目が見分けたエージェント（空でもよい）、4 行目が処理した行数、5 行目が transcript の先頭の指紋（`<バイト数>:<cksum の CRC>`。バイト位置より先は含めない）である。
6 行目は、書き込めないツリーに残ったセンチネルを覆う印 `supersedes-sentinel` で、センチネルを消せなかったときだけ書く（「4-2. コミット前の PreToolUse のチェック（自動で実行する主な手段）」）。

- 走査ツールは、1 行目のパスが今の transcript と違っても、ファイル名（session id）が同じなら同じセッションの処理位置として扱う。
  Claude Code では、worktree へ移った後に、同じセッションの transcript が別のディレクトリへ移ることがあるからである。
  session key の無い古い名前（`.extract-checkpoint`）は、セッションを見分けられないので、パスが同じときだけ使う
- 5 行目の指紋があれば、走査ツールは今の transcript の同じ範囲の指紋と一致するときだけ処理位置を引き継ぎ、一致しなければ先頭から走査する。
  ファイル名が同じでも中身の違うファイルを、同じ transcript の続きとして読まないためである。5 行目の無い古い処理位置は、上の照合だけで決める
- session 単位のファイルにするのは、同じプロジェクトで同じエージェントのセッションを 2 つ動かしたときに、走査の位置を上書きし合わないためである（session key を取れない環境では、1 つのファイルで機能を減らして動く）。
- コミット前のチェックが他のセッションの分の走査の結果を残す `.extract-checkpoint.<session key>.foreign-scan`（前の「止めるのは自分のセッションのセンチネルだけ」）も、同じパターンで除かれる。
- SessionStart が消せなかったマーカーを無効にする `.extract-done.<session key>.expired`（「4-3. セッション開始時の参照を注入するフック（過去の学びをコンテキストに渡す）」）も、同じパターンで除かれる。
- 2 行目と 4 行目は、走査ツールが実際に検査し終えた終わりの位置（`kaizen-candidate-scan.sh` が、検証したうえで 0 件のときに出す `scanned-bytes` / `scanned-lines`）を記録する。
  記録する側で `wc -c` を測り直すと、走査から記録までの間に追記されたレコードを、検査しないまま処理済みにしてしまう（通してしまう）。走査した位置を受け取れないときは止める。
- 3 行目は、前回の走査の後にレコードが 1 件も増えていないときに使う。レコードが無いとエージェントを判定できず、どのセンチネルを消せばよいかが分からなくなるので、確定した値を持ち越して、検証したうえで 0 件と判定する。
  3 行目を持たない古い checkpoint は判定できないので、止める。
- 4 行目は、候補の根拠を絶対行番号で出すときの起点である。これが無いと処理済みの部分を毎回読み直すことになるので、走査の量を差分に比例させるために記録する（4 行目の無い古い checkpoint では、数え直す）。

### 6. `multiagent-setup` スキルとの依存関係

`references/apply.md` の学びを適用する手順では、`multiagent-setup` スキルを使う。インストールしていなければ、先にインストールするようユーザーに案内する。

```bash
gh skill install shoji9x9/skills multiagent-setup --agent <利用するエージェント>
```

`--agent` には `claude-code`・`codex`・`github-copilot`・`antigravity` などを指定する（`gh skill install --help` の一覧に従う）。

### 7. 定期実行（任意・GitHub Actions）

pending の学びは、コミット前のチェックが抽出を促す一方で、適用されるきっかけが無い。
閾値に達すれば自動の忘却が対象にするが、忘却は「適用せずに終わりにする」決着なので、適用する機会そのものを作るために、週に 1 回棚卸しする。
同じ Issue に、適用した学びの効果を測り直した候補の表も載せる（`references/housekeeping.md`「適用した学びの効果の測り直し」）。

リモートが無い（`git remote` の出力が空の）リポジトリでは、GitHub Actions も Issue も使えないので、この定期実行を設定しない。
代わりに、週に 1 回、`/kaizen apply` で pending の学びを適用し、`/kaizen forget --list` で適用されないまま古くなった学びを確かめるよう、利用者に案内する。
GitHub 以外のリモート（GitLab など）を持つリポジトリは、この読み替えの対象外である。

前提として、kaizen スキル本体がリポジトリにコミットされている必要がある。

- ワークフローは、checkout した作業ツリーの中だけを探し（`.claude/` / `.agents/` / `.github/` の下の各 `skills/kaizen/scripts/`）、見つからなければ意図して `exit 1` する。
- `~/.claude/skills/kaizen` や `SKILL.md` に挙げた Antigravity のユーザーレベルの配置先にだけ入れている場合、ランナーにはそれが無い。
  対象は `~/.gemini/config/skills/kaizen`・`~/.gemini/antigravity-cli/skills/kaizen`・`~/.gemini/skills/kaizen`・`~/.gemini/antigravity/skills/kaizen` である。
  先にリポジトリのスコープにインストールしてコミットする（そうしないと、毎週の run が失敗し続ける）。

同梱のテンプレート `assets/kaizen-schedule.yml` を、リポジトリの `.github/workflows/` にコピーする。

```bash
# <スキル> はコピー元のインストール先（ユーザースコープからコピーしてもよい）。
mkdir -p .github/workflows
cp <スキル>/assets/kaizen-schedule.yml .github/workflows/kaizen-schedule.yml

# コピー後、スクリプト本体がリポジトリ内に在ることを確かめる。探索先はワークフローと同じ順。
# `ls -d A B C` は使わない。1 つでも欠けると非 0 で終わるため、正常な単一エージェント
# インストールでも必ず誤警告する（実測: 3 つ中 1 つ在る状態で exit 2）。
# **一致 0 件を成功に倒さない**。この検査が存在する理由そのものの状態（どこにも無い）を
# 無出力・exit 0 で通すと、毎週 run が赤くなる構成を「確認済み」と読んでコミットしてしまう。
# **ワークフローと同じく 2 本が揃っていることを見る**。レポート（`kaizen-schedule-report.sh`）と
# 追跡 Issue の照会（`tracking-issue-lib.sh`）で、片方だけ在るディレクトリは古い
# インストール。ここで片方しか見ないと、この検査は緑なのに毎週の run が探索で落ちる。
found=""
for d in .claude/skills/kaizen/scripts .agents/skills/kaizen/scripts \
         .github/skills/kaizen/scripts skills/kaizen/scripts; do
  if [ -r "$d/kaizen-schedule-report.sh" ] && [ -r "$d/tracking-issue-lib.sh" ]; then
    found="$d"
    break
  fi
done
if [ -n "$found" ]; then
  echo "OK: $found"
else
  echo "NG: スキル本体がリポジトリに無い。リポジトリスコープへインストールしてコミットする" >&2
  false
fi
```

コピーしただけでは動かない。定期実行は opt-in で、リポジトリの `.config/skills/shoji9x9/kaizen.jsonc` に `"schedule_enabled": true` を書いて初めて週に 1 回実行される（デフォルトは `false`）。
ワークフローを置いただけ、または配られただけで、入れた覚えのない定期実行が始まらないようにするためである。

キーは、同梱の読み取りの `set` で足す（`references/config-files.md`「書き込みの決まり」。Node.js が要る）。

```bash
# 既存の値は変えない。意図して false で凍結しているリポジトリで上書きすると、警告なしに解除される。
# 既に別の値があれば exit 1 で止まるので、人が読んで決める。
node <KAIZEN_SKILL_DIR>/scripts/skill-config/skill-config.mjs set kaizen schedule_enabled true --layer repo
```

`<KAIZEN_SKILL_DIR>` は kaizen スキルのディレクトリ（`.claude/skills/kaizen` など）である。

書いていないリポジトリでは、run は成功で終わり、step summary に `kaizen.jsonc に "schedule_enabled": true が無い（定期実行は opt-in）` と理由が出る。
設定ファイルに誤り（知らないキー・型の誤り・旧い `.kaizen/config` の残り）があると、設定を読む step が exit 1 で失敗し、後の step は実行されない。

> ワークフローは、設定ファイルを Node.js で読む。GitHub がホストする `ubuntu-latest` のランナーには Node.js が入っている。
> Node.js の無いランナー（self-hosted など）では、設定を読む step の前に `actions/setup-node` を足す。
> 設定は、`review` ジョブの「Resolve settings」と `tracking-issue` ジョブの「Build notify body」の両方が読むので、2 つのジョブに足す。

runner のラベルは、リポジトリ変数 `KAIZEN_SCHEDULE_RUNNER` で選ぶ。変数が無ければ `ubuntu-latest` で動く。
IP allow list を有効にした organization では、標準の runner から接続できないので、固定の IP を持つ larger runner や self-hosted runner のラベルを入れる。
設定は `gh variable set KAIZEN_SCHEDULE_RUNNER --body <ラベル>` で行う。
ワークフローの 2 つのジョブ（`review` と `tracking-issue`）は、どちらもこのラベルで動く。

追跡 Issue を書く step は、`gh` に渡すホスト（`GH_HOST`）を `GITHUB_SERVER_URL` から決める。
runner にはログインの設定が無く、step の env のトークン（`GH_TOKEN`、GitHub Enterprise Server 向けの `GH_ENTERPRISE_TOKEN`）だけがある。
そのため、remote が github.com 以外（GitHub Enterprise の `<tenant>.ghe.com` など）を指すと、ホストを渡さない `gh` はホストを解決できずに失敗する。
github.com では `GH_HOST=github.com` になるだけなので、振る舞いは変わらない。

GitHub Enterprise Server では、`agent` モードのレポートを受け渡せない。
テンプレートが使う `actions/upload-artifact` と `actions/download-artifact` の v4 以降は、GHES で使えないからである。
出典は、各 action の README の「GHES Support」（<https://github.com/actions/upload-artifact#ghes-support>・<https://github.com/actions/download-artifact#ghes-support>）である。
このとき upload のステップは失敗するが、`continue-on-error` なので `review` ジョブは成功で終わり、追跡 Issue には「エージェントのレポートを受け取れませんでした」と書かれる。
GHES では `notify` モードで動かす。`notify` モードは artifact を使わない。

このワークフローは、リポジトリを変えない。pending の一覧（エージェントを使う場合はその分析も）を 1 つの Issue にまとめ、既存の追跡 Issue があれば本文を更新する。pending が 0 件になれば、その Issue を閉じる。

追跡 Issue のタイトルは `kaizen: 未適用の学び (YYYY-MM-DD)` で、実行のたびに更新した日の名前に変える。

- open な 1 つは常に「最後に棚卸しした日」を示し、閉じたものは当時の日付のまま残るので、Issue の一覧で世代を区別できる（決まったタイトルだと、手で閉じるたびに同じ名前の Issue が open と closed に並ぶ）。
- 既存の Issue は、接頭辞 `kaizen: 未適用の学び` に、末尾が空か、半角空白付きの `(YYYY-MM-DD)` が続くものだけを取得する。単純な前方一致だと、「kaizen: 未適用の学びについて相談」のような関係の無い Issue を毎週上書きしてしまう。
- 末尾が空のものも受け付けるのは、日付を入れる前に作った追跡 Issue を引き継いで、名前を変えるためである。
- 既存の Issue は、追跡 Issue を作る主体（`GITHUB_TOKEN` なら `app/github-actions`）が作ったものだけを取得する。公開リポジトリでは誰でも同じタイトルの Issue を立てられるので、タイトルだけで選ぶと、他人の Issue の本文を書き換えたり閉じたりしてしまう。
  追跡 Issue を GitHub App などの別のトークンで作るなら、その主体の login を、追跡 Issue を書く step の env の `TRACKING_ISSUE_AUTHOR` に渡す。
  login は `gh issue list --json author` の `login` の形で書く（App なら `app/<slug>`）。

適用（`/kaizen apply`）は、人が開いたセッションで行う。`references/apply.md` はグループごとにユーザーの承認を求める設計で、承認を無人にすると「適用したことにする」方法ができるからである。

#### 2 つのモード

| mode | 何をするか | 必要なもの |
|------|-----------|-----------|
| `notify`（デフォルト） | pending の一覧表だけを Issue にする | なし（LLM を動かさない） |
| `agent` | エージェントに pending を読ませ、グループ分け・根本原因・適用先の提案までさせて Issue に載せる | 選んだエージェントの資格情報（secret） |

`agent` でも、エージェントは commit も push もしない（checkout は資格情報を残さない）。
エージェントが書き換えられるのは、`review` ジョブの作業ツリーのファイルだけで、ジョブが終わると捨てられる。レポートは、ワークフローが Issue に転記する。

エージェントは、Issue の書き込みの権限を持たないジョブ（`review`。権限は `contents: read` だけ）で動かす。
claude に許す `Write` は書き込む先を限らないので、エージェントは作業ツリーの任意のファイル（後で読み込むスクリプトなど）を書き換えられる。
エージェントへの入力（`.kaizen/` の学びの本文）は commit された文章なので、プロンプトの注入でその書き換えを誘導できる。
そのため、追跡 Issue を書くジョブ（`tracking-issue`）は、同じ commit を checkout し直した作業ツリーのスクリプトだけを読み込む。
エージェントのレポートは artifact で受け取って作業ツリーの外（`RUNNER_TEMP`）に置き、本文に載せる文章として読むだけにする。
配置したワークフローを書き換えるときも、エージェントの step と、秘密情報や書き込みの権限を持つ step を同じジョブに置かない。

#### エージェントの選択

| agent | 実行方法 | 資格情報（secret） | model | effort |
|-------|---------|------------------|-------|--------|
| `claude`（デフォルト） | [`anthropics/claude-code-action`](https://github.com/anthropics/claude-code-action) | `ANTHROPIC_API_KEY` または `CLAUDE_CODE_OAUTH_TOKEN` | `claude_args` の `--model` へ渡す。省くと Opus 5.6（`claude-opus-5-6`） | 対応する入力が無いため無視 |
| `codex` | `schedule_codex_auth` が `api-key` なら [`openai/codex-action`](https://github.com/openai/codex-action)、それ以外は Codex CLI の `codex exec` | `schedule_codex_auth` で選ぶ（下の表） | `model` 入力（CLI は `--model`） | `effort` 入力（CLI は `model_reasoning_effort`） |
| `copilot` | [Copilot CLI をプログラム的に実行](https://docs.github.com/en/copilot/how-tos/copilot-cli/automate-copilot-cli/automate-with-actions) | `COPILOT_GITHUB_TOKEN`（Copilot を使える PAT） | `--model` | 対応する入力が無いため無視 |

`effort` を受け取るのは codex だけである。

codex の資格情報は、`kaizen.jsonc` の `schedule_codex_auth` で選ぶ。資格情報を確かめるステップは、選んだ種類の secret だけを見る。

| `schedule_codex_auth` | 資格情報（secret） | ほかに要る設定 |
|-----------------------|-------------------|---------------|
| `api-key`（デフォルト） | `OPENAI_API_KEY` | なし |
| `access-token` | `CODEX_ACCESS_TOKEN`（ChatGPT Business と Enterprise の [Codex access token](https://learn.chatgpt.com/docs/enterprise/access-tokens)） | なし |
| `bedrock` | `AWS_BEARER_TOKEN_BEDROCK`（[Amazon Bedrock](https://learn.chatgpt.com/docs/amazon-bedrock) の API key） | `schedule_bedrock_region`（`us-east-1` など）。無ければ設定を解決するステップが exit 1 で止まる。`schedule_model` には、同じ文書が挙げる Bedrock のモデル ID を書く（省いたときに Codex がどのモデルを選ぶかは確かめていない） |

- `openai/codex-action` は、`openai-api-key` の入力が空だと起動の途中で失敗する（v1.14 で確かめた）。そのため、`access-token` と `bedrock` では、ワークフローが npm で Codex CLI を入れて `codex exec` を直接実行する。
- API key のときは、codex-action が key を Codex のプロセスに持たせずに中継する。`access-token` と `bedrock` では、secret を環境変数で渡すので、Codex のプロセスが secret を持つ。
  Codex のシェルのコマンドには、permission profile の設定で secret の環境変数を渡さない。
- CLI を直接実行するときも、codex-action と同じ permission profile で動かし、Codex と子のプロセスを no_new_privs で起動する（sudo で権限を上げられない）。
  codex-action は Linux で runner の sudo の権限そのものを外すが、ワークフローは外さない。self-hosted の runner では、その変更がジョブの後も残るからである。
- `bedrock` の接続先（`model_provider = "amazon-bedrock-runtime"`）とリージョンは、ワークフローが codex-home の設定に書く。

- ほかのエージェントに指定した場合は、使わなかったことを stderr に出す（警告なしに無視すると、effort を指定したつもりの run とデフォルトの run を、出力で区別できない）。
- 入力名は、各 action の `action.yml` と、Copilot CLI のプログラム実行リファレンス（`-p` / `--model` / `-s` / `--allow-tool` / `--no-ask-user`）で確かめた。
  リファレンスは <https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-programmatic-reference> にある。
  ワークフローが固定した action のバージョンを上げるときは、入力名を同じ元の情報で確かめ直す。

#### 設定（優先順位のある 3 つの層）

上の層ほど優先する。どの層の値を使ったかは、設定を解決する step（`Resolve settings`）の実行ログ（stderr）に 1 行ずつ出るので、「設定したつもりの値で動いていない」ことを run のログだけで切り分けられる。
プロンプトと Issue の本文を作る step は、設定を読めるかだけを確かめ、どの層の値を使ったかを出さない。

1. `workflow_dispatch` の入力（`mode` / `agent` / `model` / `effort`）。ワークフローが環境変数 `KAIZEN_SCHEDULE_MODE` などで渡す、その 1 回だけの上書きで、手で試すときに使う
2. リポジトリの `kaizen.jsonc` の `schedule_*` キー。リポジトリの意思で、コミットされてレビューを通る（`schedule_*` はリポジトリの層だけに置ける）
3. デフォルトの値。`schedule_enabled: false`（opt-in）/ `schedule_mode: "notify"` / `schedule_agent: "claude"` で、model と effort は「エージェントの選択」の表に従う

```jsonc
{
  "schedule_enabled": true, // 定期実行の有効・無効（**既定 false**。これが無いと実行されない）
  "schedule_mode": "notify", // notify | agent（既定 notify）
  "schedule_agent": "claude", // claude | codex | copilot（既定 claude）
  // "schedule_model": "...",  // 既定値はエージェントの選択を参照
  // "schedule_effort": "...", // codex のみ有効
  // "schedule_codex_auth": "api-key", // codex のみ有効。api-key | access-token | bedrock（既定 api-key）
  // "schedule_bedrock_region": "us-east-1" // schedule_codex_auth が bedrock のときに必須
}
```

不正な値（設定ファイルの値も、`workflow_dispatch` の入力も）は、デフォルトの値で動かずに、設定を読む step を exit 1 で失敗させる。
打ち間違えた設定が、デフォルトの値のまま定期実行を続けさせたり、有効にした証拠になったりしないようにする。

#### 止め方（凍結したプロジェクト・レートリミットに近いとき）

止め方は 2 つあり、どちらかが当てはまれば止まる（一時停止は上書きではなく、追加の安全策である）。

- リポジトリ変数 `KAIZEN_SCHEDULE_SKIP`（`true` / `on` / `1` 等）。コミットを伴わない一時停止で、`gh variable set KAIZEN_SCHEDULE_SKIP --body true` で設定し、`gh variable delete KAIZEN_SCHEDULE_SKIP` で戻す
- `kaizen.jsonc` の `"schedule_enabled": false`（またはキーごと消す）。凍結したプロジェクトなど、止めた状態をリポジトリに残したいときに使う。デフォルトが `false` なので、キーを消すだけでも止まる

`schedule_skip` のような、意味が逆のキーは足していない。`schedule_enabled: false` と並ぶと二重の否定になり、どちらが有効かを読み違える。止めるのは `schedule_enabled` の側にまとめる。

スキップした run は Issue を作らず、理由を step summary に出して成功で終わる（失敗にすると通知が飛び、止めたい状況で邪魔になる）。

#### 取りこぼさないための安全策

「エージェントが動かなかった」と「エージェントが何も見つけなかった」は、放っておくと同じ出力になる。そのため、次の分岐を持たせている。

- 資格情報が無い場合は、エージェントを起動せずに `notify` として動き、Issue に「未設定のため通知のみ」と書く
- pending が 0 件の場合は、`agent` を指定していても `notify` として動く（エージェントに渡す材料が無い）。既存の Issue は閉じる
- エージェントが失敗した、または何も出さなかった場合は、ジョブを失敗させず、Issue に run へのリンク付きでその旨を書く。
  判定は 2 つのステップで行う。まずステップの `outcome` を見て、成功していれば出力ファイルが空でないかを見る。片方だけでは足りない。
  - `copilot` は CLI の stdout がそのままレポートになるので、レート制限などで途中で終わった run の一部の出力も空でなくなる。空でないことだけを見ると、未完成のレポートを完成品として転記する。
  - 逆に空かどうかを見ないと、正常に終わって何も出さなかった run を失敗と区別できない。
  - Issue には、この 2 つが別の文言で出る
- `kaizen-schedule-report.sh` と `tracking-issue-lib.sh` がそろったディレクトリが無い場合だけは、失敗させる。
  材料を作れないまま先へ進むと、空の Issue が「異常なし」として出てしまう。照会のスクリプトが欠けたまま進むと、追跡 Issue を取得できない。
  片方だけのディレクトリは使わない（古いインストールから照会の古いバージョンを読まないようにする）

## 使わない方式

- echo による行動のリマインダー（Stop / sessionEnd / SessionStart）: 「コミットの前に kaizen を実行せよ」のような行動を促す文章は、エージェントの行動を確実には変えられず、見落とされる。とくに Stop / sessionEnd の stdout はセッションの終了後なので、コンテキストに渡らない。
  - 上の「セッション開始時の参照を注入するフック」は別のものである。行動を促すのではなく、過去の学びのデータそのものをコンテキストに渡すので使う。SessionStart は、Stop / sessionEnd と違い、対応するエージェントでは stdout がコンテキストに注入される。
- `AGENTS.md` 等への文章での指示: 守られない確率が高いので、主な起動の手段にはしない。
- lefthook / git の pre-commit: 確実に動くが LLM を動かせないので、結局リマインダーにとどまり、echo と同じ問題になる。抽出と適用はエージェントの仕事なので、コミットを止めてエージェントに返す PreToolUse のチェックを使う。
- スキルの YAML の frontmatter の `hooks`（`SKILL.md`）: kaizen に必要な「常に有効で、すべてのエージェントで動く」を満たせないので、主な起動の手段にはしない。
  - frontmatter の hooks は、そのスキルが有効な間だけ機能し、常に有効にはできない（[Claude Code skills ドキュメント](https://code.claude.com/docs/ja/skills) 参照）。
    kaizen を起動していない通常のセッションのコミットをチェックできず、セッションの開始時の学びの注入も保証されない。
  - Claude Code だけの機能で、Codex / Copilot には無い。このスキルはすべてのエージェントで共通に機能させる必要がある。
  - そのため、スキルのライフサイクルに依存しない `.claude/settings.json` / `.codex/hooks.json` / `.github/hooks/` / `.agents/hooks.json` への設定を使う。
