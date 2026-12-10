---
name: multiagent-setup
description: マルチエージェント環境（Claude Code / Codex / GitHub Copilot / Antigravity）向けのスキル・ルール・Hooks・ドキュメントのセットアップに必ず使用すること。スキルの作成・更新・削除、ルールの追加・管理、Hooksの設定、CLAUDE.md・AGENTS.md・.github/copilot-instructions.mdなどのドキュメントの整備・整理・分割・集約、プロジェクトのマルチエージェント初期化で参照する。加えて、知識・規約・処理を新たに追加する、またはドキュメントを整理・再配置するときに、それを skill / rule / hook / ドキュメントのどれに落とすか（rule なら paths を最小スコープに、ドキュメントなら基底ドキュメントか個別かを選ぶ）を判断する場面でも必ず参照する。
argument-hint: "[操作内容（スキル / ルール / Hooks / ドキュメント / 全体）]"
license: MIT
---

# Multiagent Setup

Claude Code・Codex・GitHub Copilot・Antigravity（CLI の `agy` とデスクトップアプリ）の 4 つのエージェントが共有できる、プロジェクトの構成を整えるスキル。

## 前提

- ツール: `gh`（`gh skill` 拡張）、`git`
- 前提スキル: なし（スキルを作った後の評価に `skill-creator` を使えるが、必須ではない）
- MCP: なし
- シェル: bash（POSIX 互換のシェル）。
  コマンドの例（シンボリックリンクの作成など）は bash を前提にしているので、Windows では WSL や Git Bash などの bash の環境で実行する。
- node・pnpm・python などのランタイムは要らない。

## 基本原則

- `.agents/` ディレクトリに実体を置き、各エージェントに固有のディレクトリにはシンボリックリンクを作る。同じファイルを複数の場所に複製しない。
  Antigravity は `.agents/` の実体を直接読み、シンボリックリンクをたどらない。`.agents/` の中にはリンクを置かない。
- 対象はプロジェクトのレベルだけである。ユーザーの設定（`~/.claude/`、`~/.codex/`、`~/.gemini/` など）は対象にしない。
- プロジェクトの `.codex/` は対象に含む。このスキルが `.codex/` に書くのは、Hooks の設定（`.codex/hooks.json` か `.codex/config.toml` の `[hooks]` テーブル）だけである。
  Codex のスキル・ルール・ドキュメントは `.codex/` に置かない。スキルは `.agents/skills/` から読ませる（`references/skills.md`）。
  ルールは、基底ドキュメント（`AGENTS.md` など）の「参照ルールガイド」の節（ルールの一覧）を通して `.agents/rules/` から読ませる（`references/rules.md`）。ドキュメントは基底ドキュメントから読ませる（`references/docs.md`）。

## フロー

### Step 1: コンポーネントの特定

ユーザーのメッセージから、操作の対象を推論する。

| ユーザーの意図 | コンポーネント |
|-------------|-------------|
| スキルを作成 / 追加 / 更新 / 削除 | スキル |
| ルールを作成 / 追加 / 更新 / 削除 | ルール |
| Hooks を設定 / 追加 / 更新 | Hooks |
| ドキュメントを整備 / 整理 / 分割 / 集約 / 再配置 / 初期化 / 作成 | ドキュメント |
| プロジェクトを初期化 / セットアップ | 全コンポーネント |

意図が分からないときや、複数に当たるときは、利用者に確かめる。確かめ方は [`references/user-confirmation.md`](references/user-confirmation.md) に従う。

追加したい知識・規約・処理を、skill・rule・hook・ドキュメントのどれにするか迷うときは、`references/component-selection.md` の基準に従う。

### Step 2: 対象エージェントの確認

プロジェクトの今の状態を確かめる。

```bash
ls -d .agents .claude .github .codex .agents/AGENTS.md .agents/GEMINI.md .agents/hooks.json 2>/dev/null
```

Antigravity は `.agents/` を Codex と共有するので、`.agents/` があるだけでは対象かを決められない。
`.agents/AGENTS.md`・`.agents/GEMINI.md`・`.agents/hooks.json` のどれかがあれば Antigravity を使っているとみなし、どれも無ければ対象かを利用者に確かめる。

対象のエージェントが明示されていないときは、[`references/user-confirmation.md`](references/user-confirmation.md) の手順で利用者に確かめる。

### Step 3: コンポーネントの実行

SKILL.md と同じディレクトリの `references/` にある、対応するコンポーネントのファイルを Read ツールで読み、その手順に従って実行する。

- コンポーネントの選択基準（どのコンポーネントにするか迷うときに最初に読む） → `references/component-selection.md`
- スキルの設定 → `references/skills.md`
- ルールの設定 → `references/rules.md`
- Hooks の設定 → `references/hooks.md`
- ドキュメントの整備 → `references/docs.md`

書いた文書の見出しと本文（`SKILL.md` の `description` を除く）は、書き終えたら `writing-style` スキルの手順で読み直す（スキルが無ければ省く）。

コンポーネントのファイルは、SKILL.md と同じディレクトリの `references/` の下にある。インストール先に応じて、次の場所を順に試す（Antigravity のユーザーレベルの配置先の出典は <https://antigravity.google/docs/skills/> と <https://antigravity.google/docs/customization-discovery/>）。

- `~/.claude/skills/multiagent-setup/references/<file>.md`
- `.claude/skills/multiagent-setup/references/<file>.md`
- `.agents/skills/multiagent-setup/references/<file>.md`
- `~/.gemini/config/skills/multiagent-setup/references/<file>.md`（Antigravity 共通）
- `~/.gemini/antigravity-cli/skills/multiagent-setup/references/<file>.md`（Antigravity CLI）
- `~/.gemini/skills/multiagent-setup/references/<file>.md`（Antigravity CLI）
- `~/.gemini/antigravity/skills/multiagent-setup/references/<file>.md`（Antigravity IDE 互換、`gh skill install --agent antigravity --scope user` の配置先。出典: <https://cli.github.com/manual/gh_skill_install>）

### Step 4: 後処理

- スキルを作った場合: `references/skills.md` の「スキル作成手順」の 5 で、2（スキルが無い状態の結果）と 4（スキルを入れた状態の結果）を利用者に示したかを確かめる。
  示していなければ、手順 2 と 4 を実行して結果を示す。`skill-creator` スキルが使えれば、加えて評価と改善を提案する。
- ドキュメントを整備した場合: `references/docs.md` の指示に従う。

## 利用者への確認

このスキルが利用者に確認するステップ・承認を得るステップ・選んでもらうステップは、すべて [`references/user-confirmation.md`](references/user-confirmation.md) の手順で行う。
確認のツールを使えないエージェントでは、判断の材料と選択肢を本文に出して返事を待ち、返事を受け取る前に、その返事で決まる操作へ進まない。
