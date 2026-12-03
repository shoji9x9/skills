# 性能

`style_policy: free` でも、性能（初期表示の読み込みの速さとレイアウトの揺れ。LCP・CLS・TBT 相当・TTFB）は現行と比べる。
新側の見た目が自由になっても、新側だけが目に見えて遅い・読み込み中にレイアウトが揺れる、という回帰はスイートにも横のはみ出しにも表れないからである。

比べ方は `parity-suite` と同じで、`suite` で現行をページ × 幅ごとに同じ条件で繰り返し測った分布を基準にし、`verify` で新側を同じ機械・同じブラウザで測って、許容幅を超えた悪化だけを要対応にする。
集計と比較の規則（許容幅の下限・環境の指紋・判定できない組）は、同梱の [`../scripts/perf-stats.mjs`](../scripts/perf-stats.mjs) で定義する。このスクリプトは `parity-suite` のものと同じ中身である。
下限を変えるときの書き方と履歴は `parity-suite` の `references/baseline.md`「性能のベースラインとノイズ基準値」に従う（ここへ転記しない。読めないときは下限をデフォルトのまま使う）。

採るのは、利用者のプロジェクトにコピーした `tests/<slug>/perf.e2e.ts`（雛形は `assets/perf.e2e.template.ts`）である。
e2e には 1 つのテストの中でコンテキストを作り直す方法が無いので、テストを `--repeat-each` で繰り返し、試行ごとに作り直されるコンテキスト（キャッシュの無い状態）で 1 回ずつ読み込む。
雛形は 1 回ごとに `perf-runs/` へ 1 ファイルを書き、同梱の [`../scripts/perf-records.mjs`](../scripts/perf-records.mjs) が結果の JSON と突き合わせて採取（`perf-samples.json`）にまとめる。

## 採取の規則

- 組は、`metadata.json` の `capture_conditions` のページ × 幅（[`overflow.md`](overflow.md) で記録した、現行が保証している幅）である。測った記録からは作らない。
  `perf-stats.mjs` の組の名前は、ページの path と「<幅>x<高さ>」にする。`perf-records.mjs` が、この組の定義を `perf-metadata.json` の `capture_conditions` に書く。
- ログインが要るページは、雛形の `SESSION_ROLE` に、スイートの `test.setup` で保存したロール名を書く（[`suite-authoring.md`](suite-authoring.md)「認証」）。
  e2e は、選んだテストが使うセッションの setup を、別のファイルにあっても実行する。
  雛形は、開いたページの path と query が測るはずのページと違えば（ログインの画面へ移されたなど）、テストを失敗させて記録を書かない。
- 1 回目はウォームアップとして捨てる。`--repeat-each` は 6 以上にする（ウォームアップを除いて 5 回以上）。デフォルトは 11（10 回）にする。
- `perf-records.mjs` は、次のどれかに当たると採取を書かずに exit 1 にする。採り直す。
  - 組のテストが、どの repeat でも 1 回の試行で `passed` になっていない（`--retries=0` で採る）。組によって回数が違う
  - 組ごとの記録の数が、通った回数と違う
  - 記録の時刻が、結果の JSON の実行の外にある。または、side・slug・target が違う記録や、`capture_conditions` に無い組の記録がある（前の実行の記録が残っている。採る前に `perf-runs/` を消す）
  - 記録の時刻が互いに重なる（`--workers=1` で採る。並列に読み込むと互いの値を遅くする）
  - 記録によって環境（ブラウザ・コンテキストの設定・置き場所・機械・待つ時間）が違う。User-Agent が Chromium 系でない
- 環境の指紋（ブラウザとバージョン・headless か・置き場所・コンテキストの設定・e2e と `@e2e-dev/web` のバージョン・機械）は採取に残る。
  `perf-stats.mjs compare` は、現行と新側で指紋が 1 つでも違えば比べない（`env_mismatch`）。同じ機械で、同じ e2e のバージョンで採る。

## 現行の基準を採る（suite）

`capture_conditions.viewports` を [`overflow.md`](overflow.md) の手順で決めた後に採る。幅を変えたら採り直す。

```bash
rm -rf .replace/parity/<slug>/perf-runs
E2E_TELEMETRY_DISABLED=1 DO_NOT_TRACK=1 E2E_UPDATE_CHECK_DISABLED=1 \
PARITY_PERF_CAPTURE=1 PARITY_SLUG=<slug> PARITY_CURRENT_UI_URL=<現行の UI の URL> \
npx e2e run tests/<slug>/perf.e2e.ts --target=current --workers=1 --retries=0 --repeat-each=11 --output=.e2e/perf </dev/null
node <spec-parity>/scripts/perf-records.mjs --report .e2e/perf/report.json --side current --slug <slug> &&
node <spec-parity>/scripts/perf-stats.mjs summarize \
  --metadata .replace/parity/<slug>/perf-metadata.json \
  --samples .replace/parity/<slug>/perf-samples.json --write
```

- リポジトリのルートで実行する。`--samples` はルートからの相対パスで渡す（`perf-metadata.json` の `performance.samples` にそのまま残り、収束の判定がこのパスで読む）。
- `perf-records.mjs` が exit 0 でなければ、`summarize` に進まない。
- `perf-metadata.json`・`perf-samples.json` は Git に入れる。`perf-runs/` と `.e2e/`（`.e2e/cache/` の扱いは [`e2e-runner.md`](e2e-runner.md)「記録を commit する」）は commit しない。
- 基準を採らないのは、比べられない事情があるときだけである。例は、現行を測る環境で Chromium 系のブラウザを使えないとき・現行と新側を同じ機械で測れないとき・現行の性能が実行ごとに大きく揺れて許容幅が意味を持たないときである。
  そのときは `perf-metadata.json` を作らず、理由を `gaps.md` に書く。`verify` では、同じ理由を `verify-metadata.json` の `unverified` に `performance` として書く。

## 新側を比べる（verify）

```bash
rm -rf .replace/parity/<slug>/new/<target>/perf-runs
E2E_TELEMETRY_DISABLED=1 DO_NOT_TRACK=1 E2E_UPDATE_CHECK_DISABLED=1 \
PARITY_PERF_CAPTURE=1 PARITY_SLUG=<slug> PARITY_NEW_TARGET=<target> PARITY_NEW_UI_URL=<新側の UI の URL> \
npx e2e run tests/<slug>/perf.e2e.ts --target=new --workers=1 --retries=0 --repeat-each=11 --output=.e2e/perf </dev/null
node <spec-parity>/scripts/perf-records.mjs --report .e2e/perf/report.json --side new --slug <slug> \
  --target <target> --tree <new.tree> &&
node <spec-parity>/scripts/perf-stats.mjs compare \
  --metadata .replace/parity/<slug>/perf-metadata.json \
  --samples .replace/parity/<slug>/new/<target>/perf-samples.json --target <target> \
  --write .replace/parity/<slug>/new/<target>/verify-metadata.json
```

- `--tree` には、`verify-metadata.json` の `new.tree` を渡す。採取に残り、収束の判定が古い採取を数えないために使う。
- `compare` が exit 1 で `regressed` に挙げた組は、要対応として `parity-replace` へ差し戻す。環境の違い・判定できない組・古い基準は、採り直す。
- 現行の `perf-metadata.json` が無ければ、`compare` を実行せず、`gaps.md` と同じ理由を `unverified` に `performance` として書く。

## 収束の判定

`convergence-check.mjs` は、`perf-metadata.json` の `performance.declared` が `true` のときだけ性能を判定に入れる。
`verify-metadata.json` の `performance` を信じず、新側の採取を `perf-stats.mjs compare` で比べ直す。
比べた後に採取が変わった（`new_samples_sha256` が違う）・採取の `tree` が `new.tree` と違う・`metadata.json` の `capture_conditions` が基準を採った組と違う・`compare` が通らない、のどれかなら収束しない。
基準が無い（`perf-metadata.json` が無いか、`declared` が `true` でない）ときは、`unverified` に `performance` が理由付きで載っていることを求める。
