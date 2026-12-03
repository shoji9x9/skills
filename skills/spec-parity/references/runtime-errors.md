# 操作中のエラーの記録

スイートを操作している間に出たコンソールのエラーと失敗したリクエストを、現行で採って基準にし、新側で増えていないかを比べる。
新側で画面が仕様どおりに動いても、裏で例外やリクエストの失敗が起きていれば、スイートの assertion には表れない。
現行にも同じエラーが出ていることはあるので、0 件を基準にはできない。基準にするのは「現行から増えていないか」である。

集計と比較は、同梱の [`../scripts/runtime-errors.mjs`](../scripts/runtime-errors.mjs) が行う。
このスクリプトは `parity-suite` のものと同じ中身で、署名の作り方・基準・分類の規則の原本は `parity-suite` の `references/baseline.md`「操作中のエラーのベースライン」である（ここへ転記しない）。
`spec-parity` が違うのは、記録の作り方（Playwright の fixture ではなく、e2e の結果の JSON の `appLog`）と、比べた結果の書き込み先（`verify-metadata.json`）だけである。
Playwright の記録と e2e の記録は本文が違うので、基準と比較は同じランナー（e2e）で採る。`parity-suite` の基準と混ぜない。

## 記録のしくみ

e2e は、ブラウザのコンテキストで起きた console の出力・捕まえていない例外・失敗したリクエスト・4xx と 5xx の応答を試行ごとに記録する。
記録は、結果の JSON（`.e2e/report.json`）の `attempts[].appLog` に残る（[`e2e-runner.md`](e2e-runner.md)「e2e の仕様で、雛形が前提にしていること」）。
同梱の [`../scripts/applog-records.mjs`](../scripts/applog-records.mjs) が、1 回の実行の結果の JSON から、テストごとの記録のファイルを `run-<回>/` に書く。
ページに init script を入れず、テストにも記録の処理を書かない。変換の規則（どの行をどの種類にするか）は、スクリプトの冒頭のコメントで定義する。

- ブラウザ自身が出すエラー（CSP の違反など）と、XMLHttpRequest の 4xx と 5xx も記録する。
- ページを開かないテスト（API やバッチだけを確かめるテスト）にも、空の記録を書く。記録が欠けたテストとしては扱わない。
- 結果の状態は `runtime-errors.mjs` の語彙に読み替える（`timed-out` → `timedOut`、`flaky` → `passed`）。リトライの試行の行も、同じテストの記録に足す。
- 結果の JSON に同じテストの結果が 2 つある（`--repeat-each` や複数の agent で実行した）ときは、何も書かずに exit 2 で止まる。
  記録を採る実行では使わず、回を重ねるときは e2e を実行し直し、`--run` を変えて変換する。
- 出力先の `run-<回>/` が既にあれば、何も書かずに exit 2 で止まる。採り直すときは、前の記録のディレクトリを消してから実行する。

### `appLog` で判定できないとき

`appLog` には次の制約がある（上限の値は [`e2e-runner.md`](e2e-runner.md)「e2e の仕様で、雛形が前提にしていること」）。判定できないテストは記録を書かず、`applog-records.mjs` は stderr にテストと理由を出して exit 1 で終わる。
一部の回だけで記録を書かなかったテストは、`runtime-errors.mjs` が止める（0 件の記録として通さない）。
すべての回で記録を書かなかったテストは、`summarize` が基準のテストに入れず、検出できない。そのため、`applog-records.mjs` が 0 以外で終わったら、`summarize` と `compare` に進まない（下の例は、そこで止まる）。

| 制約 | 扱い |
| --- | --- |
| 1 回の試行で残すエラーと警告の行に上限があり、超えた行を e2e が捨てる | 上限に達した試行を持つテストは、記録を書かない。エラーの多いページを直すか、テストを分けてから採り直す |
| 1 行を決まった文字数で切る | 切られて状態コードか URL を読めない network の行を持つテストは、記録を書かない。console の行と例外の行は、切られたまま記録する（`runtime-errors.mjs` は本文の先頭 300 文字で署名を作る） |
| 行がページの URL を持たず、行を記録したステップの番号だけを持つ | ページは、そのステップか、前で最も近いステップの画面の URL にする。画面の移動の直後に届いた行は、移動の後のページになることがある。現行と新側を同じ規則で変えるので、比較はそろう |

スキップしたテストは、判定できない行があっても空の記録を書く（`runtime-errors.mjs` はスキップしたテストのイベントを数えない）。

### init script と reporter で採った記録

`metadata.json` の `suite.runtime_errors` に `init_script` か `reporter` がある機能は、ページに入れた init script と reporter で記録を採っている。
それぞれのコピー先は、`tests/parity/runtime-errors-init.js` と `tests/parity/runtime-errors-reporter.ts` である。
その記録は、XMLHttpRequest の応答とブラウザ自身が出すエラーを含まないので、`appLog` から作った記録と比べると、それらが新側にだけ出た署名になる。
そのような機能は、次の順に採り直す。

1. `e2e.config.ts` から init script（`initScripts`）と reporter（`runtimeErrorsReporter`）を外す。
   `tests/parity/runtime-errors-init.js` と `tests/parity/runtime-errors-reporter.ts` を消し、`tests/parity/test.ts` は雛形 `assets/test.template.ts` からコピーし直す
2. 現行の基準を、下の「現行で基準を採る」で採り直す（前の `runtime-errors/` を消してから）
3. `metadata.json` の `suite.runtime_errors` を `{ "capture": "appLog" }` に書き換える
4. verify の比較も、新側で採り直す。前の `verify-metadata.json` の分類と承認は、同じテスト × 署名へ持ち越される

## 現行で基準を採る（suite）

スイートを `--target current` で 2 回以上実行し、実行ごとに結果の JSON を記録にする。`summarize` で `metadata.json` の `runtime_errors` に書く。

```bash
rm -rf .replace/parity/<slug>/runtime-errors
ok=1
for n in 1 2; do
  E2E_TELEMETRY_DISABLED=1 DO_NOT_TRACK=1 E2E_UPDATE_CHECK_DISABLED=1 \
  PARITY_CURRENT_UI_URL=<現行の UI の URL> npx e2e run tests/<slug>/ --target=current </dev/null
  node <spec-parity>/scripts/applog-records.mjs --report .e2e/report.json \
    --side current --slug <slug> --run $n || { ok=0; break; }
done
if [ "$ok" = 1 ]; then
node <spec-parity>/scripts/runtime-errors.mjs summarize \
  --metadata .replace/parity/<slug>/metadata.json \
  --run .replace/parity/<slug>/runtime-errors/run-1 \
  --run .replace/parity/<slug>/runtime-errors/run-2 --write
fi
```

- `tests/<slug>/` は、`metadata.json` の `suite.dir` のスイートのパスである。パスを付けないと、ほかの機能のテストの記録も基準に入る。
- `applog-records.mjs` が 0 以外で終わると、ループは止まり、後の `summarize` か `compare` は実行しない。stderr に出たテストを直してから採り直すか、`gaps.md` に未検証として残す。
- e2e は実行のたびに `.e2e/report.json` を上書きするので、実行の直後に変換する。e2e がテストの失敗で 0 以外で終わっても変換する（失敗したテストは `runtime-errors.mjs` が新側で通らなかったテストとして扱う）。
- リポジトリのルートで実行し、`--run` はルートからの相対パスで渡す。`runtime-errors.mjs` の終了コードの意味は `parity-suite` の `references/baseline.md`「操作中のエラーのベースライン」にある。
- 記録できない事情があるときだけ、`runtime_errors` に `declared: false` と `reason` を書き、`gaps.md` にも同じ文言を残す。
  そのときは、`verify` の `unverified` に `runtime_errors` を同じ理由で書く（書かないと収束しない）。

## 新側で比べる（verify）

同じスイートを `--target new` で 2 回以上実行し、`compare` の結果を `verify-metadata.json` に書く。

```bash
rm -rf .replace/parity/<slug>/new/<target>/runtime-errors
ok=1
for n in 1 2; do
  E2E_TELEMETRY_DISABLED=1 DO_NOT_TRACK=1 E2E_UPDATE_CHECK_DISABLED=1 \
  PARITY_NEW_UI_URL=<新側の UI の URL> npx e2e run tests/<slug>/ --target=new </dev/null
  node <spec-parity>/scripts/applog-records.mjs --report .e2e/report.json \
    --side new --target <target> --slug <slug> --run $n || { ok=0; break; }
done
if [ "$ok" = 1 ]; then
node <spec-parity>/scripts/runtime-errors.mjs compare \
  --metadata .replace/parity/<slug>/metadata.json --target <target> \
  --run .replace/parity/<slug>/new/<target>/runtime-errors/run-1 \
  --run .replace/parity/<slug>/new/<target>/runtime-errors/run-2 \
  --write .replace/parity/<slug>/new/<target>/verify-metadata.json \
  --tree <verify-metadata.json の new.tree>
fi
```

- `.e2e/cache/` を commit しているなら、上の実行に `--strict-cache` を付け、記録を書き換えない（[`e2e-runner.md`](e2e-runner.md)「記録を commit する」）。書き換えると `new.dirty` が `true` になる。
- `--tree` には、記録を採った新側のバージョン（verify の手順 1 で書いた `verify-metadata.json` の `new.tree`）を渡す。
  記録（`run-<回>/` のファイル）はバージョンを持たないので、`compare` は渡した値が記録を採ったときの値かを確かめられない。記録のディレクトリを消してから採り直した直後に、その `new.tree` を渡す。`compare` は、渡した値を結果の `tree` に書く。
  収束の判定は、この `tree` が `new.tree` と違う比較の結果と、`tree` を持たない比較の結果を、古い記録として採り直させる。`none` と空の値は exit 2 で受けない。
- `compare` が exit 1 で挙げた、現行に無かった署名（`new_signatures`）は、1 件ずつ要対応・許容・環境ノイズの 3 値に分類する。
  分類は `verify-metadata.json` の `runtime_errors.new_signatures[]` の `classification` に書き、`compare` を通し直す。前の分類は、同じテスト × 署名へ持ち越される。
- 許容は、利用者の承認（`approved_at` と `reason`）で確定する。承認の前は説明の付いていない署名として数える。環境ノイズには根拠（`evidence`）が要る。
  雛形のプレースホルダ（`<...>`）のままの欄は、書いていないものとして数える。
- 環境ノイズも、利用者が承認する。許容を環境ノイズに書き換えると、承認を経ずに収束できてしまうからである。
  承認したら、`classification: 環境ノイズ` と同じ `evidence` と承認した人・日時を `approvals[]` に追記する（[`design-review.md`](design-review.md)「承認の記録」）。
  収束の判定は、同じテスト × 署名・同じ新側のバージョン・同じ `evidence` の要素が `approvals[]` に無い環境ノイズを、承認待ちにする。
- 許容を承認したら、`classification: 許容` と同じ値と承認した人（`approved_by`）を承認の記録（`verify-metadata.json` の `approvals[]`）にも追記する（[`design-review.md`](design-review.md)「承認の記録」）。
  収束の判定は、次の要素が `approvals[]` に無い許容を、承認として数えない。同じテスト × 署名・同じ新側のバージョン・同じ `approved_at` と `reason` を持ち、`classification` が `許容` か無く、`approved_by` を書いた要素である。`approved_by` が雛形のプレースホルダのままなら、書いていないものとして扱う。
  同じ原因の署名をまとめて 1 回承認したときも、`approvals[]` の要素は署名（テスト × 署名）ごとに 1 件ずつ足す。
- `compare` は、前の分類を新側のバージョンを見ずに持ち越す。新側を直して記録を採り直した後に持ち越した許容と環境ノイズは、前のバージョンの承認なので、収束の判定が承認待ちにする。
  利用者に承認し直してもらい、新しいバージョンの要素を `approvals[]` に足す（許容は承認の日時を `approved_at` に書き直す）。前のバージョンの要素は消さない。
  `compare` の結果の `ok` と署名の `state` は承認の記録を見ないので、持ち越した許容と環境ノイズも `explained` として数える。収束の根拠になるかは、収束の判定の結果で決める。
- 承認の記録を持たない前の `verify-metadata.json` の許容と環境ノイズも、承認待ちになる（判定できないとして exit 2 にはしない）。利用者に承認し直してもらい、要素を追記する。
- 要対応と、新側で通らなかったテストは、`parity-replace` へ差し戻す。記録が欠けたテストと、基準に無いテストは、採り直す。
- `compare` のエラーの本文には `parity-suite` の名前が出るが、`spec-parity` では `spec-parity suite` の `summarize` と読み替える（スクリプトは同じ中身で持つので、本文を変えない）。
