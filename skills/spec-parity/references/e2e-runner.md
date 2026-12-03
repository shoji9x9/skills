# e2e の前提と外部への送信

`spec-parity` はスイートを e2e（<https://github.com/e2e-inc/e2e>、Apache-2.0。<https://tester.army/e2e> から転送される）で書く。
この文書は、e2e を入れて実行するまでの前提・外部へ送るデータと止め方・agent のステップの役割・`agent.act` のキャッシュ・CI での実行・Playwright との共存・確かめていないことを定める。
e2e の仕様の出典は、公式のドキュメント（<https://e2e.com/docs/llms.txt> から各ページへたどれる）である。

## バージョンと導入

- 操作中のエラーの記録には、e2e 0.24.0・`@e2e-dev/web` 0.16.1 を使った。この組が書いた結果の JSON で、`scripts/applog-records.mjs` が作る記録を確かめた。
  0.24.0 より前のバージョンの結果の JSON は確かめていないので、`applog-records.mjs` は読まずに止まる。
- Node.js は 24.8 以上（Node.js 22 なら 22.22.3 以上）が要る（出典: <https://e2e.com/docs/quickstart>）。
- 入っているかは、プロジェクトの `package.json` の devDependencies に `e2e` と `@e2e-dev/web` があり、プロジェクトに入った e2e が `--version` に答えることで確かめる。
  起動には、レジストリから取得して実行しない、プロジェクトのパッケージマネージャのコマンドを使う。
  pnpm なら `pnpm exec e2e --version`、Yarn なら `yarn e2e --version`（Plug'n'Play で `node_modules/.bin` が無くても動く）、npm なら `npx --no -- e2e --version` である。
  どれにも `E2E_TELEMETRY_DISABLED=1 DO_NOT_TRACK=1 E2E_UPDATE_CHECK_DISABLED=1` と `</dev/null` を付ける。
  `npx e2e --version` は使わない。e2e が入っていないと、非対話の実行ではレジストリから e2e を取得して実行し、終了コード 0 で通る。
  `--` を省いた `npx --no e2e --version` も使わない。npm 11.20.0 では、e2e が入っていなくても npm のバージョンを出して終了コード 0 になった。
  `pnpm exec`（pnpm 12.18.0）と `npx --no --`（npm 11.20.0）は、e2e が入っていないディレクトリで 0 以外で終わり、入っているディレクトリでは e2e のバージョンを出すことを実測で確かめた。Yarn は実測していない（出典: <https://pnpm.io/cli/exec>・<https://docs.npmjs.com/cli/commands/npx>・<https://yarnpkg.com/cli/run>）。
  どちらかが欠けていれば、成果物を作らずに止まり、導入を案内する。
  このスキルの文書の実行の例（`npx e2e run ...`）は、この確かめが通ったプロジェクトのルートで実行する形である。別のディレクトリで実行するときは、`npx --no -- e2e run ...` かパッケージマネージャのコマンドで起動する。導入は依存の追加なので、利用者の承認を得てから行う（`replace-strategy` の `references/dependency-selection.md`）。
- 導入は、プロジェクトのパッケージマネージャで `e2e` と `@e2e-dev/web` を devDependencies に足す。`npx e2e init` は設定と例のテストを書くので、既存の設定があるプロジェクトでは使わない。
  Chromium は、最初の実行が自動で取得する。取得の状態は `npx e2e doctor` で確かめる（出典: <https://e2e.com/docs/reference/cli>）。
- 確かめたバージョンより新しい e2e で、結果の JSON の `schemaVersion` が `report-1` でなくなったときは、判定のスクリプトが exit 2 で止まる。形が変わったので、スクリプトを直すまで判定しない。

## 外部へ送るデータと止め方

e2e の実行は、次の 3 つの宛先に接続しうる（出典: <https://e2e.com/docs/reference/security>・<https://e2e.com/docs/telemetry>）。

| 宛先 | 送るもの | 止め方 |
|---|---|---|
| テレメトリ（`eu.i.posthog.com`） | 匿名の利用状況。デフォルトで送る | `E2E_TELEMETRY_DISABLED=1` か `DO_NOT_TRACK=1` |
| 更新の確認（`registry.npmjs.org`） | 端末から実行したときの新しいリリースの確認（1 日に 1 回まで） | `E2E_UPDATE_CHECK_DISABLED=1`（`E2E_TELEMETRY_DISABLED=1` でも止まる） |
| モデルの提供元 | `agent.act` などの agent のステップの指示・画面のアクセシビリティツリー・URL。モデルが求めたときや `vision` を付けたステップでは、マスクしたスクリーンショットも送る | agent のステップを使わない（agent を使わないテストは、モデルの設定なしで通る） |

- このスキルが起動する e2e の実行には、必ず `E2E_TELEMETRY_DISABLED=1 DO_NOT_TRACK=1 E2E_UPDATE_CHECK_DISABLED=1` を付ける。CI の設定にも同じ環境変数を書くよう案内する。
- agent のステップの使い方は、下の「agent のステップの役割」に従う。
  使うときは、モデルの提供元へ画面の内容を送ることを、判断の材料（送る内容・提供元）と一緒に利用者に確かめ、承認を `metadata.json` の `runner.agent_steps_approval` の場所に残す。
  承認が無い間は agent のステップを書かない。テストのデータに秘密の値を入れない（e2e は秘密の値を文字列で伏せるが、スクリーンショットで伏せるのは入力欄の一部だけである）。

## agent のステップの役割

現行と同じ振る舞いかの合否は、ロケータと値の assertion で決める。agent のステップの判定を、合否の根拠にしない。

| ステップ | 使ってよいところ | 合否への使い方 |
|---|---|---|
| ロケータの操作と assertion（`click`・`fill`・`expect(locator)`） | スイート・強度の確認・横のはみ出し・性能 | 合否を決める |
| `agent.act` | スイートの操作 | 合否に使わない。後に、操作の結果を確かめるロケータの assertion を置く |
| `agent.assert` | `verify` のデザインの点検で、新側の UI が自然かを確かめるテスト（スイートの外に置く） | 合否に使わない。失敗した判定は、デザインの点検の指摘の候補にする（[`design-review.md`](design-review.md)「`agent.assert` の判定を候補にする」） |
| `agent.extract`・`agent.waitFor` | 使わない | — |

- `agent.assert` はキャッシュの対象外で、実行のたびにモデルを呼ぶ（<https://e2e.com/docs/cache>）。判定は実行ごとに揺れうる。
- `agent.act` が目的に届かないと、ステップ自身が失敗する。この失敗はモデルの判断で決まるので、`strength-check.mjs` は強度の確認の検出に数えない（数えるのは `ASSERTION_FAILED` だけ。[`strength.md`](strength.md)）。
  注入した故障で `agent.act` だけが失敗するなら、その操作をロケータの操作で書き直す。

## `agent.act` のキャッシュ

agent のステップを使う場合だけ関係する。出典は <https://e2e.com/docs/cache> で、再生は e2e 0.24.0・`@e2e-dev/acp` 0.1.3（Claude Code のアダプタ）で実測した。

- 確かめが通った `agent.act` の操作は、`.e2e/cache/` に JSON で記録され、次の実行でモデルを呼ばずに再生される。記録はテスト・target・指示・引数・agent ごとに分かれる。
  current と new は別の target なので、現行で記録した操作は新側で再生されない。
- 記録は、後の確かめが通ったときだけ書かれる。確かめに数えるのは、ロケータの assertion・`locator.waitFor()`・`agent.assert` などである。スイートでは、ロケータの assertion で確かめる。
- 端末ではデフォルトで読み書きし、`CI` が設定された実行では読むだけになる。
- `--strict-cache` は、記録があって再生できなかったステップ（操作先が変わったなど）を、モデルを呼ばずに `REPLAY_STALE`（終了コード 2）で止める。
  記録が無いステップは止めず、モデルで実行する。`--strict-cache` の実行は、記録を書きも消しもしない。
- 再生で、副作用のある操作が重なることがあった（実測で、保存を 2 回押した）。`agent.act` の後のロケータの assertion で、結果の件数や状態まで確かめる。
- 記録には、入力した値がそのまま残る。`Secret` で渡した値（`credentials` のパスワードと `secrets.get()` の値）だけは、名前だけが残る。
  秘密の値（ID・パスワード・トークン）は、`e2e.config.ts` の `credentials` か `secrets` に宣言し、値を環境変数（`E2E_USER_<NAME>_PASSWORD`・`E2E_SECRET_<NAME>`）で渡す（<https://e2e.com/docs/authentication>）。
  `agent.act` には `params: { key: secrets.get("<name>") }` の形で渡し、文字列で渡さない。
- キャッシュの再生は合否の根拠にしない。再生が失敗したステップはモデルに引き継がれるので、同じテストでも実行ごとにモデルを呼ぶかが変わる。

### 記録を commit する

CI で `agent.act` を実行するなら、`.e2e/cache/` を commit して、CI では読むだけにする。CI はモデルを呼ばずに再生でき、記録が古くなったことを `--strict-cache` で検出できる。
CI で実行しないなら、commit しない（`npx e2e init` は `.e2e/cache/` を `.gitignore` に足す）。

- commit するのは `.e2e/cache/` だけである。結果の JSON・失敗したときのスクリーンショット（`.e2e/` のほかの場所）は commit しない。`.gitignore` は `.e2e/*` と `!.e2e/cache/` の形にする。
- commit する前に、記録に秘密の値が残っていないかを読む。記録はテストのコードと同じく、PR でレビューする。
- 記録は、`--strict-cache` を付けない端末の実行で作り直す。作り直した記録を commit してから、その記録で CI を実行する。
- `.e2e/cache/` が新側の作業ツリーの中にあると、記録を書き換えた実行の後は `new.dirty` が `true` になる。
  `parity-replace` の green と `verify` の記録に使う実行には `--strict-cache` を付け、記録を書き換えない。記録を作り直したら commit し、green を記録し直す。

## CI での実行

CI で e2e のスイートを実行するときは、次の形にする（出典: <https://e2e.com/docs/ci>・<https://e2e.com/docs/cache#fail-on-a-stale-recording>）。

```bash
E2E_TELEMETRY_DISABLED=1 DO_NOT_TRACK=1 E2E_UPDATE_CHECK_DISABLED=1 CI=1 \
  npx e2e run tests/<slug>/ --target=<target> --strict-cache </dev/null
```

- `CI=1` でキャッシュを読むだけにし、`--strict-cache` で古くなった記録を止める。記録の作り直しは CI で行わない。
- スイートのパス（`tests/<slug>/`）を付け、`agent.assert` を使うデザインの点検のテストを実行しない。毎回モデルを呼び、費用がかかるからである。
- `e2e.config.ts` の `agents` の設定を、CI でも残す。実測では、`agents` の設定が無いと、記録があっても再生されずに `MODEL_UNAVAILABLE` で止まった。
  設定を残してモデルを使えないとき（アダプタの実行ファイルが無いなど）は、記録があれば再生で通り、記録が無いステップは `MODEL_PROVIDER_FAILED` で失敗した。
- 記録が無いステップはモデルで実行されるので、モデルを使う CI では、モデルの認証に API キーを使う。Claude Code のログインは CI では使えない（<https://e2e.com/docs/subscriptions>「CI」）。
  API キーは CI の Secrets に置いて、環境変数で渡す（Claude Code のアダプタなら `ANTHROPIC_API_KEY`）。費用の上限を提供元で設定できるなら設定する。
- API キーと秘密の値（`E2E_SECRET_*`・`E2E_USER_*`）を渡すジョブを、信頼できない PR のコードで実行しない。GitHub Actions なら `pull_request_target` では実行しない。
  ジョブに渡したキーは、テスト・設定・依存のコードのすべてから読めるからである（<https://e2e.com/docs/ci>「Model credentials」）。
- テレメトリと更新の確認を止める環境変数は、CI のジョブの `env` にも書く。

### コーディングエージェントのアダプタ

Claude Code や Codex でモデルを動かすときは、`@e2e-dev/acp` と各エージェントのアダプタを devDependencies に足す（<https://e2e.com/docs/subscriptions>「Use your coding agent」）。
Claude Code のアダプタは `@agentclientprotocol/claude-agent-acp` である。

- `@e2e-dev/acp` のバージョンは、範囲（`^`）で書かずに固定する。`@e2e-dev/acp` 0.1.4 以降は e2e 0.25 以上を求める。e2e 0.24.0 と組で確かめたのは `@e2e-dev/acp` 0.1.3 である。
  e2e を上げるときは、`@e2e-dev/acp` も同じ変更で上げ、組で確かめる。
- `agent.waitFor` と `agent.extract` は、アダプタでは動かず、`agents` の `model` が要る。このスキルではどちらも使わない。

## Playwright との共存

- e2e は `e2e.config.ts` を読み、デフォルトで `tests/**/*.e2e.ts` を集める。Playwright（`*.spec.ts`・`*.test.ts`）と同じプロジェクトに置いても、互いのテストを集めない（実測で確かめた）。
- `@e2e-dev/web` は自分の `playwright-core` を固定して持つ。プロジェクトに `@playwright/test` があると、`playwright-core` と Chromium が 2 組になる（ディスクと取得の時間が増える）。
- 既存の Playwright のスイート（`parity-suite` のものを含む）は動かさない。`style_policy: free` の機能のスイートだけを e2e で書く。

## e2e の仕様で、雛形が前提にしていること

次は実測で確かめた。雛形と判定のスクリプトは、これを前提に書いている。

- fixture は `{ screen, app, browser, agent, platform, session }` を受け取る。
- `targets` で同じテストを複数の URL に当て、`--target <name>` で選ぶ。テストの中では target の名前を読めないので、`app.baseUrl` から対応表で側を求める（`assets/sides.template.ts`）。
- `afterEach` と fixture は、テストの名前と状態を受け取らない。テストの名前と状態は、結果の JSON から読む。
- 結果の JSON（`.e2e/report.json` か `--reporter json`）は `{ schemaVersion, run: { results[], summary } }` で、選ばれなかったテストも `selected: false` で入る。
  結果の状態は `passed`・`flaky`・`failed`・`timed-out`・`interrupted`・`skipped` である。終了コードは、テストの失敗が 1、設定の誤りが 2 である。
- 結果の JSON は、試行ごとに、ブラウザのコンテキストで起きた console の出力・捕まえていない例外・失敗したリクエスト・4xx と 5xx の応答を `attempts[].appLog` に残す。
  1 行は `source`（`console`・`error`・`network`・`system`）・`level`（`error`・`warning`・`info`）・`text`・`step`（行を記録したステップの番号）を持ち、ページの URL を持たない。
  1 回の試行で残すのは、エラーと警告が 200 行・情報が 100 行までで、超えた行は捨てる。1 行は 300 文字で切り、末尾を「…」にする。何も記録しなかった試行には `appLog` が無い。
  ページの移動で取り消したリクエスト・`/favicon.ico` の 404・Chromium の「Failed to load resource」の console の行は記録しない（同じ失敗は network の行で記録する）。
  直列のグループのテストは、試行の記録を `run.serialGroups[].attempts[].members[]` に持つ。
  出典は、e2e 0.24.0・`@e2e-dev/core` 0.24.0・`@e2e-dev/web` 0.16.1 の配布物（結果の JSON の型の定義・`APP_LOG_LIMITS`・`MAX_EVENT_DETAIL_CHARS`・`app-log.js`）である。
- aria スナップショットと、console・pageerror のイベントは無い。前者は role ごとの assertion で、後者は結果の JSON の `appLog` で代わりにする。
- 幅は `web({ viewport })` か `browser.setViewport()` で決め、`browser.evaluate` で `scrollWidth` と `clientWidth` を読める。
- 故障注入には `browser.route(...)` の `fulfill` と `browser.evaluate` を使える。失敗したテストの最後の試行のエラーは、`attempts[].error.code` に `ASSERTION_FAILED` などで入る。
- テストが失敗すると、e2e は失敗した時点の画面のスクリーンショットを `.e2e/results/` に残す。これは失敗の調査のためのもので、比較には使わない。
- `--repeat-each <n>` は、選ばれたテストを n 回、それぞれ別の結果（`repeat` が 0〜n-1）として実行する。e2e は試行ごとにブラウザのコンテキストを作り直すので、性能の採取は 1 回の試行で 1 回だけ読み込む（[`performance.md`](performance.md)）。

## 確かめていないこと

次は実測していない。スイートがこれに当たるときは、`gaps.md` と `verify-metadata.json` の `unverified` に残し、確認済みにしない。

- リトライとタイムアウトのときの `appLog`。型の定義では試行ごとに残るが、実測していない
- iframe・別のタブ・worker のエラーと、通信の失敗（`net::ERR_*`）が `appLog` に残るか
- Chromium 以外のブラウザ
- `agent.act` の再生と CI での実行のうち、Claude Code のアダプタ以外のモデル（Codex のアダプタ・API の提供元）と、API キーで認証した CI の実行
- 認証のうち、Cookie でログインする形のほか（トークンを localStorage や IndexedDB に置くログイン・ワンタイムコードを使うログイン・実行の途中でログインの状態の有効期限が切れる場合）。
  Cookie でログインする形だけを実測した。ほかの形でログインの状態を保てないと、ログインの後の画面のテストが通らないか、ログインの画面の記録で通る
