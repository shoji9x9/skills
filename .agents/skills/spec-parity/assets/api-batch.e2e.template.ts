/**
 * 横断 API とバッチのスイート（雛形）— spec-parity
 *
 * このファイルは、プロジェクトへコピーして使う雛形である。コピー先は `tests/<slug>/<slug>.e2e.ts` にする。
 * `<slug>` は横断 API リソースかバッチの slug に置き換え、例のパス・期待値・バッチの起動と読み出しを、対象に合わせて書き換える。
 *
 * 1 つの要求（またはバッチの 1 回の実行）ごとに、次の 2 つを置く。
 * - 手書きの assertion: 状態コードと、仕様として確かめる欄（件数・並び・エラーの値など）
 * - expectRecord: 現行で採った記録と、応答（状態コード・正規化した応答ヘッダー・ボディ）の全体を照合する
 * 手書きの assertion だけにすると、確かめていない欄の差を見逃す。記録の照合だけにすると、記録を採り直したときに仕様の誤りを固定する。
 *
 * 記録を採る実行（現行でだけ行う）は、次のコマンドである。
 *   PARITY_RECORD=1 PARITY_RECORDS_DIR=.replace/parity/<slug>/records npx e2e run tests/<slug>/ --target=current
 */
import { readFileSync } from "node:fs";
import { expect } from "e2e";
import { apiSnapshot, expectRecord, fileDigest, pageSnapshot } from "../parity/records.ts";
import { test } from "../parity/test.ts";

// テストが使う fixture のうち、部品に渡すものだけ（形は tests/parity/records.ts の pageSnapshot が決める）
type Fx = {
  app: { baseUrl: string; open(path: string): Promise<void> };
  browser: { waitForResponse(pattern: string): Promise<unknown> };
};

test("API: 一覧の 1 ページ目", async ({ app }: Fx) => {
  const res = await apiSnapshot(app.baseUrl, "/api/items?page=1");
  expect(res.status).toBe(200);
  // ボディは種類付きの形（kind と value）で記録される（tests/parity/records.ts の bodyOf）
  expect(res.body).toMatchObject({ kind: "json", value: { page: 1 } });
  expectRecord(app.baseUrl, "items-page-1", {
    value: res,
    ignore: [{ path: "body.value.items.*.updated_at", reason: "更新した日時で、実行ごとに変わる" }],
  });
});

test("API: 存在しない id は 404", async ({ app }: Fx) => {
  const res = await apiSnapshot(app.baseUrl, "/api/items/999999");
  expect(res.status).toBe(404);
  expectRecord(app.baseUrl, "items-not-found", { value: res });
});

test("応答ヘッダー: 一覧のページ", async ({ app, browser }: Fx) => {
  const res = await pageSnapshot(browser, app, "/items");
  expect(res.status).toBe(200);
  expectRecord(app.baseUrl, "page-items-headers", { value: res });
});

// バッチ: 起動の方法と出力の読み方は、replace-strategy の references/file-io.md と measurement.md の実測に従って書き換える
test("バッチ: 使われていない項目を消す", async ({ app }: Fx) => {
  const run = await apiSnapshot(app.baseUrl, "/admin/batch/cleanup", { method: "POST" });
  expect(run.status).toBe(200);
  const after = await apiSnapshot(app.baseUrl, "/api/items?page=1");
  // バッチが書いたファイルを、復号せずにバイト列で読む（パスは実測した出力先に書き換える）
  const report = readFileSync("<バッチが書いたファイルのパス>");
  expectRecord(app.baseUrl, "batch-cleanup", {
    value: { db: after.body, report: fileDigest(report) },
    ignore: [{ path: "db.value.items.*.updated_at", reason: "更新した日時で、実行ごとに変わる" }],
  });
});
