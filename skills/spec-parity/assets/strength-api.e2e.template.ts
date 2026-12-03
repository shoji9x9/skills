/**
 * 横断 API とバッチの故障注入のテスト（雛形）— spec-parity
 *
 * このファイルは、プロジェクトへコピーして使う雛形である。コピー先は `tests/<slug>/strength/faults.e2e.ts` にする。
 * 例の要求と書き換えを、スイートのテストに合わせて書き換える。
 *
 * API の要求は Node の fetch で送るので、browser.route では書き換えられない。
 * そこで、tests/parity/records.ts の setInjection で、照合の前の値（応答・出力）を書き換える。
 * 書き換えた値に、スイートと同じ assertion と expectRecord を当て、赤くなることを確かめる。
 * 注入が値に届いたかは、書き換えの前と後の値が違うことで確かめる。同じなら（書き換える欄やヘッダーが元から無いなど）、
 * PARITY_INJECTION_NOT_APPLIED を含むエラーを投げる。
 * テストは PARITY_STRENGTH=1 の実行でだけ作る。それ以外の実行（スイートの green の確認）では、結果に出ない。
 */
import { apiSnapshot, expectRecord, pageSnapshot, setInjection } from "../../parity/records.ts";
import { test } from "../../parity/test.ts";

type Fx = {
  app: { baseUrl: string; open(path: string): Promise<void> };
  browser: {
    waitForResponse(
      pattern: string,
    ): Promise<{ status: number; headers: Readonly<Record<string, string>> }>;
  };
};

// tests/parity/records.ts の Ignore と同じ形（照合から外す項目）。records.ts は型を宣言していないモジュールとして読まれるので、型を import できない
type Ignore = { path: string; reason: string };

// tests/parity/records.ts の Snapshot と同じ形（記録と照合する値）
type Snapshot = Record<string, unknown>;

function notApplied(what: string): never {
  throw new Error(`PARITY_INJECTION_NOT_APPLIED ${what}`);
}

/** 照合する値を採る手順と、その記録の名前・除外。スイートのテストと同じものを書く。 */
type Check = { name: string; take: () => Promise<Snapshot>; ignore?: Ignore[] };

/** 書き換えを当て、値が変わったことを確かめてから、スイートと同じ照合をする。 */
async function withFault(
  baseUrl: string,
  check: Check,
  fault: (value: Snapshot) => Snapshot,
): Promise<void> {
  setInjection((_name: string, value: Snapshot) => {
    const changed = fault(value);
    if (JSON.stringify(changed) === JSON.stringify(value))
      notApplied("書き換えで値が変わらない（書き換える欄やヘッダーが元の値に無い）");
    return changed;
  });
  try {
    const value = await check.take();
    expectRecord(baseUrl, check.name, { value, ignore: check.ignore });
  } finally {
    setInjection(null);
  }
}

const list = (app: Fx["app"]): Check => ({
  name: "items-page-1",
  take: () => apiSnapshot(app.baseUrl, "/api/items?page=1"),
  ignore: [{ path: "body.value.items.*.updated_at", reason: "更新した日時で、実行ごとに変わる" }],
});

const page = (app: Fx["app"], browser: Fx["browser"]): Check => ({
  name: "page-items-headers",
  take: () => pageSnapshot(browser, app, "/items"),
});

// 書き換えのために、オブジェクトの欄を浅くコピーする。
// オブジェクトでない値（一覧が無いときの headers: null・配列や文字列のボディ）は、空のオブジェクトに置き換えると値が変わって赤くなり、
// 書き換える欄が無いのに検出として数えてしまう。そのため、注入が届かなかったものとして扱う。
function fieldsOf(v: unknown, what: string): Record<string, unknown> {
  if (typeof v !== "object" || v === null || v instanceof Array)
    notApplied(`${what} がオブジェクトでない（書き換える欄が無い）`);
  return Object.fromEntries(Object.entries(v));
}

if (process.env.PARITY_STRENGTH === "1") {
  test("対照: 注入しないと通る", async ({ app, browser }: Fx) => {
    for (const check of [list(app), page(app, browser)])
      expectRecord(app.baseUrl, check.name, { value: await check.take(), ignore: check.ignore });
  });

  // 状態コード
  test("故障: 状態コードを変える", async ({ app }: Fx) => {
    await withFault(app.baseUrl, list(app), (v) => ({ ...v, status: 500 }));
  });

  // 応答の欄
  test("故障: 応答の欄の名前を変える", async ({ app }: Fx) => {
    await withFault(app.baseUrl, list(app), (v) => {
      const body = fieldsOf(v.body, "body");
      const { page, ...rest } = fieldsOf(body.value, "body.value");
      return { ...v, body: { ...body, value: { ...rest, pageNumber: page } } };
    });
  });

  // 応答ヘッダー。そのヘッダーが付く応答（一覧の responses）の記録に当てる。
  // 一覧が無く headers が null のときは、この故障を計画に入れず、gaps.md に未検証として残す。
  test("故障: 防御の応答ヘッダーを外す", async ({ app, browser }: Fx) => {
    await withFault(app.baseUrl, page(app, browser), (v) => {
      const { "x-content-type-options": _removed, ...rest } = fieldsOf(v.headers, "headers");
      return { ...v, headers: rest };
    });
  });
}
