---
date: 2026-11-14
type: doc
priority: medium
confidence: medium
status: forgotten
applied-to: []
session: claude-code
---

# 変更の無い worktree で調査の報告を返させると worktree が片付けられ、再開したサブエージェントが別の worktree を書き換えた

## 事象

Issue #1019 と #1020 を、`isolation: "worktree"` のサブエージェントに「調査だけを行って報告を返し、決定の後に同じ worktree で実装を続ける」と 2 段階で任せた。
どちらのサブエージェントも、変更の無い worktree で報告を返した。ハーネスは、その時点で 2 つの worktree を片付けた。
SendMessage で再開したサブエージェントの作業ディレクトリは、リポジトリの直下（`main` を checkout した共有のツリー）に戻っていた。
Issue #1020 のサブエージェントは気づいて止まり、新しいサブエージェントに引き継いだ。
Issue #1019 のサブエージェントは同じパスに worktree を作り直して続けたが、起動した `/code-review high --fix` は共有のツリーから未コミットの差分を探した。
レビューは #1020 の worktree を対象に選び、commit の前の 3 ファイル（`run-skill-eval.sh`・`docs/skill-development.md`・`evals/issue-create/README.md`）を書き換えた。
同じセッションで、Issue を起票する sonnet のサブエージェントが、計測の stderr をリポジトリの直下（`probe.err`）に残した。指示に一時ファイルの置き場所を書いていなかった。

## 根本原因

- なぜ別の worktree を書き換えたか: レビューが、作業ディレクトリ（共有のツリー）から未コミットの差分を持つ worktree を探し、対象の指定が無かったので別の作業の worktree を選んだ。
- なぜ作業ディレクトリが共有のツリーだったか: 変更の無い worktree は、サブエージェントが報告を返した時点で片付けられる。再開したサブエージェントは、消えた worktree に戻れない。
- なぜ変更の無い worktree で報告を返させたか: 調査と実装を 2 段階に分ける指示を書くときに、worktree が片付けられる条件（変更が無いこと）を確かめなかった。ツールの説明には「変更が無ければ自動で片付ける」とある。

## 根拠

確信度 medium: 2 つのサブエージェントで同じ片付けが起き、1 つで書き換えが起きた。サブエージェントの報告と `git worktree list` の結果で確かめた。
ハーネスが片付ける条件は、ツールの説明の文と今回の 2 件の観測から読んだもので、ほかの条件は確かめていない。

## 既存の規約

- 扱い: 無い
- 場所: なし
- 照合した範囲: `docs/agent-workflow.md`・`AGENTS.md`・`skills/git-worktree/`・`.kaizen/` を「worktree」「片付け」「サブエージェント」で検索した。
  `git-worktree` の `references/isolation.md` は、セッションを移さないとサブエージェントが呼び出し元の作業ツリーで動くことを書く。報告を返した時点で worktree が片付けられることは書いていない

## 食い違い

- 相手: なし
- 判断: なし

## 提案

worktree に隔離したサブエージェントに途中で報告を返させるときは、報告の前に変更を worktree に残させ、サブエージェントが起動するレビューには対象の worktree の絶対パスを明示させる。

- 調査と実装を 2 段階に分けるなら、調査は worktree を使わないサブエージェントに任せ、実装のサブエージェントを決定の後に新しく起動する
- サブエージェントへの指示には、一時ファイルの置き場所（scratchpad の下の作業ごとのディレクトリ）を毎回書く
- 機構は作らない。片付けはハーネスの挙動で、このリポジトリの Hook からは止められない
