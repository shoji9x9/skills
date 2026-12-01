# デザインの点検と人による確認

`style_policy: free` では、スタイルが現行と同じでなくてよい。ただし、人が見て違和感の無いスタイルは要る。
これはツールの終了コードでは決められないので、`verify` は 2 つのステップで確かめ、どちらも利用者の承認の記録で判定する。
モデルの「問題ないように見える」を収束の根拠にしない。

1. デザインの点検: 新側の UI を規則に照らして点検し、指摘を「直す」か「受け入れる」に分ける
2. 人による確認: 利用者が新側の画面を見て、違和感が無いことを承認する

## デザインの点検

### 使う規則を選ぶ

- 点検には、いつも下の「同梱の観点」を使う。
- `web-design-guidelines` スキルがエージェントに入っていれば、同梱の観点に加える規則として使い、`design_review.source` に `web-design-guidelines` と書く。
  入っているかは、エージェントが使えるスキルの一覧と、プロジェクトのスキルの置き場所（`.agents/skills/web-design-guidelines/SKILL.md` など）で確かめる。記憶で決めない。
- 入っていなければ、導入するかを利用者に尋ねずに、同梱の観点だけで点検を進め、`design_review.source` に `bundled` と書く。
  導入は依存の追加なので、利用者が `references.dependency_policy` に従って決める。このスキルからは入れない。

上流の `web-design-guidelines` は、規則をスキルの中の `references/command.md` に同梱し、点検のたびにそのファイルを読む。ネットワークから規則を取得しない。
同梱した規則の出所は、そのスキルの `SKILL.md` の `## Guidelines Source` の節に、上流の規則の commit を固定した URL（`Source:`）と、ファイルの SHA-256 で書かれている。
これは <https://github.com/vercel-labs/agent-skills/blob/main/skills/web-design-guidelines/SKILL.md#guidelines-source> で確かめた。
使ったときは、規則の出所を `design_review.rules_note` に書く。

- インストール済みの `SKILL.md` の `## Guidelines Source` の節から、`Source:` の URL と SHA-256 を書き写す。
- インストール済みの `references/command.md` の SHA-256（`sha256sum` か `shasum -a 256` の出力）を書く。`SKILL.md` の値と違えば、手元で書き換えられた規則なので、違うことも書く。
- インストール済みの `SKILL.md` に `## Guidelines Source` の節が無く、規則を毎回ネットワークから取得するバージョンなら、規則を固定できないので使わない。
  同梱の観点だけで点検し（`source` は `bundled`）、`gh skill update` で更新すれば使えることを `verify.md` と報告に書く。

このスキルは、指摘を `ファイル:行` の形で出す。点検の対象は、機能の画面を作る新側のソース（部品・スタイル・マークアップ）である。

### 同梱の観点

点検でいつも使う最小の観点である。各観点を、機能の画面（`capture_conditions.pages`）の新側のソースと、人による確認のために撮った画面で確かめる。

| 観点 | 指摘にするもの |
|---|---|
| 操作の手がかり | 押せる要素が押せるように見えない・押せない要素が押せるように見える |
| キーボード | 焦点が見えない・Tab の順序が画面の並びと違う・キーボードで操作できない部品 |
| 名前 | アイコンだけのボタンや入力欄に、アクセシブルネームやラベルが無い |
| 読みやすさ | 背景と文字の明るさが近くて読めない・文字が小さすぎる・行が長すぎる |
| 重なりと切れ | 文字や部品が重なる・はみ出して切れる・省略の印が無いまま切れる（記録した幅のどれでも） |
| 揃え | 同じ種類の要素の余白・揃え・大きさが、同じ画面の中でばらつく（測り方は下の「揃えを測る」） |
| 状態の表示 | 読み込み中・0 件・失敗・送信中の表示が無いか、どれか分からない |
| フォーム | 必須の印・入力の誤りの文言が無い・誤りがどの欄のものか分からない |
| 画像 | 意味を持つ画像に代わりの文言が無い・縦横の比が崩れる |
| 一貫性 | 同じ操作の部品が、機能をまたいで違う見た目や位置になる（既に置き換えた機能の新側と比べる。現行とは比べない） |

### 揃えを測る

「揃え」の指摘は、目で見た印象ではなく、測った位置で書く。Gridlines の手順（<https://github.com/pritamux/gridlines/blob/main/skills/gridlines/SKILL.md>）を参考にしている。

1. 基準にする要素を決める。新側のデザインの規則が揃える線（「本文は左から 16px」など）を定めていれば、その値を期待値にする。
   定めていなければ、同じ列や同じ容器の要素のうち、多くが揃っている位置を期待値にし、外れた少数を指摘にする。
2. 測る条件を決める。幅は記録した幅（`capture_conditions.viewports`）から選び、表示の状態（データの件数・ログインのロール・開いたメニューやダイアログ）も決める。
   0 件の画面やログインしていない画面では、揃わない行の多くが表示されないので、データのある状態でも測る。
3. 位置を測る。要素の箱ではなく、文字やアイコンが描かれた範囲で測る。
   ブラウザで、文字は `Range` の `getBoundingClientRect()`、アイコンは描いた図形の範囲で左端を取る。箱で測ると、余白（padding）の違う部品を誤って指摘にする。
4. 期待値と実測値を比べる。差が 1px 以内なら揃っているとして扱う（文字の左右の余白の差）。2px 以上を指摘にする。

例を挙げる。表のヘッダーと各行のラベルが同じ列の左端に揃う設計で、幅 1280px・注文が 3 件ある状態の一覧ページを測る。
ヘッダー「注文番号」の文字の左端が x=24px、各行のラベルの文字の左端が x=32px なら、指摘の `summary` に次のように書く。
「幅 1280px・3 件の状態で、注文番号の列の行のラベルの左端が 32px（期待値はヘッダーの左端の 24px。差は 8px）」。
直した後は、同じ幅・同じ状態で測り直し、差が 1px 以内になったことを確かめる。測り直した値は、点検をやり直した記録に書く。

### 指摘を分ける

- 指摘は 1 件ずつ、`verify-metadata.json` の `design_review.findings[]` に書く（`id`・`rule`・`page`・`summary`・`decision`）。
- `decision` は `fix`（直す）か `accept`（受け入れる）である。
  `fix` は、要対応として `parity-replace` へ差し戻す。直した後の新側で、点検をやり直す（前の点検の記録は、新側のバージョンが変わると古い記録になる）。
  `accept` は、利用者の承認（`approval` の `approved_by`・`approved_at`・`reason`）で確定する。承認の前は `accept` と書いても収束しない。
  承認を書いたら、同じ値を承認の記録（下の「承認の記録」）にも追記する。
- 受け入れるかの確認は、同じ原因の指摘をまとめて 1 回にしてよい。承認は指摘ごとの `approval` に同じ内容で書く（件数をまとめて 1 件にしない）。
- 点検を終えたら、点検したページを `pages_reviewed` に、終えた日時を `completed_at` に、点検した新側のバージョン（`verify-metadata.json` の `new.tree` の値）を `tree` に書く。指摘が 0 件でも、この 3 つは書く。

## 人による確認

- 新側の画面を、記録した幅（`capture_conditions.viewports`）で開き、利用者に見てもらう。確かめるための画面の記録（スクリーンショット）は採ってよいが、比較には使わない。
  撮るときは、e2e のテストの外で撮るか、利用者の環境のブラウザで開いてもらう。撮った画面のパスを `human_review.screens[]` に書く。
  画面を新側のディレクトリの中に保存するなら、`.replace/` の下に置くか新側の `.gitignore` に入れる（入れないと `new.dirty` が `true` になる）。
- 判断の材料（ページ・幅・画面の記録のパス・デザインの点検の結果）を、確認のツールに入れて聞く（[`user-confirmation.md`](user-confirmation.md)）。
  選択肢は「違和感が無い（承認する）」「違和感がある（箇所を書いてもらう）」「承認しない」である。
- 承認したら、`human_review.approval` に `verdict: approved` と、承認した人・日時を書く。違和感があれば `verdict: rejected` と `notes` を書き、`parity-replace` へ差し戻す。
  どちらの返事も、同じ値を承認の記録（下の「承認の記録」）に追記する。
- 見せた画面の新側のバージョン（`verify-metadata.json` の `new.tree` の値）を `human_review.tree` に書く。新側を直したら、確認をやり直す。
- 返事をする人がいない実行（非対話・subagent・`--autonomous`）では、確認を飛ばさずに判断待ちとして記録する。承認の記録が無い間は収束しない。

## 承認の記録

デザインの指摘を受け入れた承認と、人による確認の返事と、操作中のエラーを許容か環境ノイズとした承認は、`verify-metadata.json` の `approvals[]` に 1 件ずつ追記する。
`design_review.findings[].approval` と `human_review.approval` と `runtime_errors.new_signatures[]` の承認の欄は、新側を直して確かめ直すたびに書き直す。
そのため、承認を後から書き換えても、その欄だけでは検出できない。`approvals[]` は追記専用の記録で、既にある要素を消したり書き換えたりしない。

| 承認 | 追記する要素 |
|---|---|
| デザインの指摘を受け入れた | `kind: design_review`・指摘の `id`・点検した新側のバージョン（`tree`）・`approved_by`・`approved_at`・`reason` |
| 人による確認の返事 | `kind: human_review`・見せた新側のバージョン（`tree`）・`verdict`・`approved_by`・`approved_at`・`notes` |
| 操作中のエラーの許容 | `kind: runtime_errors`・署名の `test` と `id`・記録を採った新側のバージョン（`tree`。`compare --tree` で渡した値）・`classification: 許容`・`approved_by`・`approved_at`・`reason` |
| 操作中のエラーの環境ノイズ | `kind: runtime_errors`・署名の `test` と `id`・記録を採った新側のバージョン（`tree`）・`classification: 環境ノイズ`・`approved_by`・`approved_at`・`evidence` |

- 収束の判定（[`../scripts/convergence-check.mjs`](../scripts/convergence-check.mjs)）は、`design_review`・`human_review`・`runtime_errors` のどれかの承認について、同じ値の要素が `approvals[]` に無ければ、その承認を数えない（`approval` の理由で止まる）。
- `approvals[]` が縮んでいないこと（要素の削除と書き換え）は、`replace-strategy` の `append-only-check.mjs` が確かめる。対象の一覧は `replace-strategy` の `assets/append-only-manifest.json` にある。
  このチェックが検出するのは、比較元（`--base`）のバージョンに在る要素の削除と書き換えだけである。
  比較元より後に積んだ要素の書き換えは、commit した後でも、その比較元での実行では検出しない。
  その要素を承認の欄と一緒に同じ値へ書き換えると、収束の判定も食い違いを見つけないので、どちらのチェックも検出しない。
  そのため、承認を積んだら、その `verify-metadata.json` を commit する。その後の書き換えは、その要素を含む commit を `--base` にした実行で検出できる。
- 収束の判定は、`approvals[]` の中の、`kind` が `runtime_errors`・`design_review`・`human_review` でない要素とオブジェクトでない要素を承認として数えない。
  消せないので止めず、件数を `convergence.checks.approvals.ignored` に残す。
- 操作中のエラーの許容と環境ノイズは、承認した人（`approved_by`）と日時（`approved_at`）を書いた `runtime_errors` の要素とだけ照合する。分類の欄は承認した人を持たないからである。
  環境ノイズの署名は `approved_at` の欄を持たないので、環境ノイズの要素の `approved_at` には利用者が承認した日時を書く（署名の欄とは突き合わせない）。
  `classification` も照合するので、許容の承認を環境ノイズの承認として数えず、その逆も数えない。`classification` を持たない要素（環境ノイズを照合する前に積んだもの）は、許容の承認として読む。
- 承認した人と承認の日時（すべての承認）と、理由（デザインの指摘の受け入れと許容）と、根拠（環境ノイズ）が雛形のプレースホルダ（`<...>`）のままなら、収束の判定は書いていないものとして扱う。
  人による確認の `notes` は、この扱いの外である。
- 新側を直して点検や確認をやり直したときも、前のバージョンの要素は残し、新しいバージョンの要素を足す。
  `verify-metadata.json` を雛形から作り直すときも、前の `approvals[]` をそのまま引き継ぐ。
- `approvals[]` をキーごと持たない記録（この記録を始める前のもの）は、承認が積まれていないものとして扱う。利用者に承認し直してもらい、要素を追記する。
