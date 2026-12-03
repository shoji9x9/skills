# 横断 API とバッチ

`spec-parity` が、画面を持たない機能（`metadata.json` の `mode` が `api-resource` か `batch`）を e2e で確かめる手順を定める。
画面のある機能との違いは、応答と出力を現行の記録と照合することと、画面にだけ当てる確かめ（横のはみ出し・性能・デザインの点検・人による確認）を行わないことである。

何を特性化するか（リクエスト・レスポンス・エラー応答・応答ヘッダー・認可・並び順・ページング・副作用）と、バッチで何を捕捉するかの原本は、`parity-suite` の `references/api-batch.md` である（ここへ転記しない）。
JSON path を手書きの assertion・揮発する項目・未検証のどれかに分類し、分類していない path を残さない規律も、同じ文書に従う。
`parity-suite` の `references/api-batch.md` を読めないときは、特性化を始めずに止まる。

## 置き場所と雛形

| ファイル | 場所 | 雛形 |
|---|---|---|
| 記録と照合の部品 | `tests/parity/records.ts` | `assets/records.template.ts` |
| 応答ヘッダーの正規化 | `tests/parity/vendor/header-normalize.mjs` | `parity-suite` の `scripts/header-normalize.mjs` をそのままコピーする |
| スイート | `tests/<slug>/*.e2e.ts` | `assets/api-batch.e2e.template.ts` |
| 故障注入のテスト | `tests/<slug>/strength/*.e2e.ts` | `assets/strength-api.e2e.template.ts` |
| 現行の記録 | `.replace/parity/<slug>/records/<名前>.json` | 記録は部品が書く |

- `tests/parity/records.ts` と `header-normalize.mjs` は、機能をまたいで 1 組だけ置く。既にあれば上書きしない。
  `header-normalize.mjs` のコピーを入れ替えると、`VERSION` が変わった記録は照合の前に止まる（採り直す）。
- スイートのすべてのテストは、`tests/parity/test.ts` の `test` を import する（[`suite-authoring.md`](suite-authoring.md)「置き場所」）。

## 書き方

雛形の書き方の要点を挙げる。

- 要求は Node の `fetch` で送る。部品の `apiSnapshot` は、`app.baseUrl` から側を求め、その側の API の baseURL（`PARITY_<SIDE>_API_URL`）へ送る。
  リダイレクトは追わない。未ログインの 302 と `Set-Cookie` を採るためである。
- ログインが要る API は、要求のヘッダーに資格情報を付けて送る（[`suite-authoring.md`](suite-authoring.md)「認証」）。秘密の値はテストのコードに書かず、環境変数から読む。
- ページへの遷移の応答ヘッダーは、部品の `pageSnapshot`（e2e の `browser.waitForResponse` と `app.open`）で採る。
  e2e の `waitForResponse` は Cookie のヘッダーを返さないので、`Set-Cookie` は `apiSnapshot` で採る（<https://e2e.com/docs/reference/web#waitforresponse>）。
- 1 つの要求ごとに、手書きの assertion（状態コードと、仕様として確かめる欄）と `expectRecord` の両方を置く。
  `expectRecord` は、状態コード・正規化した応答ヘッダー・ボディの全体を現行の記録と照合する。手書きの assertion だけでは、確かめていない欄の差を見逃す。
- 応答のボディは、種類（`kind`）を付けた形で記録される。種類は `empty`・`json`・`text`・`bytes` で、JSON の値は `value` に入る（部品の `bodyOf`）。
  手書きの assertion と `ignore` の path は、この形に合わせて書く（例: `body.value.items.*.updated_at`）。
- 揮発する項目（採番した id・生成した日時）は、`expectRecord` の `ignore` に理由と一緒に書く。理由が空なら部品が止まる。
  ignore は値だけを伏せ、項目の有無の違いは残す。並び順の差を消す指定は無い。並び順が意図的な差なら、`parity-suite` の `references/api-batch.md` のとおり扱う。
- バッチは、起動（API・コマンド・スケジュールの起動の口）と出力の読み出しを、`replace-strategy` の `references/file-io.md` と `references/measurement.md` の実測に従って書く。
  DB の状態は行の配列で、書いたファイルは部品の `fileDigest`（大きさと SHA-256）で記録する。復号した文字列で記録すると、文字コードと BOM の差が消える。
- 書き込みを伴う要求とバッチは、`parity-suite` の `references/data-discipline.md` に従う（一意のプレフィックスと後始末・復元できる環境）。

## 記録を採る

現行でだけ、`PARITY_RECORD=1` を付けて 1 回実行する。部品は、新側の実行で `PARITY_RECORD=1` を受けると止まる。

```bash
E2E_TELEMETRY_DISABLED=1 DO_NOT_TRACK=1 E2E_UPDATE_CHECK_DISABLED=1 \
PARITY_RECORD=1 PARITY_RECORDS_DIR=.replace/parity/<slug>/records \
PARITY_CURRENT_UI_URL=<現行の UI の URL> PARITY_CURRENT_API_URL=<現行の API の URL> \
npx e2e run tests/<slug>/ --target=current </dev/null
```

- 記録を採った後は、`PARITY_RECORD` だけを外して現行で通し、照合が通ることを確かめてから、結果の JSON を `suite-report.json` に保存する（[`suite-authoring.md`](suite-authoring.md)「スイートを現行で通す」）。
  状態を変えるスイートは、この実行を 1 回目として、もう 1 回続けて通す。後始末が機能していないと、2 回目の照合が失敗する。
  `PARITY_RECORDS_DIR` は、記録を採る実行に限らず、スイートを実行するたび（suite の手順 4・5 と verify の手順 2・4）に渡す。無いと、部品が照合の前に止まり、テストが失敗する。
- 記録は Git に入れる。記録に秘密の値を入れない。応答ヘッダーは一覧に載るものだけが正規化を通って残り、`Set-Cookie` の値と CSP の `nonce-` は伏せられる。
  ボディや DB の行に秘密の値が入るなら、その要求を特性化の対象から外して `gaps.md` に残す。
- 横断の応答ヘッダーの一覧（`.replace/response-headers.json`）が無いときは、部品はヘッダーを記録しない（`headers: null`）。
  防御のヘッダーの有無を `gaps.md` に未検証として残し、`replace-strategy` の測定のやり直しを促す。
- スイートを変えて記録の名前や要求が変わったら、記録を採り直す。現行のバージョンが進んだときの扱いは、[`suite-authoring.md`](suite-authoring.md)「現行が進んだとき」に従う。

## 強度の確認

API の要求は Node の `fetch` で送るので、e2e の `browser.route` では書き換えられない。
故障注入のテストは、部品の `setInjection` で照合の前の値（応答・出力）を書き換え、スイートと同じ `expectRecord` が赤くなることを確かめる。
雛形の `withFault` は、書き換えの前と後で値が変わらなければ `PARITY_INJECTION_NOT_APPLIED` を投げる。書き換える欄やヘッダーが元の値に無い故障を、検出として数えないためである。

カタログに入れる故障クラスと、それぞれの注入を挙げる。機能が持たない故障クラスは、対象外として `strength.md` に書く。

| 故障クラス | 注入 |
|---|---|
| 状態コード | `status` を別の値に書き換える |
| 応答の欄（名前・値・件数・並び） | ボディの欄の名前を変える・値を変える・配列の要素を減らす・入れ替える |
| エラー応答 | エラーのボディの値を書き換える |
| 応答ヘッダー | 一覧の防御のヘッダーを外す・値を変える（そのヘッダーが付く応答の記録に当てる） |
| バッチの出力 | DB の行を足す・消す・ファイルの大きさか SHA-256 を変える |

実行と判定は、画面のある機能と同じく [`strength.md`](strength.md)「書き方と実行」に従う。`PARITY_RECORDS_DIR` も渡す。

## verify

`verify` は、画面のある機能の手順のうち、次のものだけを行う。

- 手順 1（前提の確認）・手順 2（スイートを新側で実行する）・手順 4（操作中のエラーを比べる）・手順 7（収束の判定）
- スイートを新側で実行するときも、`PARITY_RECORDS_DIR` に現行の記録のディレクトリを渡す。照合は、スイートのテストの中で行う。

手順 3（横のはみ出しと性能）・手順 5（デザインの点検）・手順 6（人による確認）は行わない。`verify-metadata.json` の `design_review` と `human_review` は `null` にし、`unverified` に `performance` を書かない。
収束の判定は、`mode` が `api-resource` か `batch` の機能で、この 4 つを判定せずに `applicable: false` を出す（[`convergence.md`](convergence.md)）。
応答と出力の差は、照合が失敗したテストとして、スイートの判定で差し戻す。
