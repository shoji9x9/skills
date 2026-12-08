# 週次のセルフ点検の手順

週次のワークフロー `self-review.yml` が起動するエージェントは、この手順に従って点検し、結果を JSON に書く。
決定論的なチェック（textlint・`check-doc-refs.ts`・`check-time-sensitive-prose.ts`・fallow・jscpd）では判定できないものを探す。
運用（資格情報・一時停止・追跡 Issue の読み方）は [`self-review.md`](self-review.md) にある。

## 守ること

- ファイルを読むだけにする。点検の結果のファイル（下の「結果の書き方」）のほかは、作成も変更もしない。
- 使えるのは、ファイルを読む・探すツールと、結果を書くツールだけである。git の履歴とファイルの一覧は、下の「入力」のファイルを読む。
  Issue と PR の状態は確かめられないので、それを根拠にする指摘（「Issue #N が閉じている」など）は書かず、`notes` に回す。
- 1 件の指摘には、確かめた根拠を付ける。根拠は、読んだファイルのパスと行、または検索した語と結果である。推測だけの指摘は書かない。
- 下の「点検の項目」をすべて点検し終えてから、結果を書く。途中で結果を書き、残りの項目を `notes` に「点検していない」と書いて終えない。
- 判断に迷うものは、指摘にせず `notes` に書く。指摘は人が直すかを決める入力なので、誤検知を減らすほうを優先する。
- 指摘は 40 件までにする。超えるときは、直したときの効果が大きいものを残す。
- 次のものは対象にしない。過去の記録（`.kaizen/archive/`・`tests/`）、インストール済みのスキルのコピー（`.agents/skills/<name>/` のうち `skills/<name>/` と同じもの）と `.claude/`、`node_modules/`。

## 入力

作業ディレクトリの次のファイルがあれば読む。無ければ、その入力を使う項目は入力なしで点検し、`notes` にそう書く。
ファイルは最後まで読む。1 回の読み取りで終わらない長さなら、読む位置をずらして続きを読む。

点検の項目の基準になる規約は、点検を始める前に読む。エージェントはリポジトリの `CLAUDE.md` を読み込まない設定で起動するので、規約は文脈に無い。

- `AGENTS.md`
- `skills/writing-style/references/rules.md` と `docs/writing-style.md`（文章の規則）
- `.textlint/word-list.md`（使わない語の一覧）

- `self-review-input/cost-metrics.md`: 費用の指標の追跡 Issue（`check-cost-metrics.yml` が書く）の本文。空の一覧・修正の PR が多いチェック・遅くなったジョブ・セッションの開始時に読み込む文書・Antigravity CLI が読む文書・kaizen の学び・テストと実装の行数の表がある
- `self-review-input/test-lines.md`: テストと実装の行数と、直近 7 日に行数の増えたテストのファイルの表（`self-review.yml` が `scripts/weekly/cost-metrics/test-lines.ts` で、費用の指標に候補が無い週も書く）
- `self-review-input/files.txt`: 点検の対象のファイルの一覧（`git ls-files` と同じ形）
- `self-review-input/commits.txt`: マージを除いた commit の件名（新しい順。1 行に短い SHA・日付・件名）

## 点検の項目

項目ごとに `category` の値を決めてある。値は結果の JSON にそのまま書く。

### 1. 不要物（`unused`）

- どこからも参照・起動されないファイル。JavaScript・TypeScript は fallow が見るので、Markdown・シェル・設定ファイル・fixture を対象にする。
  参照は、ほかのファイルに書かれたパス・ファイル名・`@` の取り込み・ワークフローとスクリプトからの起動で探す
- 期限や前提が過ぎた記述。日付や「現状は」以外の形で時点に依存する記述（前提にしたファイルやツールが無くなっている、など）

### 2. 文書の間の食い違いと重複（`inconsistency`）

- 文書に書いたスクリプト・ファイル・ジョブ・コマンドの名前が、実在するものと合わない
- `README.md` のスキル表と各 `SKILL.md` の `description` の食い違い
- 上位と下位の Tier（`.agents/rules/doc-altitude.md`）で同じ事実を書いた 2 か所の内容の食い違い。食い違ったら上位を正として、下位を指摘する
- 改善を繰り返すうちに増えた、同じ規則の重複と矛盾

### 3. やりすぎな記述（`overdoc`）

- 何もしない指示。書かなくてもモデルが既にそうする指示
- 環境から分かることを、そのまま繰り返した記述（`package.json` のスクリプト・設定ファイル・`--help` の出力）
- そこまで書かなくても守れる記述

### 4. やりすぎなチェック（`overcheck`）

- チェックを足した後に、そのチェックが誤りを捕まえた記録が無い（`commits.txt` の件名・`.kaizen/` の学び・文書から探す）
- チェックが無くてもエージェントが守れる
- 入力の費用の指標（修正の PR が多いチェック・空の一覧）を根拠に使う。廃止するかは人が決めるので、指摘には根拠だけを書く

### 5. 回帰 eval の妥当性（`eval`）

- `evals/*/evals.json` の prompt と assertion が、`.agents/rules/eval-assertion-discrimination.md` の基準を満たすか

### 6. 効果の無い GitHub Actions（`actions`）

- 何も検出しないジョブ、ほかのジョブと同じことを確かめるジョブ。入力の費用の指標（遅くなったジョブ）を根拠に使う

### 7. 分かりにくい語と、文字列リテラルの中の旧称（`wording`）

- 使わない語の一覧（`.textlint/word-list.md`）に無い比喩や造語
- 利用者に表示するメッセージ・テスト名・`evals/*/evals.json` の assertion の中の旧称（今は別の名前になったスキル・ファイル・用語）

### 8. チェックの無い規約（`unenforced`）

文章で書いた規約のうち、機械的に判定できるのに、それを確かめる機構が無いものを挙げる。機構を作るかは、人が `.agents/rules/check-cost-benefit.md` の基準で決める。

- 対象の文書は、`AGENTS.md`・`docs/agent-principles.md`・`docs/agent-workflow.md`・`.agents/rules/*.md`・`docs/tooling.md`・`docs/testing.md` である
- 機械的に判定できる規約は、違反をファイルの内容（パス・ファイル名・決まった字面・JSON や YAML のキー）か、エージェントが実行するコマンドの文字列から決められるものである。
  意味や意図を読まないと違反かどうかを決められない規約（「読み手が補わずに意味を取れるように書く」など）は対象にしない
- 機構は、lint の設定（`oxlint.config.ts`・`.textlint/`・`.markdownlint-cli2.yaml`）と、`scripts/gates/` のチェックである。
  `lefthook.yml`、`.github/workflows/` のジョブ、テストも機構に含める。
  Hook は、設定（`.claude/settings.json`・`.codex/`・`.github/hooks/`・`.agents/hooks.json`）に書かれたスクリプトを機構に含める。
  そのスクリプトは `scripts/hooks/` のほかに、インストール済みのスキル（`.agents/skills/<name>/scripts/`）にもあるので、同じ名前のファイルを `skills/<name>/scripts/` で読む。
  規約の語（コマンド名・ファイル名・決まった字面）でこれらを検索し、規約を確かめるものが見つからないときだけ指摘にする
- チェックを作らずに規約の追記で終えると決めた記録（規約の本文・`docs/tooling.md`「チェックを作らない規約」の表・Issue への参照・`.kaizen/` の学びの判断）があれば、指摘にせず `notes` に書く
- `path` は規約を書いた文書にする。`suggestion` には、機構の種類（lint・Hook・テスト・CI のチェック）を書く
- `evidence` には、規約の行と、検索した語と結果を書く。その規約に当たる `.kaizen/` の学び（再発の記録）があれば、そのパスも書く。
  見つからなければ「`.kaizen/` に当たる学びは無い」と書く

### 9. 守るもののないテストと重複したテスト（`tests`）

`docs/testing.md`「守るもののないテストを書かない」の条件に当たるテストを挙げる。テストを消すかは人が決める。

- 対象は、入力の `self-review-input/test-lines.md` のうち、行数の増えたテストのファイルの表に載ったすべてのファイルである。
  表の上から（増分の大きい順に）点検する。
  ほかの項目を点検する時間を残すために点検しきれなかったファイルは、`notes` に件数と最初のファイルの名前を書く。
  入力が無ければ、この項目は点検せず、`notes` にそう書く
- 挙げるのは、重複したテストと守るもののないテストである。
  重複したテストは、同じ入力の状態と同じ assertion を、ほかのテストが既に確かめているものである。
  守るもののないテストは、assertion が無いか常に成り立つもの、定数の中身だけを確かめるもの、テストの中に書いた実装のコピーだけを呼ぶものである
- `summary` には、テストの名前と、そのテストが守る振る舞いを書く
- `evidence` には、重複したテストなら、同じ振る舞いを確かめる別のテストのファイルと名前を書く。
  守るもののないテストなら、守るものが無いと判断した行を書く
- 同じ振る舞いを確かめる別のテストの名前を示せない重複は、指摘にしない
- 不具合を直したときに足したテスト（名前・コメント・commit の件名が不具合を指すもの）で、同じ入力を確かめるテストがほかに無いものは、指摘にしない
- テストのファイルの名前とテストの名前で `*.mutations.json` を検索し、`expect_failing` から参照されているかを確かめる。
  参照されていれば、`suggestion` に、同じ変異を検出する別のテストの名前へ `expect_failing` を書き換えてから消すと書く（`docs/testing.md` の手順）。
  同じ変異を検出する別のテストを示せなければ、指摘にしない
- `path` はテストのファイルにする

## 結果の書き方

作業ディレクトリの `self-review-report.json` に、次の形の JSON を書く。ほかの形式（Markdown など）にしない。

```json
{
  "findings": [
    {
      "category": "inconsistency",
      "path": "docs/tooling.md",
      "summary": "存在しないスクリプト scripts/tools/x.ts を起動するよう書いている",
      "evidence": "docs/tooling.md:120 に scripts/tools/x.ts とある。self-review-input/files.txt に無い",
      "suggestion": "今の名前 scripts/tools/y.ts に直す"
    }
  ],
  "notes": ["判断に迷ったものや、読めなかった入力"]
}
```

- `category` は、上の項目の値のどれかにする
- `path` は、直す対象のファイルのリポジトリのルートからのパスにする。ディレクトリ全体が対象なら、末尾に `/` を付ける。
  前回との差分は `category` と `path` の組で数えるので、同じ対象には毎週同じパスを書く
- 同じ `category` と `path` の指摘が複数あれば、1 件にまとめて `summary` に並べる
- `summary`・`evidence`・`suggestion` は日本語で、1 件 300 字以内にする。`notes` は 20 件までにする
- 指摘が無ければ `"findings": []` にする
