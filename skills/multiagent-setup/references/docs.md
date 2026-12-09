# ドキュメント戦略ガイド

## 基本方針

AGENTS.md を基本の文書とし、CLAUDE.md と `.github/copilot-instructions.md` で上書きする。
共通の内容は AGENTS.md にまとめ、各エージェントに固有の内容だけをそれぞれのファイルに書く。AGENTS.md の内容を他のファイルに複製しない。

AGENTS.md を持たず、Claude Code だけ（`CLAUDE.md`）か GitHub Copilot だけ（`.github/copilot-instructions.md`）で運用するプロジェクトもある。
その場合は、常に読み込まれるそのドキュメントが「基底ドキュメント」の役割を持つ。以下で AGENTS.md と書いた箇所は、そのプロジェクトの基底ドキュメントと読み替える。

## ファイル別役割

| ファイル | 主な読者 | 役割 |
|---------|---------|------|
| `AGENTS.md` | Codex（メイン）、Claude Code、Antigravity | 全エージェント共通の指示。参照スキル・ルールの一覧 |
| `CLAUDE.md` | Claude Code | Claude Code 固有の上書き・拡張のみ記述 |
| `.github/copilot-instructions.md` | GitHub Copilot | Copilot 固有の上書き・拡張のみ記述 |
| `.agents/AGENTS.md` | Antigravity | `AGENTS.md` が `@<パス>` で取り込む文書を、`@[<見出し>](<パス>)` で取り込み直す。Antigravity 固有の上書き・拡張もここに書く |
| `.agents/GEMINI.md` | Antigravity | `.agents/AGENTS.md` が大きさの上限を超えるときに、取り込みの一部を移す（後述の「Antigravity が読む文書と大きさの上限」） |
| `README.md` | 人間 | プロジェクト概要。エージェント向け指示は含めない |

## AGENTS.md の推奨構成

```markdown
# <プロジェクト名>

## プロジェクト概要

<プロジェクトの目的と概要>

## 技術スタック

<使用技術の一覧>

## ワークフロー

<開発フローや規約>

## コミュニケーション

- 対象読者に馴染みがない可能性のある用語は、必要な場合に使い、初出時に平易な言葉で短く説明する
- 安全かつ妥当な前提で進められる場合は、不要な判断を利用者へ委ねない
- 利用者の判断が必要な場合は、推奨案を先に示し、理由・主な影響・代替案を添える
- 安全性・仕様・権限に関わる必要な確認は省略しない
- 用語を完全に禁止したり、すべての説明を長くしたりしない

## コンポーネント選択基準

<!-- 知識・規約・処理を skill / rule / hook / doc のどれにするかの判断。詳細は multiagent-setup の references/component-selection.md -->
- 追加物は skill（手順）／ rule（特定ファイル群の規約）／ hook（イベント駆動の処理）／ doc（それ以外）に振り分ける
- rule は paths を最小スコープで自動適用（`**/*.ts` 等の広域指定は避け対象ディレクトリまで絞る）
- doc のうち常に必要なものは基底ドキュメントへ集約し、スキル実行時のみ要る詳細は各 SKILL.md / references へ置く

## 参照スキルガイド

<!-- 常に参照させたいスキルをここに列挙 -->
- `<skill-name>`: <スキルの用途>

## 参照ルールガイド

<!-- 常に参照させたいルールをここに列挙 -->
<!-- ルールが存在しない場合はこのセクションを省略してよい -->
- `.agents/rules/<name>.md`: <ルールの適用範囲>
```

応答の方針は上の短い節だけにまとめる。用語集、文章をチェックする Hook、エージェントに固有のファイルへの複製は追加しない。

## 既存の基底ドキュメントへの選択基準の追記

新しいプロジェクトより、基底ドキュメントがすでにある既存のプロジェクトのほうが多い。
ドキュメントの整備・整理・分割・集約をするとき、対象に既存の基底ドキュメントがあり、そこに `## コンポーネント選択基準` の節が無ければ追加する。
基底ドキュメントは `AGENTS.md`、AGENTS.md を使わない構成では `CLAUDE.md` か `.github/copilot-instructions.md` である。既存の他の内容は上書きしない。
こうすると、以後はスキルを明示的に呼ばなくても、常に読み込まれる基底ドキュメントを通して選択基準が当たる。

同じときに、基底ドキュメントに上の `## コミュニケーション` の方針が無ければ、5 項目すべてを追加する。
同じ内容の方針がすでにあれば重複させず、既存の構成と表現に合わせる。

## CLAUDE.md / `.github/copilot-instructions.md` の方針

どちらも AGENTS.md の内容を参照し、差分だけを書く。そのエージェントにしか当てはまらない設定だけを追記する。
固有の設定が何も無ければ、AGENTS.md を参照する行だけで足りる。

```markdown
# <エージェント名> 設定

See AGENTS.md for project overview, tech stack, and workflow.

## <エージェント固有の設定>

<このエージェントにのみ適用するルール・設定>
```

エージェントに固有の設定の例は次のとおりである。

| エージェント | 固有の設定の例 |
|------------|--------------|
| Claude Code | `/skill-creator` などのスキル呼び出し手順、mise コマンド、Claude 固有の CLI 操作 |
| GitHub Copilot | Copilot 拡張の設定、GitHub Copilot Chat スラッシュコマンド、Copilot ワークスペースの挙動 |
| Codex | AGENTS.md がメインのため通常は不要 |

共通の規約や仕様（スキルの形式、コーディング規約、ディレクトリ構造など）は AGENTS.md に書く。
`.github/copilot-instructions.md` に書いた内容が AGENTS.md にもあるときや、Claude Code にも同じように当てはまるときは、その内容は AGENTS.md に移す。

## Antigravity が読む文書と大きさの上限

Antigravity（CLI の `agy` とデスクトップアプリ）は、`AGENTS.md`・`.agents/AGENTS.md`・`.agents/GEMINI.md` を毎回読む（[Antigravity: Rules](https://antigravity.google/docs/rules/)）。

- 1 ファイルを 24,000 バイトまで読み、超えた分は警告なしに切り詰める。`AGENTS.md` はこの上限の中に収める。
- `AGENTS.md` の行頭の `@<パス>`（Claude Code の取り込み）は展開しない。同じ文書を読ませるには、`.agents/AGENTS.md` に `@[<見出し>](<パス>)` の形で書く。パスは `.agents/AGENTS.md` からの相対で書く。
- 取り込んだ文書は、取り込んだ後の大きさで上限を数え、超えた分を警告なしに切り詰める。`.agents/AGENTS.md` が上限を超えるなら、一部の取り込みを `.agents/GEMINI.md` に移す。2 つのファイルは別々に上限を数える。
- 基底ドキュメントと `always_on` の rule は、合わせて約 20,000 トークンの枠を共有する。

## 作成順序

1. `AGENTS.md`: すべてのエージェントに共通の指示を先に決める。
2. `CLAUDE.md`・`.github/copilot-instructions.md`・`.agents/AGENTS.md`: AGENTS.md が決まった後に、差分だけを書く（順序は問わない）。

## 更新手順

すべてのエージェントに共通の変更は、`AGENTS.md` だけを更新する。エージェントに固有の変更は、対応するファイルだけを更新する。
