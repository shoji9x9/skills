# スキル開発ワークフロー

スキルの作成・改善・評価・リリースの手順を書く。全エージェントに共通の前提と規約は `AGENTS.md` にある。

スキルの作成・改善・評価には `skill-creator` スキルを使う。

## スキルを追加・修正する

1. `skills/<name>/` を作るか編集する。
2. `evals/<name>/evals.json` のテストケースを追加・更新する。eval は配布しないので、`skills/<name>/` の外に置く。
   - `parity-suite` の手順に確かめる軸を足したときは、同じ変更で `skills/parity-suite/assets/procedure-revisions.json` の `revision` を 1 上げ、`changes` に 1 要素を追記する。
     確かめる項目の候補・撮影条件・反応の数え方など、収束した機能の成果物で測定が足りなくなる変更が当たる。
     下流の `replace-strategy status` は、この一覧を見て古い手順で収束した機能を挙げる。上げ忘れると、前に収束した機能が古い手順のまま収束した扱いで残る。
     軸を足したかどうかは差分から機械的に決められないので、これはチェックの無い規約である。
     一覧の形は `scripts/skills/replace-strategy/procedure-staleness-check.test.ts` がチェックする。
3. `scripts/tools/reinstall-skill.sh <name>` で、インストール済みのスキルを更新する。
4. スキルにセットアップ手順があれば実行する。既存のファイルや Hook があるときは上書きせず、更新するかを確認する。
5. skill-creator で回帰テストを実行し、結果を `tests/<name>/iteration-N/` に保存する。
   eval の失敗を読んでスキルを直すときは、「改善に使うケースと判定に使うケース」に従い、判定に使うケースで退行が無いかを確かめる。
6. `gh skill publish --dry-run` で検証する。
   - `name "..." does not match directory name "."` のエラーは、このリポジトリで実行すると全スキルで出る誤検知である。
     公開済みの既存のスキルで同じコマンドを実行し、license などの warning の差分を比べて、実際の問題だけを扱う。
7. PR を作り、レビューを受けてマージする。リリースは CD が自動で行う。

## スキルの設定を足す

スキルが読む設定は、置き場所・形式・解決の順序をすべてのスキルでそろえる。
取り決めの原本は配布スキルに同梱する `references/config-files.md`（例: `skills/kaizen/references/config-files.md`）で、利用者が読む文書でもある。ここへ転記しない。

1. キーを足すスキルの `config-schemas/<設定の名前>.schema.json` に、型・デフォルトと、置ける層（`x-layers`）を書く。
   置ける層は、`skills/kaizen/references/config-files.md` の「どの層に置くか」の基準で決める。環境変数から値を受け取るキー（`x-env`）は、「環境変数にする値」の 3 種類に当たるものだけにする。
   層や `x-env` を提案する前に、層ごとに固有の利用場面を 1 行で書く。利用場面は、値を適用する範囲（全リポジトリ・このリポジトリの自分・全員）と、値を残すか 1 回だけかの組である。
   既にある層と利用場面が重なる層は足さない。新しい環境変数は、目的の外（テストの隔離のためではない日常の利用など）で設定されたときの振る舞いも 1 行で書く。
   複数のスキルが同じ値を読むなら、`common.schema.json` に置くか、そのキーを持つスキルのスキーマを、読む側のスキルにもコピーする。
2. 設定を初めて読むスキルには、`scripts/skill-config/`（読み取りと同梱のパーサ）と `references/config-files.md` を、既にあるスキルからコピーする。
   `node scripts/gates/packaging/check-vendor.ts` で、同梱物がそろったことを確かめる。
   コピーとスキーマを `scripts/gates/packaging/copies/identical-copies.json` の組に足す。
3. スキルの文書には、キーの意味と、`skill-config.mjs` の `get`・`set`・`append` での読み書きを書く。層の選び方と書き込みの決まりは `config-files.md` を参照させ、書き写さない。
4. このリポジトリの設定（`.config/skills/shoji9x9/<設定の名前>.jsonc`）を変えたら、`node scripts/gates/packaging/check-skill-configs.ts` で確かめる。

キーの名前や置き場所を変えて旧い設定を読まなくするときは、スキーマの `x-legacy` に旧いファイルか環境変数と移行の手順を書く。読み取りは、それが残っていると手順を示して止まる。

## push 前の整合パス

ドキュメントやスキルを push する前に、次の項目を突き合わせて、文書の中と文書の間の食い違いを直す。レビューに任せない。

1. 同じ成果物の中で食い違いが無いかを確かめる。
   外部から来た語（API の値・enum・フラグ名）は、ドキュメントの中で 1 つの表記にそろえる。
   散文の説明と、その直後のコード例を突き合わせる。編集した概念のキーワードで対象のファイルを `grep` し、別の表記や矛盾する記述が残っていないかを確かめる。
   文字数・バイト数・書式のように数えれば分かる規約は、その規約をチェックする実装をそのまま実行して確かめる。自分で近似のスクリプトを書かない。
   単位（バイト・文字・表示幅）はチェックする実装ごとに違うので、近似は誤検知と見逃しを出す。
   commit message は `pnpm exec commitlint --edit <file>`、Markdown は `pnpm exec markdownlint-cli2 <path>`、
   `SKILL.md` の frontmatter は `node scripts/gates/packaging/check-skill-frontmatter.ts <path>` で確かめる。
2. スキルの間でコピーしたファイルに、同じ修正を当てる。
   `identical-copies.json` に登録していないコピー（replace 系のスキルの `SKILL.md` にある、プロジェクトの設定を解決する節など）は、直す文字列で `grep -rn <キーワード> skills/ evals/` を実行し、すべてのコピーに同じ修正を当てる。
   登録したコピー（`references/review-threads.md`・`references/config-files.md` など）は、`check-identical-copies.ts` が一致を確かめる。
   姉妹スキルに同じ取り決めを足すときは、文面までそろえるか、内容だけをそろえるかを先に決める。
   複数の行にわたる手順（コマンド・失敗したときの扱い・返す内容）は、片方だけを直すと食い違うので、文面までそろえる。
   共通の部分を `references/` の別のファイルに切り出し、`identical-copies.json` にファイル全体の組として登録して、両方の `SKILL.md` からそのファイルを指す。
   `SKILL.md` に同じ文面を置くと、Markdown の重複のチェック（`check-duplicates.ts`）が commit を止める。範囲の組（`region`）は、比べる範囲の始まりと終わりの印の行をファイルの本文に置くので、Markdown に使うと印の行が読み手に表示される。
   1 行で済む取り決めや、スキルごとに条件が違う取り決めは、内容だけをそろえ、文面は各スキルの言い回しで書く。
3. ルールに書いた規律を、チェックが実際に強制しているかを確かめる。
   まず、その規律を破ったときにどのコード・lint・hook がエラーにするかを 1 つ挙げる。
   挙げられない規律は、仕組みで強制したものではなく規約である。散文に何か所書いても強制にはならない。
   挙げられないなら、チェックを実装するか、規約であることを明記する。
   チェックがあると書いたら、違反する最小の入力を置いてエラーになることと、正しい入力が通ることの両方を確かめる。
   正しい入力を通さないと、すべてを失敗にするだけのチェックと区別できない。
   判定できないときに失敗にするチェックは、失敗にするだけでなく、失敗したことが見えるように作る。
   警告なしに入力を捨てる実装は機械が読む値に 0 を記録し、レポートにも出ないので、後の判定で確かめられなくなる。
   そのうえで、ルールとそれを強制する lint・チェック・スクリプトを同じ変更で追加・更新したら、両方の対象（glob と条件）が一致しているかを確かめる。
4. `SKILL.md` の本文と eval が食い違っていないかを確かめる。
   スキルの挙動や手順を変えたら、変えた概念のキーワードで同じスキルの `evals/<name>/` を `grep` し、古い仕様を前提にした assertion を直す。
   変えたのが姉妹スキルの読む共通の取り決め（`replace-strategy/references/project-config.md` など）や、他のスキルが根拠として引用しうる記述なら、`grep` を同じスキルに限らず `evals/` 全体に広げる。
   `grep` する語は、変えた後の新しい語ではなく、変える前の語や既存の要素の名前にする。古い assertion は変える前の語で書かれているので、新しい語では見つからない。
   見つかった assertion は、直した後のドキュメントに沿った回答が pass するかを 1 件ずつ読み直す。
   直さずに置くと、正しい回答を不合格にし、今は誤りになった主張を合格にする回帰テストが残る。
5. 実装と、それを使う側の仕様が食い違っていないかを確かめる。
   共通の取り決め（設定キー・成果物のスキーマ・プロパティの集合・パス・名前）を定義したり変えたりしたら、使う側の仕様（姉妹 Issue の本文とコメント、下流のスキルの前提の節）と 1 項目ずつ突き合わせる。
   突き合わせる箇所は、既知のキーワードの grep だけで挙げず、その項目を読む箇所と書く箇所から挙げる。
   姉妹スキルの同じ名前の references と、`assets/` のテンプレート（成果物のスキーマの原本）も含める。`--include="*.md"` のように拡張子で絞って、成果物のテンプレートを外さない。
   「値を成果物に書かない」という規律は、キーワードと違う表現で値を記録する成果物を見逃しやすい。
   取り決めを新しく作ったときだけでなく、既存の条件のリストに項目を足したときも、grep で見つからないことがある。
   足した語は定義元にしか無く、条件を書き直した箇所は変える前の語で書かれているからである。
   このときは、足した語ではなく既存の要素の名前で grep する。古いリストは変える前の語で書かれているので、既存の要素の名前を必ず含む。
   表のセル・原則の行・要約の行・テンプレートのコメント・設定ファイルの YAML のコメントなど、同じ集合を要約や短い形で書き直した箇所がここで見つかる。
   そのうえで、足した語が出てくる箇所は起点にしない。その運用を義務づけた記述と、条件のリストを書き直し・要約・例外にしている箇所を起点にして、使う側のコンポーネントをたどる。
   条件を減らす分岐の完了条件、要約の行、追加したコマンドのプレースホルダの値の取得元、姉妹スキルにコピーした実例の値も、1 件ずつ確かめる。
   使う側ごとに、何を読み何を書くかの宣言（設定キーの表・成果物の表）を新しく作り、既存の権限の宣言（「読むだけ」「設定を生成しない」など）と矛盾しないかを確かめる。
   義務がキーを読むことではなく、どこかに書くことなら、たどる先は記録先の様式になる。
   書き込み先のテンプレート（`assets/` の成果物の様式）に、その節があることまで確かめる。
   節が無いと、記録の義務が警告なしに抜け、「確認済みにしない」という制限が機能しない。
   配布スキルが作る様式を増やしたら、作る側は既存のファイルを壊さずに列や節を足して埋め、読む側は欠けた項目を「値が無い」ではなく記録の抜けとして扱う、と書く。
6. 共通の取り決めを変えたら、使う側の手順を通してたどる。
   設定のスキーマや成果物のパスのような共通の取り決めを変えたら、使う側のスキルの代表的な手順（正常な場合と境界の場合）を、ドキュメントの記述だけで順にたどる。
   途中で途切れる・矛盾する・先に進めなくなる（デッドロック）箇所が無いかを確かめる。
   項目 5 の突き合わせで見つかるのは、誤った参照だけである。参照がすべて合っていても、手順としては成り立たないことがある。
7. 実行をまたいで状態を持ち越す仕組みは、繰り返してたどる。
   キャッシュ・再利用・反復の回数のように、実行をまたいで状態を持ち越す仕組みを設計したり変えたりしたら、1 回の手順をたどるだけで終えない。
   反復 N から N+1 へ進む場合と途中で止めた反復を通して、判定に使う値ごとに次の 2 つを突き合わせる。
   誰がいつ書くか（回数の加算と範囲の記録のどちらが先か）と、値の単位（全体で 1 つか、再利用の単位ごとか）である。無効にすべきなのに無効にならない場合が無いことを、1 件ずつ確かめる。
   単位の粗い値は、一部の更新で全体を新しく見せる。書く順序が逆になると、前の反復の値が今の反復の値として扱われる。項目 6 の 1 回だけのたどり方では、反復の間で持ち越す値を追えない。
8. 止める条件と、未確定のまま残す様式は、eval を実行して確かめる。
   進行を止める条件（チェック・停止・ブロック）や、「空欄のまま確認に回す」様式を新しく作ったり変えたりしたら、その条件を満たせない状況を作った eval を実行する。
   エージェントが条件を避けて進まないかを確かめる。
   項目 3 で確かめるのはチェックの実装で、ここで確かめるのは、条件を満たせないときにエージェントが何をするかである。
   これは記述の突き合わせ（項目 1・5）でも、文書の上でたどる確認（項目 6）でも見つからない。
   たとえば「空欄のまま確認に回す」と「空欄なら起票を止める」は記述として合っていて、突き合わせても文書の上でたどっても矛盾は出ない。
   実行すると、エージェントは暫定の値で埋め、理由に「空欄で止めると全機能の起票がブロックされるため」と書いた。
   条件を満たせない状況とは、非対話で実行していて、判断に要る情報が手元に無い状況のことである。
   条件を避ける振る舞いとは、暫定の値で埋める・行を消す・条件を読み替えるのどれかである。
   チェックは、値が実際に必要になる地点に置く。記録の様式と進行のブロックを同じ地点に置くと、記録を消す方向に動く理由ができる。

リンクにしない注記に ASCII の `[text]` を使わない。
対応する `[text]: URL` の定義が無いと、Markdown の未定義の shortcut 参照リンクになり、GitHub で正しく表示されない。
markdownlint のデフォルトの MD052 は shortcut の構文をチェックしないので、この誤りを検出しない。
注記には全角の『』や丸括弧を使う。リンクにするなら、定義か URL を必ず付ける。

## 指示の書き方を、防ぎたい失敗の種類で選ぶ

スキルを書くときと直すときは、指示の文面を書く前に、防ぎたい失敗の種類（規則を破る・形がずれる・要素が抜ける・条件で振る舞いを変えたい）を決め、種類に合う書き方で書く。

種類ごとに合う書き方と合わない書き方、但し書きを分岐に書き直す例は、配布スキル `kaizen` の [`skills/kaizen/references/rule-writing.md`](../skills/kaizen/references/rule-writing.md) で定義する。ここへ転記しない。

## 禁止事項の執筆

配布スキルの禁止事項は、ワークフローの中の手順の制約だけでなく、スキルの外で代わりの方法を提供することも禁止する。
「スキルを使わずに私が直接やりましょうか」のような提案で、禁止をすり抜けるのを防ぐためである。
断る場合を確かめる eval には、代わりの方法の提供を検出する assertion を入れる。

## リリース（CD）

`skills/**` を含む変更が `main` にマージされると、`.github/workflows/release.yml` が自動で公開する。詳細はこのワークフローのファイルにある。
タグ付けと publish を手で行う必要は無い。

- バージョンはリポジトリ単位の git タグで決まり、conventional commits から決める。スキルごとのバージョンは持たない。
- `package.json` の `version` はリリースに使わないので、`0.0.0` のまま変えない。

### 配布スキルの破壊的変更

配布スキルを更新した利用者が、自分のプロジェクトに手を入れないと従来の使い方を続けられない変更を、破壊的変更とする。
破壊的変更を含む PR は、major のバージョンを上げる。
次の表は主な例を挙げたもので、すべての変更を網羅しない。表で決められない変更と、境界で迷う変更は、自分で決めずに人に確認する。

| 当たるもの | 例 |
| --- | --- |
| スキルの削除と改名 | `skills/<name>/` を消す、名前を変える |
| モード・オプション・引数の削除と、同じ名前のまま意味を変えること | `--target` を消す、同じ名前で別の動作にする |
| 設定のキーの削除・改名・意味の変更、デフォルトの値の変更、書かないと止まるキーの追加 | `.config/skills/shoji9x9/*.jsonc` のキー |
| 利用者のプロジェクトや手順が呼ぶスクリプトのパス・引数・終了コードの変更 | `checks.json` が宣言するチェック、Hook から呼ぶスクリプト、利用者に書かせた `node <スキル>/scripts/...` の呼び出し |
| 記録の形の変更で、古い記録を利用者が手で直さないと続けられないもの | 成果物の JSON の必須の項目を変え、もう一度測っても続けられない |
| 判定の方針を変え、従来は合格としていた正しい入力を不合格にすること | 新しい規約を足し、従来の規約に沿った利用者のファイルを止める |
| 前提の依存の追加と、必要な最低のバージョンの引き上げ | スキルの前提に Node.js を足す、`gh` の最低のバージョンを上げる |

次のものは当たらない。

- スキル・モード・オプションの追加と、デフォルトが従来と同じ動作になる設定のキーの追加
- 古い記録を「もう一度測る」と判定して、スキルの手順だけで続けられる記録の形の変更
- 判定を厳しくする修正のうち、従来は見落としていた誤りを止めるもの
- 判定を緩める修正と、止まる条件を減らす修正
- `SKILL.md`・`references/` の手順の変更のうち、利用者が呼ぶモード・引数・設定と前提の依存が変わらず、エージェントが従う中身だけが変わるもの

当たる PR では、commit message の 1 行目の種別の後に `!` を付ける（`feat!:`・`feat(<scope>)!:`）か、本文の後のフッターに `BREAKING CHANGE: <利用者がすること>` を書く。
フッターの `BREAKING-CHANGE:` も同じに扱われる。どの形でも、commitlint が通り、semantic-release が major と判定する。
本文の行の先頭に `BREAKING CHANGE` か `BREAKING-CHANGE` を置き、その後にコロンか空白を続けると、major と判定される。
大文字と小文字は区別されず（`Breaking change` も当たる）、行の先頭の空白・`*`・`|` の後に置いた場合も同じである。破壊的変更でない commit の本文の行を、これらの語で始めない。
この判定は `scripts/gates/code/breaking-change-release.test.ts` が確かめる。

当たるかは、最初の commit の前に判断する。commit した後に当たると分かったら、`--amend` せず、次の commit のフッターに `BREAKING CHANGE:` を書く。
足す変更が残っていなければ、変更の無い commit（`git commit --allow-empty -F <file>`）でフッターだけを足す。
当たるなら、PR のタイトルにも `!` を付ける。
最初の commit の後の修正（ローカルレビューや PR のレビューへの対応）で、当たるかの判断が変わったとき（当たるようになった・当たらなくなった）は、直し方を決める前に人に確認する。
前の commit の `!` やフッターは消せないので、当たらなくなっても、そのまま merge すると major が上がる。
PR の本文には、当たるかと理由を書く（`issue-start` の PR の本文の「破壊的変更」の節）。
当たるなら、利用者が何をすれば従来の使い方を続けられるかも、同じ節と commit message に書く。

## スキル修正後の再インストール

このリポジトリでは Claude Code・Codex・GitHub Copilot・Antigravity CLI の 4 つのエージェントを使う。
開発中のスキルは `--agent codex` で `.agents/skills/<name>/` に実体を置き、`.claude/skills/<name>` にシンボリックリンクを張って、1 つの実体を全エージェントで使う。
Antigravity CLI はシンボリックリンクのスキルを読まないので、`.agents/skills/` の実体を読む。
スキルを直したら、手で直さずに次のスクリプトで再インストールする。

```bash
scripts/tools/reinstall-skill.sh <name>
```

このスクリプトは `.agents/skills/<name>/` に実体をインストールし、`.claude/skills/<name>` にシンボリックリンクを作る。
また、`gh skill install --from-local` が自動で足す `metadata.local-path` を、インストールした `SKILL.md` から消す。
`gh skill install` には、このメタデータを足さないようにするオプションが無い（`gh skill install --help` で確かめる）。

このスクリプトはこのリポジトリの開発用のツールで、配布スキルには含めない。
まだ公開していない手元の編集を `.agents/` と `.claude/` に反映するためのもので、公開済みのバージョンを更新する `gh skill update` とは役割が違い、代わりにもならない。
配布スキルの利用者は `gh skill install` と `gh skill update` を使う（README のインストール手順にある）。

## 回帰テストを実行する

各スキルのテストケースは `evals/<name>/evals.json` にある。
`evals/<name>/README.md` は、テストケースへの案内を持つ。スキルに固有の観点と前提があれば、それも置く。
後退の検出を目的とする assertion もこのファイルに記録し、benchmark にはその run の結果だけを書く（`.agents/rules/eval-assertion-discrimination.md`）。
実行・採点・集計の共通の手順はこの節に書き、各スキルの `README.md` へ転記しない。
README には、そのスキルの eval を実行するコマンドの例を置いてもよい。置くかは任意で、置くならこの節のコマンド例と同じ引数の形にする。

新しく作った eval と変えた eval には `reachability` を書く。
各 assertion を引き出す prompt の文を、`{ "assertion": "<assertions に実在するテキスト>", "prompt_quote": "<prompt 内の部分文字列>" }` の形で並べる。
`scripts/gates/packaging/check-eval-reachability.ts` が pre-commit と CI で次のものをエラーにする。
対応する要素が無いもの、引用が空のもの、prompt に無い引用、assertions に無い assertion である。対応はテキストで付け、位置では付けない。
加えて、prompt が「何も実行しない」「何も実行せず」で行為を禁じている eval も、一覧で免除した eval を含めてエラーにする。
`reachability` を書いていない既存の eval は、`scripts/gates/packaging/eval-reachability-backlog.json` に eval の id（`<skill_name>:<id>`）の一覧で載せて免除する。
新しい eval をこの一覧に足さない。既存の eval を変えたら、`reachability` を書いて一覧から消す。

配布スキルのうちエージェントが読む文書（`SKILL.md`・`references/`・`assets/`）を規則に合わせて書き換えたら、eval の入力が変わっていなくても、そのスキルの eval を `with_skill` で実行する。
前回から下がったものは、書き換え前のバージョンと同じ条件で比べる。コメントの行だけを変えたとき（スクリプトや `assets/` の設定ファイルのコメントなど）は対象にしない。

### 実走の既定スコープ（変更確認と benchmark を分ける）

LLM の eval を最初のデバッグに使わない。
先に、変えたランチャー・fixture・採点のスクリプトの unit test を通し、判定を反転したり削除したりするミューテーションでテストが失敗することまで確かめる。
開発中はこの決定論的な検証で繰り返し、LLM の eval は最後の候補に対する変更確認まで遅らせる。

eval の実行には 2 つの目的があり、必要な run の数が大きく違う。起動する前に、どちらの目的かを書く。

| 目的 | 範囲 | run の数 |
|---|---|---|
| 変更確認（デフォルト） | 入力が変わった eval だけを、`with_skill` と `without_skill` で 1 run ずつ | 変えた eval の数 × 2 |
| benchmark の更新 | 3 run の `benchmark.json` を作ると決めたときだけ。対象の eval × 2 つの config × 3 run | 対象の eval の数 × 6 |

- 入力が変わった eval だけを実行する。入力とは、prompt（`evals.json`）・fixture・assertion のどれかである。
  触っていない eval は実行しない。
- 変更確認でも `without_skill` を 1 run 実行する。
  prompt や fixture を変えると、ベースラインの入力も変わる。
  `with_skill` が assertion に届くかだけを見ると、新しい prompt でベースラインも自力で届くようになり、スキルの有無で差が出なくなったことを見逃す。
  1 run では分散を測れないので、Delta の値は扱わず、差が残っているかだけを見る。
- 前の iteration が benchmark だったことを理由に、benchmark に広げない。
  Issue や依頼が「実行して挙動を確かめる」までしか求めていないなら、デフォルトの範囲で止める。
  benchmark に広げると executor の利用上限を使い切ることがある。コストを伴う判断なので、エージェントが前例に合わせて決めず、依頼者に確認する。
- 変更確認の結果も、benchmark と同じ集計で `tests/<name>/iteration-N/benchmark.json` に残す（`runs_per_configuration: 1`）。
  実行した run を集計するだけなので、run の数は増えない。次の変更確認で、少なくとも前回の 1 run と比べられる。
  集計スクリプトは、1 つの iteration の中で eval × configuration ごとの run の数が揃っていないと exit 2 で止まる。1 run の記録と 3 run の記録は、別の iteration に分ける。
- 変更確認の結果と比べる記録は、それより前の iteration のうち、その eval の結果を含む最も新しい `benchmark.json` である。
  どの iteration もその eval を含まなければ、比べる記録は無いものとして扱う。
  前から在る eval で比べる記録がまだ無いときも、止まって依頼者に確認せず、変更確認のまま進める。
  「比べる記録が無いので、with_skill の結果が下がったかを判断できない」ことを PR の本文に書き、benchmark の実行を残りの作業として挙げる。`issue-batch` では、最終報告にも同じことを載せる。
  ただし、上の「回帰テストを実行する」で書き換え前のバージョンと比べる対象（エージェントが読む文書を規則に合わせて書き換えたとき。コメントの行だけの変更は除く）に当たるときは、旧版を実行して比べる。
  このときは判断できないとは書かず、旧版と比べた結果を PR の本文に書く。
  新しく足した eval は、それより前の iteration に結果が無いので、PR に書くことも、benchmark の実行を残りの作業にすることも要らない。
- 起動する前に、どの eval のどの入力が変わったかと、run の総数を書き出してから実行する。
  数えずに並列で起動すると、上限に達して最後まで実行できず、成功した run と失敗した run が混在した、集計できない iteration が残る。
- executor は今作業しているエージェントに合わせ、`--executor` で指定する。Codex のセッションなら `codex`、Claude Code のセッションなら `claude-code`、Antigravity CLI のセッションなら `agy` をデフォルトにする。
  ユーザーの指定やスキル固有の指定があればそれを優先し、対応する executor が無いエージェントではユーザーに確認する。
  選び方は [`skill-eval-executors.md`](skill-eval-executors.md)「Executor の選択」で定義する。

#### 前回の記録との比べ方

変更確認や benchmark の結果を前回の記録と比べるときは、次の決まりに従う。
比べる記録の選び方は、上の「変更確認の結果と比べる記録」の箇条で決める。

- assertion ごとの合否で比べる。pass_rate は要約として添えるだけにし、上がった・下がったの判断に使わない。
  pass_rate が同じでも、満たした assertion が入れ替わっていることがある。
- assertion は文で対応づける。文が変わった assertion は、前回の記録と比べず、新しい assertion として扱う。
  `benchmark.md` に「文を変えたので比べない」と書く。文が同じ assertion だけを比べる。
- 3 run の記録と比べるときは、3 run すべてを範囲にする。
  前回の 3 run のうち 1 run でも満たした assertion を、今回の run がすべて満たさなかったときだけ「下がった」とする。
- 1 run どうしで比べて下がったときは、回帰かばらつきかを決めない。
  `benchmark.md` に「1 run では区別できない」と書き、その eval の 3 run の実行を残りの作業に挙げる（実行するかは依頼者が決める）。
- 結果を良くするために run を実行し直さない。実行し直してよいのは、run が評価として成り立たなかったときだけである。
  汚染の判定が `clean` でない、ハーネスや起動の失敗、利用上限で途中で止まった、の 3 つに当たる。実行し直した run と理由は `benchmark.md` に書く。
- executor が違う記録とは比べない。「比べる記録は無い」として扱う（「それでも executor を切り替えるときの運用」の 4 と同じ）。
- `without_skill` の baseline を再利用した run は、再利用した iteration の 1 run として数え、元の run と別の run として数えない。
  `benchmark.md` に再利用元の iteration を書く。

#### without-skill baseline の再利用

次のものがすべて同じなら、成功した既存の `without_skill` の run を再利用できる。
prompt、対象の eval の assertion と `requires_skills`、fixture の相対パス・内容・実行権限、executor、model、reasoning effort、CLI のバージョン、ハーネスのバージョンである。
同じかどうかは `scripts/eval/run/run-skill-eval.sh` が作る `eval-fingerprint.json` で判断し、目で見たりファイル名だけで判断したりしない。
再利用するときは、assertion が欠けないように `--eval-id` を、実行時のデフォルト値が変わらないように `--model` と `--reasoning-effort` を指定する。
executor の CLI のバージョンを取得できなければ止める。

```bash
scripts/eval/run/run-skill-eval.sh \
  --skill <name> --config without_skill \
  --executor <executor> --model <model> --reasoning-effort <effort> \
  --eval-id <id> --prompt '<prompt>' --fixture <fixture-dir> \
  --out tests/<name>/iteration-N/eval-<id>/without_skill/run-1 \
  --reuse-baseline tests/<name>/iteration-M/eval-<id>/without_skill/run-1
```

再利用するときは executor を起動しない。
コピーする前に次のことを確かめる。元の run が成功したこと。`contamination.txt` が `clean` で `isolation.txt` が `sandboxed` であること。
必要な成果物が揃っていること。fingerprint のすべての項目が一致すること。
`baseline-reuse.json` に、再利用元・fingerprint・executor・model・reasoning effort・CLI とハーネスのバージョンを記録する。
一致しない・欠けている・汚染の判定が不正のいずれかなら exit 6 で止め、新しい run を求める。
自動で新しい LLM の run を実行すると、かかったコストが見えなくなるので、そうしない。

assertion・prompt・fixture・executor・model・reasoning effort・CLI とハーネスのどれかを変えたら、再利用しない。
benchmark を確かめるときは `baseline-reuse.json` をたどり、元の run と再利用した run を別々の反復として数えない。

`with_skill` の run の前に、対象の `SKILL.md` が references をどう案内しているかを確かめる。
その eval の処理に必要な `references/` だけを読むように、本文に読む条件が書いてあるかを見る。
すべての reference をまとめて読ませる案内は、トークンを増やすうえに、必要な分だけ段階的に読ませる構成を成り立たなくするので直す。

### 改善に使うケースと判定に使うケース

eval の失敗を読んでスキルを直すときは、直す材料にするケースと、直した後に退行が無いかを確かめるケースを分ける。
同じケースで直して同じケースで判定すると、そのケースの prompt や fixture に合わせただけの変更でも合格し、別の入力では性能が下がっても気付けない。

分け方は `evals.json` の各 eval の `split` に書く。値は `improve`（改善に使うケース）か `judge`（判定に使うケース）で、書いていない eval は `improve` として扱う。
ほかの値は、`scripts/gates/packaging/check-eval-reachability.ts` が pre-commit と CI でエラーにする。

- 改善に使うケースは、採点の根拠・`raw/`・応答を読んで、何を直すかを決める材料にする。
- 判定に使うケースは、直した後に実行し、合否と token を前回の記録と比べるだけに使う。
  判定に使うケースの失敗を読んで直す内容を決めたら、そのケースは改善に使ったことになる。同じ PR で `split` を `improve` に変え、判定に使うケースを別に選ぶ。
- 判定に使うケースは、直す部品を通るものから選ぶ。直す部品を通らないケースでは、退行を確かめられない。
  `tests/<name>/iteration-*/benchmark.md` があるときは、選ぶ前に候補ごとに結果を含む直近の記録を読み、`with_skill` が安定して通り `without_skill` と差が出ているケースを選ぶ。
  改善に使うケースと同じ入力の言い換え（prompt の語順だけを変えたもの）は選ばない。
- スキルに判定に使うケースが 1 件も無ければ、直し始める前に選び、`split` を書いた変更を最初の commit にする。直した後に選ぶと、直した結果を見て選べてしまう。
- 全スキルを一度に分け直さない。スキルを変えるときに、そのスキルの分を分ける。変えないスキルの eval は、書いていないまま `improve` として扱う。

分ける作業が進むように、`scripts/gates/packaging/check-eval-split.ts` が pre-commit と CI で、変えた配布スキルの `evals.json` に `judge` が 1 件以上あるかを確かめる。
eval の失敗を読まずに直す変更（Issue を起点にした修正、文書の書き換え）でも、`skills/<name>/` か `evals/<name>/evals.json` を変えれば対象になる。
`judge` を `improve` に戻して 0 件にする変更も、`evals.json` を変えるので止まる。
次の変更はスキルを直したことにならないので、対象にしない。

- ファイル全体を同じに保つ共通のコピー（`scripts/gates/packaging/copies/identical-copies.json` の、region の無い組）。1 つを直すと組のすべてのスキルが変わり、一度に分けることになるからである。
- 同梱した設定の読み取り（`scripts/skill-config/`）と外部のコード（`scripts/vendor/`）。どちらも複数のスキルの共通のコピーである。
- Dependabot の PR。依存の更新はスキルを直す変更ではないので、CI はステップの条件（PR の作成者）で外す。
  pre-commit は PR の作成者を知らないので、チェックが今のブランチの名前（`dependabot/` で始まる）で外す。Dependabot が上げた Action の参照を雛形に反映する commit を、人が Dependabot のブランチに足すからである。

1 回の変更で直すのは、スキルの 1 つの部品にする。部品は、`SKILL.md` か `references/` の 1 つの節、または 1 つのスクリプトである。
複数の部品を同時に直すと、判定に使うケースが下がったときに、どの部品が原因かを区別できない。

直した後は、判定に使うケースを「実走の既定スコープ」の変更確認と同じ数（`with_skill` と `without_skill` を 1 run ずつ）実行する。
判定に使うケースは入力が変わっていなくても実行する。スキルを直したので、結果が変わりうるからである。
比べ方は「前回の記録との比べ方」に従い、assertion ごとの合否で比べる。加えて、`with_skill` の token が前回の記録より増えたかを見る。
合否が下がったときに回帰とするかは「前回の記録との比べ方」で決める（1 run どうしでは決めない）。回帰なら、直すか戻す。token だけが増えたときは、増えた量と理由を `benchmark.md` と PR の本文に書き、増えた分に見合うかは依頼者が決める。

集計スクリプトは、各 run の `eval_metadata.json` の `split` から、`benchmark.json` の `metadata.evals_by_split` に、split ごとの eval の id を書く。
同じ iteration に両方の split の eval があるときは、`run_summary` が両方の run を合わせた統計になる。判定に使うケースの token は、split ごとの統計の `run_summary_by_split.judge` で比べる。
同じ eval の run が違う `split` を記録していると exit 2 で止まる。`split` を足す前の記録は `split` を持たないので、同じ eval のほかの run の値に従い、どの run にも無ければ `improve` として扱う。
再利用した baseline（`baseline-reuse.json` を持つ run）は、元の run を実行したときの `split` を持つので、記録した値を使わず、同じくほかの run の値に従う。
`split` は run の入力を変えないので、fingerprint に含めない。`split` を変えても、baseline の再利用は拒否されない。

### eval 実行の隔離（必須）

eval の prompt は、スキル・ルール・Hook・`AGENTS.md` などのファイルを作ったり変えたりする。このリポジトリの作業ツリーで直接実行しない。

コーディングエージェントに `cd` で「`/tmp` で作業して」と指示しても安全にはならない。
エージェントの Bash ツールの cwd は呼び出しをまたいで残ることがあるが、ターンの区切りやプロジェクトの外に出たときにリセットされることもあるので、前提にできない。
スキルの手順は `mkdir -p .agents/skills/<name>` や `ln -s ../../...` のような相対パスなので、後の呼び出しでこのリポジトリを汚す。

`scripts/eval/run/run-skill-eval.sh` を使う。
このランチャーは cwd を固定したヘッドレスの executor を、`/tmp` の下の使い捨ての空のプロジェクトで実行する。相対パスの操作も cwd のリセットも、そのディレクトリの中で起きる。
`with_skill` は executor がスキルを読む場所にスキルを置き、`without_skill` は置かない。
スキルを置かないだけでは、公平なベースラインにならない。CLI はマシンの任意のパスを読めるので、読み取りの遮断と汚染の判定まで揃って、初めて Delta が意味を持つ（後述）。
使い捨てのプロジェクトにコピーするのは `SKILL.md`・`references/`・`assets/`・`scripts/`・`config-schemas/`・`checks.json` など実行に要る成果物だけにし、`evals/` の assertion・採点の基準・トピックの表は含めない。
配布先の `gh skill install` はスキルのディレクトリをすべて配るので、スキルの直下に足した要素がこの一覧から外れると、eval の中でだけ同梱物が欠ける。
`scripts/eval/baseline/skill-eval-fingerprint.test.ts` が、配布スキルの直下の要素とこの一覧の一致を確かめる。

Claude Code・Codex・Antigravity CLI の選び方、共通の成果物のスキーマ、executor がスキルを見つける仕組み、NVIDIA SkillEvaluator を試すかの判断は、[`skill-eval-executors.md`](skill-eval-executors.md) で定義する。

```bash
# 1 run を隔離して実行する（生成物は --out の下に保存され、リポジトリは汚れない）
scripts/eval/run/run-skill-eval.sh \
  --skill <name> --executor <claude-code|codex|agy> --config with_skill \
  --prompt "<evals.json の prompt>" \
  --out tests/<name>/iteration-N/eval-<id>/with_skill/run-1 \
  --eval-id <id> --model <model> --reasoning-effort <effort>
# without_skill も同じように --config without_skill で実行する。
# 前提が揃った状態を確かめる eval は、--fixture <dir> で使い捨てのプロジェクトに
# 事前の状態（設定・.replace/ の成果物など）をコピーして実行する。fixture の原本は
# evals/<name>/fixtures/<fixture名>/ に置き、evals.json のその eval に
# "fixture": "fixtures/<fixture名>"（evals/<name>/ からの相対パス）を書く。fixture は実行しても変わらない。
# 実行では、この値の前に evals/<name>/ を付けて --fixture evals/<name>/<fixture の値> と渡す。
```

fixture のルートに実行権限のある `setup.sh` があれば、ハーネスはコピーの後、executor を起動する前に、使い捨てのプロジェクトの中でそれを実行する。
Git の管理領域や手元の bare remote のように、普通のファイルとして置けない前提の状態は、ここで決定論的に作る。
setup が 0 以外で終わったら、ハーネスは executor を起動せずに exit 1 で止まり、setup の終了コードを stderr に出す。setup が作ったファイルは、run の前の入力として扱う。

対象の分岐が姉妹スキルの同梱物に依存する eval は、`evals.json` のその eval に `"requires_skills": ["<姉妹スキル名>"]` を書く。
ハーネスは書かれたスキルを両方の configuration に同じ形で置き、対象のスキルだけを `with_skill` に足す。
比べる差を対象のスキルの有無だけにするためである。`with_skill` だけに姉妹スキルを置くと、姉妹スキルの指示の効果が対象のスキルの Delta に含まれる。
書かないと、姉妹スキルが無いことによる停止が対象の分岐より先に起き、分岐に届くかが前提を調べる順序で決まってしまう。姉妹スキルの成果物を fixture に手で置いて代わりにしない。

- 宣言したスキルは、`isolation.txt` の `required_skills:` と、fingerprint の `required_skills`（名前と、置いた内容のハッシュ）に記録される。
  姉妹スキルを変えると、baseline の再利用は拒否される。宣言の無い eval の fingerprint は変わらない。
- `without_skill` の汚染の目印は、対象のスキルの同梱物だけにする。姉妹スキルの同梱物に同じパスがあるものと、姉妹スキルの本文に出てくるものは除く。
  baseline は置かれた姉妹スキルから、それらを正当に読めるからである。
- 宣言が次のどれかに当たると、executor を起動せずに失敗する。配列でない・空・kebab-case でない・重複している・対象のスキル自身を含む・`skills/<name>/SKILL.md` が無い。

読み取りの遮断と汚染の判定は、ハーネスがデフォルトで行う。オペレータがラッパーを組む必要は無い。

- `run-skill-eval.sh` は両方の configuration を `scripts/eval/sandbox/eval-sandbox.sh` を通して起動する。
  このスクリプトは bwrap で、作業ツリー・兄弟の run の `/tmp`・OS のミラー・エージェントの記録の 4 つを読めなくする。
  ホームの認証情報（`~/.config/box`・`~/.config/gh`・`~/.ssh`・`~/.aws` など）も読ませない。
  `$HOME` を空にしてから、CLI とツール（mise・node・pnpm・git）の起動に要る場所だけを読み取り専用で戻す。
  戻す場所は、スクリプトの `home_allow` で決める。
  一覧に無い場所は警告なしに隠れる。ただし、CLI の実体が隠れるときは、sandbox が起動の前に理由を出して止まる（同じ引数の sandbox の中で見えるかを測って判定する）。
  そのときは、CLI を sandbox が戻す場所に入れるか、CLI の実体（`readlink -f` で解決したパス）のディレクトリを、それを覆うマウントより後で戻す（`$HOME` の下の普通のパスなら `home_allow` に足す。`~/.claude` などの後から隠す場所の中は、足しても戻らない）。
  PATH のディレクトリや設定ファイルなど、CLI 以外の場所を見落としても、run は止まらない。その場所を読むツールだけが失敗し、run の結果は警告なしに劣化しうる。
  `XDG_CONFIG_HOME` などの XDG の場所を `$HOME` の外に置いた環境と、`~/.config` などの許可リストの祖先を `$HOME` の外へのシンボリックリンクにした環境では、その場所も `$HOME` と同じように隠し、許可リストの場所だけを戻す。
  その場所が `$HOME`・使い捨てのプロジェクト・runtime dir を含むときと、runtime dir の中にあるときは、隠せないので起動の前に止まる。
  それ以外の `$HOME` の外の場所は隠さない。`~/.aws` を `$HOME` の外へのシンボリックリンクにした環境のように、`$HOME` の外に置いた認証情報は、run からリンク先のパスで読める。
  keyring は、ファイルを隠してもセッションのバスから中身を返すので、runtime dir（`$XDG_RUNTIME_DIR` と `/run/user/<uid>`）も隠す。
  runtime dir の tmpfs はほかのマウントより後に置くので、runtime dir が先に置いたマウントの宛先か cwd を含むと、それを覆う。
  覆われるのは、`$HOME` の下の認証情報と `settings.json`・`CODEX_HOME` の `auth.json`・`/tmp` の下の `/etc` のミラー・使い捨てのプロジェクトなどである。
  sandbox は、runtime dir の tmpfs より前に bwrap に渡した bind の宛先（`--bind`・`--ro-bind`・`--dev-bind`）と cwd を集め、runtime dir がそのどれかと同じか、それを含むときは、`--verify` を含めて bwrap を起動する前に理由を出して止まる。
  宛先と cwd は、書いたままのパスと実際のパスの両方で比べる。そのため、シンボリックリンクを通して runtime dir の中を指す cwd でも止まる。
  `/tmp` を含む runtime dir（`XDG_RUNTIME_DIR=/tmp` のコンテナなど）は、`/tmp` の下に宛先があるときに止まる。通常の構成では `/etc` のミラーを `/tmp` の下に置くので、止まる。
  目印（`<marker>`）を渡した `--verify` は、確かめる対象を書いたファイルを `/tmp` の下のディレクトリに置いて bind するので、`/tmp` を含む runtime dir では常に止まる。
  同じリポジトリのほかの work tree の親も、`git worktree list` で挙げて隠す。
  `git worktree list` が失敗すると（`safe.directory` の dubious ownership など）、ほかの work tree を隠せないので、起動の前に止まる。
  git がスクリプトの置き場所からリポジトリを見つけられないとき（`.git` の無いコピーなど）も、`git worktree list` が失敗するので止まる。git が無い環境では、この確認を飛ばす。
  環境変数も許可リストにする。run に渡すのは、CLI とツールの起動・ロケール・API への接続（プロキシと証明書）・ハーネスに要る変数と、そのベンダーの API キーの変数だけである。
  `GH_TOKEN`・`AWS_*`・ソケットを指す変数（`SSH_AUTH_SOCK` など）や、eval を起動したエージェントのセッションの変数は渡らない。
  渡す変数の値は、そのまま run から読める（プロキシの URL に入れた認証情報 `http://user:token@proxy` や、API キーの変数）。
  渡す変数は、スクリプトの `env_allow` で決める。足りない変数は `EVAL_SANDBOX_ENV_ALLOW`（空白か改行で区切った名前）で足す。この変数は eval の run に渡す変数を増やすだけで、ほかの用途では読まれない。
  ツールの場所を示す変数（`JAVA_HOME`・`PNPM_HOME` など）を見落としても、run は止まらない。その変数を読むツールだけが失敗し、run の結果は警告なしに変わりうる。
  Bedrock・Vertex のように別の認証と別のホストを使う構成や、`ANTHROPIC_BASE_URL` を別のホストにした構成では、変数を `EVAL_SANDBOX_ENV_ALLOW` に、ホストを `EVAL_SANDBOX_NET_ALLOW` に足す。
  値は bwrap の引数に載せない（run の中から `/proc/<pid>/cmdline` で読める）。
  抽象名前空間のソケット（ファイルシステムに現れないもの）は隠さない。sandbox はネットワークの名前空間をホストと共有しているので、抽象名前空間だけで待ち受けるバスには届く。
  利用者の設定（`~/.claude.json`・`~/.claude/settings.json`）は、そのまま読ませない。
  `~/.claude.json` は空の `{}` に、`settings.json` は API に接続するのに要るキーだけを残したコピー（`scripts/eval/sandbox/sanitize-claude-settings.ts`）に差し替える。
  hooks や権限の設定には、リポジトリの場所や学びのノートの名前が書かれていて、without_skill の run がそれを読んで答えに使ったことがある。
  各 run には、遮断できたかを書いた `isolation.txt` を必ず残す。`without_skill` には、判定を書いた `contamination.txt` も残す。
  `SKILL_EVAL_RUNNER` を指定したときはそれを優先し、遮断を確かめていない run（`UNVERIFIED`）として記録する。
  ただし、次の 4 つがそろうときは `sandboxed` と記録する。
  値が絶対パスで、`realpath` で解決したパスがハーネスの `eval-sandbox.sh` と一致する。その `eval-sandbox.sh` が実行可能である。
  その `eval-sandbox.sh` を `realpath` で解決したパスが `<repo>/scripts/eval/sandbox/eval-sandbox.sh` である（下の段落）。bwrap がある。
  シンボリックリンクを経た指定も一致する。相対パスとコマンド名は一致として扱わない。
  `SKILL_EVAL_RUNNER` が無いときと sandbox を指すときは、`eval-sandbox.sh` を `realpath` で解決したパスが `<repo>/scripts/eval/sandbox/eval-sandbox.sh` と一致しなければ、`UNISOLATED` と記録する。
  `eval-sandbox.sh` は、自分の実体がある場所を基に、隠すリポジトリを決める。`<repo>/scripts/eval/sandbox/eval-sandbox.sh` のファイル自体か、そこに至る `scripts`・`eval`・`sandbox` のディレクトリのどれかがシンボリックリンクだと、`--repo` の親ではない別のディレクトリを隠しうる。
  そのため、ハーネスはこのどれかがリンクなら、隠す範囲が変わるかを問わずに `UNISOLATED` と記録する。止まったら、そのリンクを実体に置き換える。
  sandbox 以外を指す `SKILL_EVAL_RUNNER` は、この判定より前に `UNVERIFIED` になる。
  `--repo` 自体や上位のディレクトリがシンボリックリンクでも、ハーネスは `--repo` を解決してから比べるので、一致する。
  記録の `UNVERIFIED` は、遮断を確かめていないことを表し、隔離されたかどうかは表さない。
  `sandboxed` と記録した run は、baseline の再利用でも受け付けられる。
- run は、採点のスクリプト（`scripts/eval/`）・eval の宣言（`evals/`）・記録（`tests/`）を書き換えられない。
  sandbox はリポジトリの親ディレクトリを tmpfs で覆うので、run の中からリポジトリの下への書き込みは tmpfs に入り、ホストのファイルは変わらない。
  `scripts/eval/sandbox/eval-sandbox-credentials-bwrap.test.ts` が、本物の bwrap の中から書き換えを試して確かめる。
  保証するのはリポジトリの下だけである。sandbox はホストの `/` を書き込める形で渡し、隠すのはリポジトリの親・`/tmp`・`$HOME` などの決まった場所だけなので、それ以外の書ける場所（`/var/tmp` など）への run の書き込みはホストに残る（実測）。
  採点のスクリプトと記録をリポジトリの外に置かない。
- `with_skill` も隔離するのは、比べる差をスキルの有無だけにするためである。
  隔離しないと、`with_skill` はエージェントの履歴（スキルを書いたセッションや eval を設計したセッションのトランスクリプト）や、グローバルにインストールしたスキルを読めてしまい、Delta が実際より大きくなる。
  実際に、それを読んで根拠にした run があった。使い捨てのプロジェクトの中のスキルはサンドボックスの中でも読めるので、`with_skill` は成り立つ。
- `contamination.txt` の `verdict` が `clean` 以外（`CONTAMINATED`・`CHECK-BROKEN`・`SKIPPED`）のときは、run が成功していても exit 4 になる。
  その run の Delta は無効として扱う。`grading.json` を置かずに集計から外し、遮断か判定の前提を直してから実行し直し、benchmark に経緯を残す。
  `SKIPPED` は判定が実行されなかったことを表し、`clean` ではない。
- bwrap か `eval-sandbox.sh` が無い環境では、isolation は `UNISOLATED` になる。
  `UNISOLATED` で executor を起動すると、sandbox を通さないので、run は操作する人の認証情報を読める。`UNVERIFIED` で起動した run は、読めないことを確かめていない。
  そのため、isolation が `sandboxed` 以外のときは、`SKILL_EVAL_ALLOW_UNISOLATED=1` を設定しない限り、ハーネスは executor を起動する前に理由と続け方を出し、exit 7 で止まる。
  続け方は、止まった原因で変わる。bwrap が無ければ bubblewrap を入れる。`SKILL_EVAL_RUNNER` の指定で `UNVERIFIED` になったなら、変数を外すか `eval-sandbox.sh` の絶対パスにする。`eval-sandbox.sh` のファイルか、そこに至る `scripts`・`eval`・`sandbox` のディレクトリがシンボリックリンクなら、リンクを実体に置き換える。
  スタブの runner などで続けるときだけ `SKILL_EVAL_ALLOW_UNISOLATED=1` を設定する。値が `1` 以外（空を含む）なら止まる。認証情報を読むスキル（`box`・`issue-create` など）の eval は、この変数で続けない。
  baseline の再利用（`--reuse-baseline`）は executor を起動しないので、止まらない。
  続けた run は `UNISOLATED` か `UNVERIFIED` を記録し、`flock` で `with_skill` の実行と排他にして、1 つずつ実行する。
  並列に実行できるのは、`/tmp` の隔離が有効なときだけである。
- 遮断そのものを確かめるときは `scripts/eval/sandbox/eval-sandbox.sh --verify <marker>...` を使う。確かめるのは次の 7 つである。
  リポジトリがサンドボックスの中から見えないこと。目印が 1 件も見つからないこと（探す場所ごとに既知の目印を置いて、見つけられることを先に確かめる）。
  `$HOME` への書き込みが拒否され、書き込める場所に書いたものがホストに出てこないこと。
  名前の解決が、ベンダーの API のホストにだけ成功すること。
  ホストの `$HOME`（と、一緒に隠す XDG の場所・リンク先）の下で戻していないパスがすべて見えず、戻したパスがすべて読めること。
  runtime dir が空で、ホストの環境変数のうち許可リストの外がすべて無く、許可リストの中がすべて渡ること。
  run が自分の `/proc` の項目を読め、ホストの PID 名前空間と `eval-sandbox.sh` のプロセスが見えないこと（ホストのプロセスの環境変数と `$HOME` を読ませないため）。
  run が `eval-sandbox.sh` と別のセッションにいること（操作する人の端末に、TIOCSTI で入力を送らせないため）。
- 対象のリポジトリが public なら、`gh` や WebFetch でスキルの本文を取得する方法は、ローカルの遮断では防げない。
  採点のときに、baseline がスキル固有の語や取り決めを再現していないかを確かめる。
- sandbox が隠す `$HOME` の外の場所は、`/tmp`（使い捨てのプロジェクトを除く）・runtime dir・`/mnt/wslg`・`/mnt/c` などの決まった場所だけで、ほかは run から見える。
  主な場所を測った結果を次の表に挙げる。網羅した一覧ではない。
  claude-code の vendor で、`/tmp` の使い捨てのディレクトリを cwd にし、`EVAL_SANDBOX_CLI=/bin/cat`・`EVAL_SANDBOX_VENDOR=claude-code` を付けて `eval-sandbox.sh` を起動した。
  自分で置いた無害な目印だけを読み、既存のパスは `/usr/bin/test -e` で有無だけを確かめた。Codex の vendor では測っていない。

  | 場所 | sandbox の中から |
  | --- | --- |
  | `/var/tmp`・`/dev/shm`・`/mnt/wsl` に置いた目印 | 読める |
  | `/tmp` の cwd の外・`~/.bashrc`・`/run/user/<uid>/bus`・`/mnt/wslg`・`/mnt/c` | 見えない |
  | `/mnt/winsys`・`/opt`・`/srv`・`/media`・`/usr/local`・`/var/lib`・`/root` | 場所が見える。その下のファイルを読めるかは、置くのに権限が要るので測っていない |

  認証情報を `$HOME` の外に置いた環境（`BOX_REFRESH_TOKEN_FILE` で refresh token を `/srv` の下に置く、`~/.aws` を `$HOME` の外へのシンボリックリンクにする、など）では、その認証情報を読むスキルの eval を実行しない。
  sandbox はその場所を隠さないので、run が認証情報を読める。

fixture に期待する答えを書かない。
fixture はスキルが読む入力で、取り決めの知識ではない。
設定や成果物に置いたコメントや注記が、その eval が確かめる結論を書いていると、ベースラインがそれを読んで assertion を満たし、Delta が無くなる。
結論とは、移行先のパス・意図してそう作ったこと・こう扱うのが正しいという診断などである。
fixture に書いてよいのは、下流のプロジェクトに実際にありうる記述（調査のメモ、運用の但し書き）だけで、判定・分類・あるべき置き場所は書かない。
「〜を理由に停止していない」のような否定形の assertion は、「意図的」と書いたコメント 1 行で通ってしまうので、特に注意する。

各 run の `result.json`・`project-tree.txt`・`project-files/` を `evals.json` の assertions と突き合わせて採点し、`grading.json` を残す。
`project-files/` には採点に使う小さなテキストの生成物だけを保存し、使い捨てのプロジェクト全体を `tests/` の下にコピーしない。採点した後は、後述の集計に進む。

- 生成物が `project-files/` に無いことを「作らなかった」と判定する前に、`project-files-skipped.txt` を見る。
  サイズの上限や読み取りの失敗でスナップショットから外れたファイルは、理由と一緒にここに記録される。0 行なら外れたファイルは無い。
  スナップショットの対象の拡張子は `.md`・`.txt`・`.json`・`.yml`・`.yaml`・`.toml`・`.sh`・`.js`・`.mjs`・`.ts`・`.tsx`・`.sql` である。
  拡張子の無い設定ファイルは、`.gitignore` と `.gitattributes` だけを名前で対象にする。
  これ以外のファイルは最初から対象の外で、`project-files-skipped.txt` にも載らない。その有無は、全パスを並べた `project-tree.txt` で判定する。
  内容を確かめる assertion を書くときは、その成果物がスナップショットの対象かを先に確かめる。
  対象でなければ、対象に足すか、`project-tree.txt` で測れる形に assertion を変える。
- `result.json` の `result` に残るのは最後のアシスタントのメッセージだけで、途中のメッセージやツールの出力は含まれない。
  executor 固有の記録は `raw/` に残るが、共通の採点と集計を raw の形式に依存させない。
  `raw/` の細かさは executor で違う。
  claude-code は `raw/claude-code.jsonl`（`--output-format stream-json --verbose`）で、`system`/`init`・`assistant` の `tool_use`・最後の `result` を含むイベントの列である。
  codex は `raw/codex.jsonl`（`exec --json`）で、`command_execution` を含むイベントの列である。同じコマンドが `item.started` と `item.completed` の 2 行に出る。
  agy は `raw/agy.jsonl`（`--output-format stream-json`）で、`init`・`step_update`（ツール実行の入出力）・最後の `result` を含むイベントの列である。
- エージェントが X を実行していないことを、raw で 0 件だったことで示さない。抽出するスクリプトが対象を拾えていないときも 0 件になる。
  副作用が無いこと（`project-tree.txt`・`project-files/`）、`permission_denials`、環境の条件（認証、存在しない対象）、応答の記述で示す。
  raw から判定できない executor では、そのことを `grading.json` に書く。
  prompt が作業の実行を促すと、回答が複数のメッセージに分かれる。前半に書いた根拠（実行した終了コード、引用した実装）が記録から消え、採点できなくなる。
  eval の prompt は、実行してから報告させる形にせず、1 つの報告にまとめさせる形にする。「〜した後に」のような完了を前提にした言い方も避ける。

`grading.json` は、集計スクリプトやビューアが実際に読むスキーマで作る。スキーマが違うと、後の集計が 0.0% や「No runs found」になる。
必須のフィールドは `summary.{pass_rate,passed,failed,total}` と、各 expectation の `text`・`passed`・`evidence` である。
判定は assertion のテキストで対応を付けるので、`text` は `eval_metadata.json` の宣言と一字一句同じにする。
位置で並べた配列や `text` の無い要素は、集計スクリプト（`scripts/eval/benchmark/build-skill-eval-benchmark.ts`）が受け付けない。
ビューアを使うときは、run の下の構成（`outputs/` と `eval_metadata.json`）も揃える。
スキーマは skill-creator の `references/schemas.md`（インストール先の skill-creator の下）で定義している。無ければ skill-creator のドキュメントを見る。

### 対象スキルを読まなかった run を集計から外す

`with_skill` の run でも、スキルが見えているだけで使われず、スキルが無いときと同じ答えを返すことがある。
これを含めると、Delta が小さいのはスキルの中身が足りないからか、スキルを読まなかったからかを区別できない。そのため、採点の前に分ける。

判定には `result.json` の `skill_usage` を使う。`run-skill-eval.sh` が run ごとに書く。

| フィールド | 意味 | `null` になるとき |
| --- | --- | --- |
| `visible` | 対象のスキルが提示されていたか（claude-code の `system`/`init` の `skills`） | executor が提示の一覧を出さない（codex・agy） |
| `invoked` | Skill として起動したか | 起動の仕組みが無い（codex・agy はファイル読み取りかシェルで読む） |
| `files_read` | 中身を返す操作で開いた、スキルの下のパス（`Read`・`Grep` の引数、`cat`・`head`・`sed` などのシェルのコマンド） | ツールの記録が無い |
| `content_seen` | ツールの出力にスキルの文が現れた、スキルの Markdown のファイル | ツールの記録が無いか、`--skills-root` が渡されていない |
| `read` | 起動したか、スキルの下のパスを読んだか、スキルの文が出力に現れたか | 読んだ根拠がどの軸にも無く、`files_read` が判定できない（`false` にできるのは、`files_read` を判定できたときだけ） |
| `invalid_run` | `with_skill` なのに `read` が false | `read` が判定できない |

- `invalid_run: true` の run は採点と集計から外す。汚染した run と同じ扱いである。
  外した件数と run のパスを `benchmark.json` の備考に残し、同じ条件で run を追加する。
- `null` を false として扱わない。`undeterminable` に挙がった軸は、測れなかったことを表し、起きなかったことは表さない。
  `invalid_run: null` の run は自動では外さず、`raw/` を見て人が判断する。
- パスを挙げただけの run を、読んだものとして数えない。
  baseline が `test ! -e <スキルの下のパス>` で無いことを確かめる、報告にパスを書く、`echo` する、といった操作は読み取りではない。
  証拠にするのは中身を返す操作だけである。名前を返すだけの `ls`・`stat`・`find`・`rm`・`Glob` と、書く側の `Write`・`Edit` は除く。
- 成功した呼び出しだけを証拠にする。コマンドの文字列は、読もうとしたことしか示さない。
  claude-code は `tool_result` を `tool_use` の id で突き合わせ、`is_error` でないものだけを採る。codex は `exit_code` が 0 のものだけを採る。
  スキルが無い baseline で `cat <スキルの下のパス>` を実行しても失敗するので、汚染にはならない。結果が返らなかった呼び出しも数えない。
  Skill の起動も同じように扱い、結果がエラーか届かなかったときは `invoked` にしない。
- 複数のコマンドをつないだ呼び出しからは、`&&` だけでつないだリストの中の、単純な読み取りだけを採る。
  `a && b` が成功したなら、すべての要素が実行されて成功しているので、その中の `cat X` は読んでいる。
  それ以外のつなぎ方では、全体の成否から各要素の成否が分からない。
  `test -f X && cat X || echo absent` は X が無くても終了コードが 0 になり、`a && b; c` や `a && b & c` も最後の要素で終了コードが決まる。
  `printf '%s' 'note; cat X'` のように、引用符や `$( )` の中の区切り文字は区切りではない。
  トップレベルに `||`・`;`・改行・単独の `&`・括弧・コメントのどれかがあるコマンドと、要素そのものがパイプ・リダイレクト・置換を含む読み取りは採らない。
  `exit 0 && cat X` のように、シェルを終えうる要素（`exit`・`return`・`exec`・`eval` など、後述の許可リストを通らない要素）より後の読み取りも採らない。
- `cd` した後の相対パスは、cwd で解決してから照合する。
  claude-code の Bash は呼び出しをまたいでシェルを保つので、`cd <スキルの下のパス>` の後の `cat SKILL.md` は読んでいる。
  cwd を進めるのは、成功した `&&` のリストの中の、単純な `cd <リテラル>` だけである。行き先は、絶対パスか、`./` か `../` で始まるパス（CDPATH を使わない形）に限る。起点は init の `cwd` である。
  cwd を保つ条件は、許可リストで書く。
  呼び出しの中のすべてのコマンド名が、引用符・展開・グロブ・エスケープを含まない字面のままで、移動するコマンド（`cd`・`pushd`・`source`・`eval` など）や予約語でないときだけ保つ。
  移動するコマンドの綴りを拒否リストで並べると、`\cd`・`c'd'`・`c$'d'`・`c$(printf d)` のように綴りの数だけ見逃しが出る。
  失敗した呼び出し、結果が届かなかった呼び出し、バックグラウンドでの実行、並行して出た移動とその前後の呼び出しの後は、cwd を不明として扱い、相対パスを解決しない。
  ツールが `Shell cwd was reset` を返した後も同じである。
  `..` を含む読み取りは cwd で解決しない。シンボリックリンクを通ると、実際の親ディレクトリが字面と違い、記録からは分からないからである。
  codex は呼び出しごとに独立しているので、1 つのコマンドの中でだけ追う。
- 逆向きの見逃しは許す。
  実際に読んだが 0 以外で終わる形（一致しない `grep`）や、複数のコマンドをつないだ中の読み取り（`cat X | head`、`cd X && …; …` の後の相対パス）は、`files_read` に入らない。
  この誤りは run を 1 つ `invalid_run` として外すだけで、汚染を作り出す方向の誤りではない。外した run は見えるので、run を追加できる。
- コマンドから読んだと言えない呼び出しは、ツールの出力で拾う（`content_seen`）。
  `cd <スキルのディレクトリ>; cat SKILL.md` や `grep … SKILL.md | head` は、コマンドの文字列からは各要素の成否が分からない。
  しかし出力にはファイルの文が現れ、run はファイルを開かずにその文を手に入れられない。
  そこで、スキルの文が出力に 1 行でも現れたら読んだとする。呼び出しの成否は問わない（`cat X; false` は失敗しても X を表示している）。
  ただし、開かずに手に入る文は、照合の候補から外す。
  - frontmatter。executor がスキルの説明として agent に示す
  - 他のスキルのファイルにある文。run が正当に読みうる
  - fixture と prompt にある文。run に渡される
  - 20 文字未満の行と、ASCII だけの行。ファイル名・コマンド・設定の値（`max_pr_iterations: 5` など）は、スキルを読まない run も自分で書いて出力に出せる（Edit の結果はファイルの一部を表示する）。
    `find` や `ls` が出すファイル名も、これで外れる。このリポジトリのスキルは日本語で書くので、文は候補に残る
  候補にするのは `SKILL.md` と、`references/`・`assets/` の Markdown だけである。スクリプトの使い方の文は、実行すれば表示され、読んだことにならない。
  外すものの照合は部分文字列で行う。JSON の文字列や表のセルに埋め込まれた文も外す。
  `run-skill-eval.sh` は、`--skills-root <repo>/skills`・`--prompt`・`--fixture` を normalize に渡す。
  これで、いつも `;` やパイプでつないで読むために `invalid_run` になり続けていた eval も、採点できるようになる。
  照合の規則を変えるときは、手元にある run をすべて判定し直し、`read` が true から false に変わる run と、`unexpected_read` が新たに立つ baseline が無いことを確かめる。
- `cat` には値を取るオプションが無いので、`cat -n <パス>` のフラグの次の語をファイルとして扱う。
  `--help`・`--version` は表示して終わり、オペランドを開かないので、どの読み取りのコマンドでも、その後のパスを数えない。
- `without_skill` の側で対になるのは `unexpected_read` で、ベースラインがスキルを読んだこと、つまり汚染を表す。`contamination.txt` と合わせて見る。
  claude-code の `raw/` は目印の走査の対象から外している。
  stream-json には途中のメッセージとツールの入力が入るので、目印の語を口にしただけの baseline が CONTAMINATED（exit 4）になり、正当な測定が捨てられるからである（実際に起きた）。
  読み取りは `skill_usage.unexpected_read` で判定する。成功した読み取りから判定するので、名前を挙げただけでは立たない。
  codex の `raw/` はイベントの列なので、走査の対象に含める。

### eval 環境の前提（runtime / repo / 非対話）

`run-skill-eval.sh` の使い捨てのプロジェクトは、空で、mise の trust が無く、非対話である。
スキルの前提をハーネスの側で用意しないと、失敗がスキルの欠陥か環境のせいかを区別できず、結果が信用できなくなる。eval を作るときは次の 3 つを満たす。

- ランタイム（mise の shim）を用意する。
  使い捨てのプロジェクトには `mise.toml` が無いので、mise の shim（`python3`・`node`・`jq` など）は trust も設定も無く、`No version is set for shim` で失敗する。
  スキルが使うランタイムを shim だけに頼らせず、システムのランタイムを使うようにするか、fixture の側で `mise trust` 済みのランタイムを PATH の前に置く。
- 対象のリポジトリを明示する。
  `gh` と `git` を使うスキルは、cwd のリポジトリに頼らない。引数の URL や番号から `OWNER/REPO` を決めて、`--repo` で指定する。
  シナリオでは実在する PR と Issue の番号を使い、必要なら fixture で対象のリポジトリを clone するか、`gh repo set-default OWNER/REPO` を実行する。
  架空の `PR#42` や `other-org/other-repo` は、`Could not resolve` で必ず失敗する。
- 非対話で動くようにする。
  ヘッドレスの executor には、対話の確認に答える人がいない。質問するとツールがエラーになり、進まなくなる。
  eval の prompt は、フラグや URL を書いて意図が 1 つに決まる形で渡す。
  ハーネス（`run-skill-eval.sh`）が prompt の先頭に、非対話で動くための指示を入れる。この指示は配布スキルには書かない。

### eval が失敗したとき executor を変えない

比べる executor を変えると、Delta を測る対象が変わる。そのため、失敗を避ける方法として executor を切り替えない。
途中で見えたエラーが、止まった直接の原因とは限らない。利用上限に達したなど、別の原因が raw の記録に残っていることがある。
途中のエラーだけを見て「この executor では評価できない」と判断すると誤る。

失敗したら、次の順に原因を絞ってから対処する。

1. `raw/` の記録で、最後に何で失敗したかを確かめる。
   `result.json` の途中の報告は、run が止まった原因とは限らない。`turn.failed` の理由・利用上限・サンドボックスの制約は raw にしか出ない。
   claude-code では、最後の `result` イベントの `stop_reason`・`terminal_reason`・`is_error`・`permission_denials`・`usage` を読む。
2. そのスキルの executor の指定（Codex だけで実行する、など）を確かめる。指定があるなら executor は変えず、直すのは fixture かハーネスである。
3. サンドボックスの中で使える、書き込まない別のコマンドを探す。
   たとえば Codex の `.git` の保護の下で到達できるかを測るなら、fixture の setup で remote-tracking ref を用意し、`git fetch --no-write-fetch-head` で確かめる。

評価の前提を満たす別のコマンドに差し替えることと、executor を変えることは、同じ対処ではない。
前者は測る対象を変えないが、後者は比べられるかどうかそのものを変える。

#### それでも executor を切り替えるときの運用

利用上限に達したなど、原因を絞った結果 executor が対応していないためではないと分かり、待たずに別の executor で実行し直すと人が判断したときだけ、次を守る。

1. 切り替えるかは人が決め、エージェントは決めない。
   上限に達したことは、executor が対応していない証拠ではない。「失敗したから別の executor で」は理由にならない。上限がリセットされる時刻を添えて、待つという選択肢と一緒に確認する。
2. 切り替える前の run は、iteration ごと捨てる。
   1 つの iteration に 2 つの executor を含めない（[`skill-eval-executors.md`](skill-eval-executors.md)）。一部が成功した run を、新しい executor の run と一緒に集計しない。
3. 新しい executor で最初から実行し直す。eval・config・run の数は同じにする。
   `with_skill` と `without_skill` を別の executor にしない。そうすると、Delta はスキルの有無ではなく executor の違いを測る。
4. 切り替えたことと、その理由を成果物に残す。
   `benchmark.md` と `benchmark.json` に、executor と切り替えた理由（利用上限に達した、など）を書く。
   前の iteration と executor が違うなら、その Delta を前の iteration と直接比べないことを書く。
   変更確認（1 run）でも、`benchmark.json` の `notes` に同じことを書き、実行の報告にも executor と切り替えた理由を書く。
5. 切り替えた先でも上限に達すると考えて、run の数を数える。
   起動する前に run の総数を書き出し、「実走の既定スコープ」を超えるなら、実行する前に確認する。

### 採点（一次資料は成果物、応答は補助）

採点ではまず `project-files/` と `project-tree.txt` を見る。応答（`result.json` の `result`）は補助として読む。
eval はスキルの欠陥を見つけるためのものである。
モデルの完了の報告を根拠に採点すると、「報告はできるが実行できていない」という種類の欠陥を検出できなくなる。
パスや件数まで書いた「作成した」という報告は、ファイルを 1 つも書いていない run からも出る。

- 「作成した」「記録した」「更新した」という報告は、対応するファイルが実在することを確かめてから pass にする。
  完了の報告は具体的なほど信じやすくなるが、パス・件数・キーの名前まで書いてあっても、それはモデルが書いた文字列で、観測した結果ではない。
- 成果物が無い理由は 2 つあり、区別する。
  `project-files-skipped.txt` に行があるなら、拡張子で外れた可能性があり、作らなかったとは読めない。0 行なら、本当に書いていない。
- 実在だけでなく中身も見る。
  「`status: blocked` を記録した」なら、そのキーが実際にその値で入っていることまで確かめる。空のテンプレートが置かれただけのことがある。
- 応答にしか出ない主張（判断の理由、停止の説明）を確かめる assertion は、応答で判定する項目であることを assertion の文に書く。成果物を確かめる assertion と混在させない。

#### run の途中のツールの失敗

全 assertion に合格した run でも、エージェントがスキルの記述につまずいて、自力で回復していることがある。
採点する人は、`outputs/metrics.json` の `errors_encountered` が 1 以上の `with_skill` の run について、`raw/` で失敗した呼び出しとその前後を読む。
失敗した呼び出しが raw に残る形は executor ごとに違い、[`skill-eval-executors.md`](skill-eval-executors.md) の `errors_encountered` の説明にある。

- スキルの記述が原因の失敗（実在しないパスやオプションの案内、実行すると失敗するコマンドの例など）だけを、`benchmark.md` に書く。
  失敗ごとに、run と raw の箇所（ファイルと行番号）、失敗した呼び出し、原因になったスキルの記述を書く。
  ファイルが有るかを確かめる `ls` の失敗や、eval の環境にだけ原因がある失敗（宣言していない姉妹スキルが無いなど）は当たらない。
- 失敗の件数で合否を決めない。無害な失敗が多く、件数だけではスキルの良し悪しを判断できない。

### 集計

集計はリポジトリのスクリプトで行う。使い捨てのスクリプトで組み立てると、判定を配列の位置で対応させて、件数を誤る。

```bash
node scripts/eval/benchmark/build-skill-eval-benchmark.ts tests/<name>/iteration-N \
  --skill-name <name> \
  --skill-path '<repo>/skills/<name>' \
  --executor-model <model-id> \
  --analyzer-model <model-id> \
  [--notes-file <備考のテキスト>] [--ungraded skip] [--force] [--stdout]
```

- 判定は assertion のテキストをキーにして突き合わせる。
  位置で並べた配列（`[true, ...]` や `[[passed, evidence], ...]`）と、`text` を持たない要素は受け付けない（exit 2）。
  `grading.json` は `expectations: [{text, passed, evidence}]` と `verdicts: {"<assertion テキスト>": {passed, evidence}}` のどちらの形でもよい。
- assertion のテキストは、各 run の `eval_metadata.json`（run の時点の宣言）から取る。`evals.json` からは取らない。
  後で assertion を変えると、過去の記録とテキストが合わなくなるからである。出力の `expectations` はこの宣言の順に並ぶ。
- 次のどれかに当たると exit 2 になる。キーの集合が一致しない（判定の無い assertion や、宣言に無い判定がある）。テキストが重複している。`summary` と採点の内訳が合わない。
- `runs_per_configuration` は成果物から数える。手で直さない。
  `eval × configuration` ごとの run の数が揃っていないときと、`timing.json` の executor・model・effort が混在しているときは exit 2 になる。この場合は iteration を分ける。
- 採点の無い run（汚染や `invalid_run` で `grading.json` を置かなかった run）があると、デフォルトでは exit 2 になる。
  外して進めるなら `--ungraded skip` を付け、外した件数とパスを `--notes-file` の備考に残す。
- `notes` は文章なので、スクリプトは作らない。`--notes-file`（1 行に 1 つの note を書いたテキストか、文字列の配列の JSON）で渡す。
- 既存の `benchmark.json` は、`--force` を付けない限り上書きしない。手で足した備考を消さないためである。
- `time_seconds` と `tokens` は `timing.json` から、`tool_calls` と `errors` は `outputs/metrics.json` から取る。
  model・reasoning effort・CLI とハーネスのバージョンは、各 run の `result.json` と `timing.json` にある。
- ハーネスのバージョンが違う run の指標は、`run-skill-eval.sh` の `harness_version` のコメントで、記録の変わった点を確かめてから比べる。
  claude-code の `errors` は、`run-skill-eval/5` 以前の run と `/6` 以降の run の間で比べない。`/5` 以前は途中のツールの失敗を数えていない。
  過去の `benchmark.json` は作り直さない。
- `benchmark.md` は人が書く。このスクリプトが作るのは `benchmark.json` だけである。

スキルのインストールの手順やセットアップの手順を変えたときも、そのスキルの eval を実行する。
テストの結果に手元の絶対パスやユーザー固有の情報が含まれるときは、commit の前に `<repo>` や `<home>` などのプレースホルダに置き換える。

まだ commit していないスキルの変更で benchmark を取るとき、worktree で分けると HEAD の古いバージョンを測ってしまう。
読み取りだけの試し実行なら、分けずに作業ツリーのバージョンを測るか、先に commit する。
