# Hooks セットアップガイド

## エージェント別設定ファイル

| エージェント | 設定ファイル | イベントの例 |
|------------|------------|------------|
| Claude Code | `.claude/settings.json` の `hooks` セクション | SessionStart, PreToolUse, PostToolUse, Stop |
| Codex | `.codex/hooks.json` または `.codex/config.toml` の `[hooks]` テーブル | SessionStart, PreToolUse, PostToolUse, Stop |
| Copilot | `.github/hooks/*.json`（ファイル名は任意）。`.claude/settings.json` の Hook も実行する（後述） | sessionStart, preToolUse, postToolUse, sessionEnd |
| Antigravity | `.agents/hooks.json`。`.claude/settings.json` は読まない（後述） | SessionStart, PreToolUse, PostToolUse, PreInvocation, PostInvocation, Stop |

イベントの一覧、入力の JSON、exit code の意味はエージェントごとに違い、バージョンが上がると増える。
上の列は例なので、使うイベントは各エージェントの公式のリファレンスで確かめる。

- [Claude Code Hooks reference](https://code.claude.com/docs/en/hooks)
- [Codex Hooks](https://learn.chatgpt.com/docs/hooks)
- [GitHub Copilot hooks reference](https://docs.github.com/en/copilot/reference/hooks-reference)
- [Antigravity: Hooks](https://antigravity.google/docs/hooks/)

## Copilot は Claude Code の設定ファイルの Hook も実行する

Copilot CLI は、`.github/hooks/*.json` に加えて、`.claude/settings.json` と `.claude/settings.local.json` の Hook も読んで実行する
（[GitHub Copilot hooks configuration](https://docs.github.com/en/copilot/reference/hooks-configuration)）。
`.claude/settings.json` の Hook だけを止める設定は無い。`disableAllHooks` は、すべての Hook を止める。

そこで、Copilot の Hook は `.github/hooks/` に置き、`.claude/settings.json` の Hook は Copilot から呼ばれても誤った動作をしないように作る。

- `.claude/settings.json` に登録するスクリプトは、Copilot の入力を見分けたら何もせずに exit 0 で終える。Copilot 用の処理は、`.github/hooks/` に登録した側が行う。
  何もせずに終えないと、同じ処理が 2 回行われるうえ、Claude Code 用の終了コードと振る舞いが Copilot に届く。
  Copilot の `preToolUse` は、exit 2 以外の 0 以外をすべて拒否として扱う。Stop は、Copilot では応答が終わるたびに実行される（`agentStop`）。
- `.claude/settings.json` の登録を Copilot が呼んだかは、次の 3 つがすべて成り立つときに判定する。1 つでも欠ければ、これまでどおり処理を続ける。
  Claude Code の呼び出しを Copilot と見誤ると、Claude Code のチェックが何もせずに通り、誤りが外から見えないためである。
  - 入力の最上位に `timestamp` がある。Copilot はイベント名の書き方（`preToolUse`・`PreToolUse`）に関わらず入れる。
    Claude Code の入力の共通の項目には無い（[Claude Code Hooks reference](https://code.claude.com/docs/en/hooks)）。
  - 入力の最上位に `hook_event_name` がある。Copilot は入力の形を設定に書いたイベント名で選び、
    PascalCase（`.claude/settings.json` の形）の登録にだけこの項目を入れる。camelCase（`.github/hooks/` の形）の登録には入れない
    （[GitHub Copilot hooks reference](https://docs.github.com/en/copilot/reference/hooks-reference)）。
    この条件があるので、同じスクリプトを引数を変えずに `.github/hooks/` にも登録できる。そちらからの呼び出しは、判定に当たらずに処理を続ける。
    `.github/hooks/` には camelCase のイベント名で登録する。PascalCase で登録すると、その登録も判定に当たり、何もせずに終わる。
  - 環境変数 `COPILOT_CLI` が空でない。Copilot CLI 1.0.105 が Hook のプロセスに `COPILOT_CLI=1` を渡すことを実測した（公式のリファレンスには記載が無い）。
    `CLAUDE_PROJECT_DIR` の有無では見分けられない。同じ実測で、Copilot も Hook に `CLAUDE_PROJECT_DIR` を渡していた。
    Copilot のシェルから Claude Code を起動すると `COPILOT_CLI` を引き継ぎうるので、入力の条件と組み合わせて判定する。
- Copilot CLI 1.0.105 で、`.claude/settings.json`（PascalCase）と `.github/hooks/`（camelCase）に同じイベントを登録して入力を記録した。
  どちらの登録も 1 回ずつ実行され、`hook_event_name` は PascalCase の側にだけあった。`timestamp` は、PascalCase では ISO 8601 の文字列、camelCase では数値だった。
  Copilot の `Stop` の入力には、Claude Code の `last_assistant_message` が無い。
  Copilot は、信頼済みのフォルダ（Copilot の設定の `trustedFolders`）の外のリポジトリでは、どちらの登録も実行しなかった。
- Copilot だけを使うプロジェクトでも、Hook は `.github/hooks/` に置く。`.claude/settings.json` を読まない Copilot のバージョンでも動くようにするためである。

## Codex の Hook

Codex のプロジェクトの Hook は `.codex/hooks.json`（または `.codex/config.toml` の `[hooks]` テーブル）に置き、追加や変更の後に `/hooks` で信頼する（[Codex Hooks](https://learn.chatgpt.com/docs/hooks)）。

- Codex はプロジェクトの Hook に `CLAUDE_PROJECT_DIR` を渡さない（[openai/codex](https://github.com/openai/codex) の `codex-rs/hooks/src/engine/discovery.rs` で確認）。
  コマンドに `${CLAUDE_PROJECT_DIR:-...}` と書いても、Codex からは常に未設定になり、別のツールから引き継いだ環境変数があれば別のリポジトリを指す。
- コマンド Hook はセッションの作業ディレクトリで起動する（`codex-rs/core/src/hook_runtime.rs`・`codex-rs/hooks/src/events/pre_tool_use.rs`）。
  `PreToolUse` で Bash ツールの呼び出しごとの作業ディレクトリを指定しても、Hook プロセスの作業ディレクトリは変わらない。その値は stdin の JSON の `tool_cwd` にだけ渡される。
  `/cd` で別のディレクトリへ移ると、移った先の設定を読み直す（`codex-rs/tui/src/app/working_directory.rs`）。
- 一方、linked git worktree では、Codex はメインのチェックアウトの `.codex/hooks.json` を読む。
  しかし Hook プロセスは worktree の作業ディレクトリで起動する（`codex-rs/config/src/loader/mod.rs` の `root_checkout_hooks_folder_for_dir`）。
  そのため、コマンドの中で `git rev-parse --show-toplevel` や `.` からスクリプトの場所を決めると、信頼したメインのチェックアウトではなく、worktree 側のブランチのスクリプトを実行する。
- スクリプトの場所は固定の絶対パスで書く。
  リポジトリに共有する `.codex/hooks.json` で絶対パスを書けない場合は、`GIT_DIR`・`GIT_COMMON_DIR`・`GIT_WORK_TREE` と `CDPATH` を外す。
  そのうえで、`git rev-parse --git-common-dir` の親（末尾が `/.git` のときだけ使うメインのチェックアウト）から解決する。解決できないときは `.` に落とさず終了する。

## Antigravity の Hook

Antigravity（CLI の `agy` とデスクトップアプリ）は、`.agents/hooks.json` の Hook だけを実行する。`.claude/settings.json` の Hook は実行しない。
イベント名は Claude Code と同じ PascalCase だが、設定の形・入力・止め方が違う。

- 設定の最上位のキーは、Hook ごとに自分で付ける名前である。名前の下にイベント名を置き、`PreToolUse` と `PostToolUse` には `matcher`（ツール名の正規表現）と `hooks` の配列を、ほかのイベントには `{"type":"command","command":"..."}` の配列を直接書く。

  ```json
  {
    "<Hook の名前>": {
      "PreToolUse": [
        {
          "matcher": "run_command",
          "hooks": [
            {
              "type": "command",
              "command": "s=\"./hooks/scripts/pre-tool.sh\"; if [ -f \"$s\" ]; then bash \"$s\"; else printf '{\"decision\":\"deny\",\"reason\":\"hook script missing: %s\"}\\n' \"$s\"; fi"
            }
          ]
        }
      ]
    }
  }
  ```

- Hook のコマンドは、プロジェクトのルートではなく `hooks.json` のあるディレクトリ（`.agents/`）を作業ディレクトリにして実行される（`agy` 1.5.30 で実測した）。
  `.agents/` の下のスクリプトは `./hooks/...` や `./skills/...`、プロジェクトのルート直下のスクリプトは `../scripts/...` のように、`hooks.json` の位置からの相対パスで書く。実行時の作業ディレクトリから `git rev-parse --show-toplevel` でルートを導かない。
  `agy` 1.5.26 では、スクリプトを見つけられずに Hook が失敗したとき、ツールの呼び出しは止まらずに実行された。`PreToolUse` では上の例のようにスクリプトの存在を確かめ、無ければ stdout の `{"decision":"deny","reason":"..."}` で止める。
- 入力の欄名が違う。ツール名は `toolCall.name`（`run_command`・`read_file` など）、コマンドは `toolCall.args.CommandLine` に入る。Claude Code の `tool_name`・`tool_input` は無い。
- ツールの呼び出しを止めるのは、stdout の `{"decision":"deny","reason":"..."}` だけである。`agy` 1.5.26 では、終了コード 2 と stderr を出しても呼び出しは止まらず、エラーにもならなかった。
- `PostToolUse` の出力は `{}` だけで、エージェントに文を渡せない。`run_command` が 0 以外で終わっても入力の `error` は空で、終了コードは `result` の文（`Command exited with code 2.` など）にだけ入る。
  エージェントに文を渡すときは、`SessionStart`・`PreInvocation` の出力の `injectSteps`（`[{"systemMessage":{"systemMessage":"..."}}]`）を使う。
- `Stop` の入力に最後の応答は無い。読むときは、入力の `transcriptPath` が指す記録を読む。

Claude Code 用に書いた Hook のスクリプトを Antigravity でも使うときは、入力を Claude Code の形に、終了コード 2 と stderr を `decision` の JSON に変換する処理を間に挟む。
挟まずに登録すると、スクリプトはコマンドを取り出せずに終了コード 0 で通り、何も止めない。
登録した後は、止めるべきコマンドで止まることを `agy -p` で実際に確かめる。

## フックスクリプトの配置

- スキルに同梱の Hook（`kaizen`・`git-worktree` など）は、スキルに同梱のスクリプトを、各エージェントの設定ファイルから直接参照する。
  どこから参照するかと手順は、各スキルのセットアップの手順に従う。
  `.agents/hooks/scripts/` には複製しない（複製すると、スキルを更新しても反映されない）。
- プロジェクトに固有の Hook は `.agents/hooks/scripts/` に置き、各エージェントの設定ファイルからそのパスを参照する。
  こうすると、複数のエージェントで同じスクリプトを共有できる。

```text
.agents/hooks/scripts/
  pre-tool.sh         # ツール実行前の共通処理
  session-start.sh    # セッション開始時の共通処理
  ...
```

## 作成手順

```bash
# スクリプトディレクトリを作成する
mkdir -p .agents/hooks/scripts

# スクリプトを作成し実行権限を付与する
chmod +x .agents/hooks/scripts/<script>.sh

# 各エージェントの設定ファイルで .agents/hooks/scripts/<script>.sh を参照する
```

## 削除手順

各エージェントの設定ファイルから該当するフックの設定を削除し、不要になったスクリプトを `.agents/hooks/scripts/` から削除する。
