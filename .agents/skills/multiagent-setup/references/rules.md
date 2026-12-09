# ルールセットアップガイド

## ディレクトリ構造

```text
.agents/rules/<name>.md                          実体
.claude/rules/<name>.md                          Claude Code 用シンボリックリンク
.github/instructions/<name>.instructions.md      GitHub Copilot 用シンボリックリンク
```

Codex は、`AGENTS.md` の「参照ルールガイド」の節を通してルールを参照する。
Antigravity（CLI の `agy` とデスクトップアプリ）は、`.agents/rules/` の直下の実体のファイルを読む。リンクを置く必要は無い。
シンボリックリンクにした rule は読まれず、`.agents/rules/` の下のサブディレクトリのファイルも読まれない。そのため、実体は `.agents/rules/` の直下に置く。

## frontmatter フォーマット

実体のファイルには、Claude Code 用の `paths` と、GitHub Copilot 用の `applyTo` の両方を書く。
Antigravity を対象にするときは、`trigger` と `description` も書く。

```yaml
---
paths:
  - src/**/*.ts
applyTo: "src/**/*.ts"
trigger: model_decision
description: "TypeScript のコードの書き方。対象: src/**/*.ts"
---
```

- `paths`: Claude Code が適用するファイルの glob パターンの配列
- `applyTo`: GitHub Copilot が適用するファイルの glob パターン。
  引用符で囲む。基本はダブルクォートだが、導入先のリポジトリのフォーマッターによってはシングルクォートに変わることがあり、どちらでも有効である。
- すべてのファイルに適用するときは `**` を使う。
  ただし、`**` はどのファイルでも常に守る普遍的な規則に限る（下の「rules 化とスコープの基準」）。
- 複数のパターンを書くとき、`applyTo` はカンマ区切りの 1 つの文字列（例: `"src/**/*.ts,src/**/*.tsx"`）にし、`paths` は配列で 1 行ずつ並べる。
  どちらも、種別だけの広い指定にせず、対象のディレクトリまで絞る。

## rules 化とスコープの基準

- ルールにするかの判断: 特定のファイル群を触るときだけ関係する規約を、ルールにする。
  作業の対象に関わらず常に把握しておく必要がある方針は、ルールではなく基底ドキュメントに置く。
  skill・rule・hook・ドキュメントの振り分けは、`references/component-selection.md` にある。
- paths は最小の範囲で切る。そのルールが実際に当たるべきファイル群だけを対象にする。
  - `**`（すべてのファイル）は、「どのファイルを触っても常に守るべき普遍則」に限る。
  - 言語や領域に固有の規約は、`<領域>/**/*.<ext>` まで絞る（例: `skills/**`、`.github/workflows/**`、`src/**/*.ts`）。
    ファイルの種別だけで広く指定（例: `**/*.ts`）せず、対象のディレクトリまで含めて絞る。
  - paths が広すぎると、関係の無い作業でも常に読み込まれてコンテキストを圧迫し、ルールが読まれなくなる。
- `applyTo` と、`description` の「対象:」（Antigravity 向け。後述）は、`paths` と同じ範囲に揃える（片方だけを広げない）。

## Antigravity に rule を読ませる

Antigravity は、frontmatter の `trigger` で rule を読むときを決める。値は `always_on`・`model_decision`・`glob`・`manual` のどれかである。
`trigger` が無いか値が誤っている rule は、警告なしに読まれない。`paths` と `applyTo` だけを持つ rule も読まれない
（[Antigravity: Rules](https://antigravity.google/docs/rules/)）。

- 特定のファイル群だけに関係する rule は、`trigger: model_decision` にする。Antigravity は、起動時に rule のパスと `description` だけを受け取り、作業に関係すると判断したときに本文を開く。
- `description` は、rule の内容の要約の後に「対象: `<glob>`, `<glob>`」の形で `paths` と同じ対象を書く。Antigravity は `paths` を読まないので、対象を知る方法は `description` だけである。
- `trigger: glob` と `globs` は使わない。`agy` 1.5.26 では、`trigger: glob` の rule は読まれなかった。一致するファイルを読んだとき・編集したとき・`@` で指したときのどれでも同じだった。
- どのファイルを触っても守る普遍則は、`trigger: always_on` にする。本文が毎回読み込まれる。
  `always_on` の rule と基底ドキュメントは、合わせて約 20,000 トークンの枠を共有し、枠を超えると大きいファイルから本文が読まれなくなる。そのため、`always_on` は普遍則に限る。

## 他のスキルの文書を規約として読ませる

他のスキルが持つ規約の文書（`writing-style` の `references/rules.md` など）を、すべてのファイルの作業で読ませたいことがある。
エージェントごとに、読ませる方法が違う。

| エージェント | 読ませる方法 |
| --- | --- |
| Claude Code | 基底ドキュメントに、行頭の `@<パス>` で取り込む行を書く |
| GitHub Copilot | `.github/instructions/<name>.instructions.md` に、文書へのシンボリックリンクを置く。文書に `applyTo` の frontmatter が無ければ、リンクではなく frontmatter を持つ実体のファイルを置く |
| Antigravity | `.agents/AGENTS.md` に、`@[<見出し>](<パス>)` の形で取り込む行を書く。パスは `.agents/AGENTS.md` からの相対で書く |
| Codex | 基底ドキュメントに、文書のパスと「開いて従う」ことを書く |

Antigravity は、`@<パス>` の形の取り込みを展開せず、シンボリックリンクもたどらない。そのため、Claude Code と Copilot の方法では Antigravity に届かない。
`.agents/AGENTS.md` の取り込みを基底ドキュメントと同じ一覧にそろえ、取り込む文書を変えたら両方を直す。
取り込みの一部を `.agents/GEMINI.md` に移したときは、2 つのファイルの取り込みを合わせて、基底ドキュメントと同じ一覧にそろえる。
取り込んだ後の大きさの上限と、超えたときの分け方は、`references/docs.md`「Antigravity が読む文書と大きさの上限」にある。

## ルール作成手順

```bash
# 実体ファイルを作成する（frontmatter + ルール本文。Antigravity は、このファイルを直接読む）
mkdir -p .agents/rules
# .agents/rules/<name>.md を作成する

# Claude Code 用シンボリックリンク
mkdir -p .claude/rules
ln -s ../../.agents/rules/<name>.md .claude/rules/<name>.md

# GitHub Copilot 用シンボリックリンク
mkdir -p .github/instructions
ln -s ../../.agents/rules/<name>.md .github/instructions/<name>.instructions.md
```

常に参照させたいときは、`AGENTS.md` の「参照ルールガイド」の節に追記する。

```markdown
## 参照ルールガイド

- `.agents/rules/<name>.md`: <ルールの適用範囲の説明>
```

## ルール更新手順

`.agents/rules/<name>.md` を編集するだけでよい。2 つのシンボリックリンクを通して、自動で反映される。
`paths` を変えたら、`applyTo` と `description` の「対象:」も同じ範囲に直す。Antigravity は `description` から対象を判断するので、直さないと古い対象のまま rule を読む。

## ルール削除手順

```bash
rm .agents/rules/<name>.md
rm .claude/rules/<name>.md
rm .github/instructions/<name>.instructions.md
```

`AGENTS.md` に参照があるときは、その行も削除する。
