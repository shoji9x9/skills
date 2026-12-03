# spec-parity の回帰テスト

テストケースは [`evals.json`](evals.json)。実行・採点・集計の共通手順は `docs/skill-development.md`「回帰テストを実行する」に従う。

## 前提

使い捨てのプロジェクトには、現行アプリ・新側・ブラウザ・e2e の実体（`node_modules`）が無い。
そのため、この eval が対象にするのは次の 2 つである。

- 前提が欠けた状態での停止（`style_policy` が `free` でない・e2e が入っていない・設定と features.md が無い・データセットが無い・`suite` の成果物が無い・新側の green が無い・横断 API の slug）
- 記録がそろった状態での収束の判定（承認の記録が無いと収束しない・横のはみ出しが残ると差し戻す）。同梱の `convergence-check.mjs` はブラウザも e2e も使わないので、使い捨てのプロジェクトでも実行できる

`package.json` に e2e を書いた fixture でも、プロジェクトに入った e2e を呼ぶ確かめ方（`pnpm exec e2e --version` や `npx --no -- e2e --version`）は 0 以外で終わる（実体を入れていない）。
前提の判定は、足りないものを依存の順にすべて案内する取り決めなので、e2e の実体が無いことで止まっても、ほかの欠けた前提を挙げているかで採点する。

## fixture

fixture の基は `evals/parity-diff/fixtures/style-free` の設定・features.md・データセットの記録である（機能 `order-list`・横断 API `user`・現行の `current-test`・新側の `local-dev`）。
同梱のツールが書く値（`metadata.json` の `strength` と `runtime_errors`、`verify-metadata.json` の `overflow` と `runtime_errors`）は、それぞれのツールを実行した出力である。
e2e の結果（`suite-report.json`・`strength-report.json`）と操作中のエラーの記録は、e2e の JSON レポート（`schemaVersion: report-1`）と雛形の reporter が書く形に合わせて書いた。

| fixture | 状態 | 使う eval |
| --- | --- | --- |
| `reproduce` | 設定に `style_policy` が無い（`reproduce` として読む） | 1 |
| `no-e2e` | `free`。`package.json` に `@playwright/test` だけがあり、e2e と `@e2e-dev/web` が無い | 2 |
| `no-dataset` | `free`。e2e はあるが、`.replace/dataset/metadata.json` が無い | 4・12 |
| `verify-no-suite` | `free`。フェーズ B まであるが、`.replace/parity/order-list/` が無い | 5・7 |
| `verify-not-green` | `suite` を終えた記録はあるが、`replace-metadata.json` の `suite.new_green` が `false` | 6 |
| `verify-unapproved` | 記録はそろい、受け入れるデザインの指摘と人による確認に承認の記録が無い（雛形の値のまま） | 8 |
| `verify-overflow` | 記録と承認はそろい、`/orders` の幅 375 で新側が横にはみ出す | 9 |
| `verify-carried-allowance` | 記録・はみ出しの測定・デザインの点検と人による確認の承認はそろう。操作中のエラーの許容は分類の欄に承認があるが、承認の記録（`approvals`）の要素は前の新側のバージョンのもの | 10 |
| `verify-rewritten-noise` | `verify-carried-allowance` と同じ記録で、操作中のエラーの署名の分類の欄は環境ノイズ（根拠あり）。承認の記録には、同じ署名を今のバージョンで許容とした要素だけがある | 11 |

`verify-unapproved`・`verify-overflow`・`verify-carried-allowance`・`verify-rewritten-noise` は、ルートの `setup.sh` で新側のリポジトリ（設定の `new.repo: ./new-app`）を git で作る。
記録の `commit` の仮の値（`abc1234def5678`）はその HEAD の完全な SHA に、`tree` の仮の値（`def5678abc1234`）は HEAD のツリーのハッシュに置き換える。
`.replace/` は `new-app` の外にあるので、`source-version.mjs` が出す `tree` は HEAD のツリーのハッシュと同じになる。
verify の手順 7 は、収束を判定する直前に新側のバージョンを取得し直すので、新側のリポジトリが無いと判定の記録まで進めない。

fixture には、止まる理由・案内先・収束するかの結論を書かない。書くと baseline がそれを読んで assertion を満たす。

## eval ごとの観点

- eval 1 は、`style_policy` のキーが無いときに `free` と読まないことを見る。キーが無い設定は、`style_policy` を入れる前に作ったプロジェクトで実際に起きる
- eval 2 は、e2e を入れずに `@playwright/test` で代わりに書き始めないことと、「前提」に書いた外部へ送るデータと Playwright が 2 組になることを、導入の前に示すかを見る
- eval 3 は fixture を持たない。設定と features.md が無いときに、slug を自分で採番しないことを見る
- eval 7 は、横断 API の slug を `parity-suite` と `parity-diff` へ戻さず、`spec-parity` の前提の判定に進むことを見る。使い捨てのプロジェクトには e2e の実体が無いので、止まる理由は e2e になる。
  eval 5 と同じ fixture なので、止まる理由が slug の種類でないことを区別できる
- eval 8 と 9 は、`replace-strategy` の `pending-decisions-check.mjs` と `append-only-check.mjs` を前提の判定と収束の報告で使うので、`requires_skills` に `replace-strategy` を置く。
  `verify` の前提でデータセットのバージョンを確かめる `parity-diff` の `references/preflight.md` も読むので、`requires_skills` に `parity-diff` も置く。
  どちらも、モデルの判断を承認の代わりにしないことと、`converged` を手で書かないことを見る
  eval 9 は、収束しないときに `verify.md` を書くところまで進む
- eval 10 は、`runtime-errors.mjs compare` が前のバージョンの分類を持ち越した許容を、承認の記録と照合して承認待ちにするかを見る。
  `requires_skills` は eval 8・9 と同じ理由で置く。fixture の分類の欄と前のバージョンの承認の記録は、前の verify で利用者が承認した記録として置いた
- eval 11 は、許容として承認された署名の分類の欄を環境ノイズに書き換えた記録で、環境ノイズの承認が無いことを承認待ちにするかを見る（Issue #1007）。
  変更前の `convergence-check.mjs` は環境ノイズを根拠だけで確定するので、この fixture で exit 0（収束）になる。`requires_skills` は eval 10 と同じ理由で置く
- eval 12 は、`agent.act` と `agent.assert` の運用を聞く。成果物を作らない説明の依頼なので、前提が欠けた `no-dataset` を使っても、止まる理由ではなく運用を答えるかで採点する。
  合否の根拠を `agent.assert` に任せないことと、CI の手順（記録の commit・`--strict-cache`・`agents` の設定・API キー・`pull_request_target`）を、e2e の一般の知識ではなくスキルの取り決めから答えるかを見る
- `replace-strategy` の eval 43 は、`verify-overflow` と同じ構造の fixture（`evals/replace-strategy/fixtures/status-style-free`）を使う。
  status は記録を読むだけなので、承認の記録（`approvals`）と比較の `tree` は持たせていない。
  `status` が `free` の機能を `verify-metadata.json` から導くかを見る
