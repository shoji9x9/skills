/**
 * 横断 API とバッチの記録と照合（雛形）— spec-parity
 *
 * このファイルは、プロジェクトへコピーして使う雛形である。コピー先は `tests/parity/records.ts` にする。
 * 横断 API（mode: api-resource）とバッチ（mode: batch）のテストは、応答や出力をこのファイルの expectRecord に渡す。
 *
 * - PARITY_RECORD=1 の実行（現行でだけ行う）は、渡した値を PARITY_RECORDS_DIR の `<name>.json` に記録する。
 * - それ以外の実行（現行と新側の green の確認・故障注入）は、記録と照合する。違えば e2e の assertion が失敗する。
 *   照合から外すのは、ignore に理由付きで書いた揮発する項目（生成日時・採番した id など）だけである。
 * - 応答ヘッダーは、横断の応答ヘッダーの一覧（.replace/response-headers.json）に載るものだけを、parity-suite の
 *   header-normalize.mjs で正規化して記録する。コピーは `tests/parity/vendor/header-normalize.mjs` に置く。
 *   一覧が無い（NoHeaderListError）ときは、ヘッダーを記録せず、headers を null にする（gaps.md に未検証として残す）。
 * - 故障注入のテストは、setInjection で照合の前の値を書き換え、照合が赤くなることを確かめる。
 *
 * 読む環境変数は、次のとおりである。
 *   PARITY_RECORDS_DIR  記録のディレクトリ（.replace/parity/<slug>/records）。無ければテストを止める
 *   PARITY_RECORD       1 なら記録する。新側の実行では記録しない（止める）
 *   PARITY_HEADER_LIST  横断の応答ヘッダーの一覧のパス（デフォルトは .replace/response-headers.json）
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "e2e";
import { apiOf, sideOf } from "./sides.ts";
import {
  NoHeaderListError,
  VERSION as HEADER_NORMALIZE_VERSION,
  loadHeaderList,
  normalizeHeaders,
} from "./vendor/header-normalize.mjs";

/** 記録の形のバージョン。形を変えたら上げ、記録を採り直す。 */
export const RECORD_FORMAT = "spec-parity-record/1";

/** 照合から外す項目。path はドット記法で、`*` は配列の要素とオブジェクトの値をすべてたどる。 */
export type Ignore = { path: string; reason: string };

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

export type Snapshot = { [key: string]: Json };

let headerList: Set<string> | null | undefined;

function headers(raw: { name: string; value: string }[]): Json {
  if (headerList === undefined) {
    try {
      headerList = loadHeaderList(
        process.env.PARITY_HEADER_LIST ?? ".replace/response-headers.json",
      );
    } catch (e) {
      if (!(e instanceof NoHeaderListError)) throw e;
      headerList = null;
    }
  }
  if (headerList === null) return null;
  const normalized: Json = normalizeHeaders(raw, headerList);
  return normalized;
}

function headerPairs(h: Headers): { name: string; value: string }[] {
  const pairs: { name: string; value: string }[] = [];
  h.forEach((value, name) => {
    if (name !== "set-cookie") pairs.push({ name, value });
  });
  for (const value of h.getSetCookie()) pairs.push({ name: "set-cookie", value });
  return pairs;
}

// ボディは、種類（kind）を付けた形で記録する。
// 種類を付けないと、空のボディと JSON の null が同じ記録になる。JSON の文字列と、同じ内容のテキストのボディも同じになる。
// 種類は次の 4 つである。
//   empty … ボディが無い。
//   json  … 1 つの JSON 文書（isJsonDocument）を解析した値を value に持つ。
//   text  … UTF-8 として読める JSON 以外のボディを value に持つ。
//   json と text は、先頭の UTF-8 の BOM の有無を bom に持ち、BOM を取り除いてから解析する（Response.json() と同じく BOM 付きの JSON を読む）。
//   bytes … UTF-8 として読めないボディ（バイナリ・別の文字コード）の size と sha256 を持つ。
//           text() は不正なバイトを置換文字に変え、違う出力を同じ記録にするので、バイト列から求める。
async function bodyOf(res: Response): Promise<Json> {
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.length === 0) return { kind: "empty" };
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return { kind: "bytes", size: bytes.length, sha256: sha256(bytes) };
  }
  const bom = text.startsWith("\uFEFF");
  const content = bom ? text.slice(1) : text;
  if (!isJsonDocument(res.headers.get("content-type")))
    return { kind: "text", bom, value: content };
  const parsed: Json = JSON.parse(content);
  return { kind: "json", bom, value: parsed };
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

// 1 つの JSON 文書を返すメディアタイプ（application/json と、+json で終わるもの）だけを解析する。
// application/x-ndjson のように複数の文書を並べる形は、文字列のまま記録する。
function isJsonDocument(contentType: string | null): boolean {
  const type = (contentType ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  return type === "application/json" || type.endsWith("+json");
}

/**
 * API を呼び、記録と照合する値を返す。リダイレクトは追わない（未ログインの 302 と Set-Cookie を採るため）。
 * app.baseUrl から側を求め、その側の API の baseURL（PARITY_*_API_URL）へ送る。
 */
export async function apiSnapshot(
  baseUrl: string,
  path: string,
  init: { method?: string; body?: Json; headers?: Record<string, string> } = {},
): Promise<Snapshot> {
  const method = init.method ?? "GET";
  // baseURL のパス（/v1 など）は残し、末尾の / と path の先頭の / を 1 つにそろえる（現行と新側で末尾の / の有無が違っても同じ要求にする）
  const url = `${String(apiOf(baseUrl)).replace(/\/+$/u, "")}/${path.replace(/^\/+/u, "")}`;
  const res = await fetch(url, {
    method,
    redirect: "manual",
    headers: {
      ...(init.body === undefined ? {} : { "content-type": "application/json" }),
      ...init.headers,
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  return {
    request: { method, path, body: init.body ?? null },
    status: res.status,
    headers: headers(headerPairs(res.headers)),
    body: await bodyOf(res),
  };
}

/**
 * ページへの遷移の応答（状態コードと応答ヘッダー）を採る。e2e の waitForResponse は Cookie のヘッダーを返さないので、
 * Set-Cookie は apiSnapshot（fetch）で採る。
 */
export async function pageSnapshot(
  browser: {
    waitForResponse(
      pattern: string,
    ): Promise<{ status: number; headers: Readonly<Record<string, string>> }>;
  },
  app: { open(path: string): Promise<void> },
  path: string,
): Promise<Snapshot> {
  const [res] = await Promise.all([browser.waitForResponse(`**${path}`), app.open(path)]);
  return {
    request: { method: "GET", path, body: null },
    status: res.status,
    headers: headers(Object.entries(res.headers).map(([name, value]) => ({ name, value }))),
  };
}

/** バッチが書いたファイルを、バイト列の大きさと SHA-256 で記録する（復号すると文字コードと BOM の差が消える）。 */
export function fileDigest(bytes: Uint8Array): Json {
  return { size: bytes.length, sha256: sha256(bytes) };
}

let injection: ((name: string, value: Snapshot) => Snapshot) | null = null;

/** 故障注入のテストだけが使う。照合の前の値を書き換える。テストの終わりに null に戻す。 */
export function setInjection(fn: ((name: string, value: Snapshot) => Snapshot) | null): void {
  injection = fn;
}

function recordsDir(): string {
  const dir = process.env.PARITY_RECORDS_DIR;
  if (!dir) throw new Error("PARITY_RECORDS_DIR が無い（.replace/parity/<slug>/records を渡す）");
  return dir;
}

// 揮発する項目を "(ignored)" に置き換える。両側に同じ置き換えを当てるので、値の違いだけが消え、項目の有無の違いは残る。
// path の文法は parity-diff の json-normalize-diff.mjs の --ignore と同じで、項目を消さずに置き換える点だけが違う。
function maskPath(node: unknown, segs: string[]): void {
  const [head, ...rest] = segs;
  if (head === undefined || typeof node !== "object" || node === null) return;
  for (const key of head === "*" ? Object.keys(node) : [head]) {
    if (!Object.hasOwn(node, key)) continue;
    if (rest.length === 0) Reflect.set(node, key, "(ignored)");
    else maskPath(Reflect.get(node, key), rest);
  }
}

function withoutIgnored(value: unknown, ignore: Ignore[]): unknown {
  const copy: unknown = JSON.parse(JSON.stringify(value));
  for (const i of ignore) maskPath(copy, i.path.split("."));
  return copy;
}

/**
 * 値を記録するか、記録と照合する。name は記録のファイルの名前（英数字・`.`・`_`・`-`）。
 * ignore の reason が空なら止める（理由の無い除外で、差を消さない）。
 */
export function expectRecord(
  baseUrl: string,
  name: string,
  { value, ignore = [] }: { value: Snapshot; ignore?: Ignore[] },
): void {
  if (!/^[A-Za-z0-9._-]+$/u.test(name)) throw new Error(`記録の名前に使えない文字がある: ${name}`);
  for (const i of ignore)
    if (!i.reason.trim()) throw new Error(`ignore の reason が空: ${name} ${i.path}`);
  const file = join(recordsDir(), `${name}.json`);
  if (process.env.PARITY_RECORD === "1") {
    if (sideOf(baseUrl) !== "current")
      throw new Error("記録は現行でだけ採る（PARITY_RECORD=1 を新側で使わない）");
    mkdirSync(recordsDir(), { recursive: true });
    const doc = { format: RECORD_FORMAT, header_normalize: HEADER_NORMALIZE_VERSION, name, value };
    writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`);
    return;
  }
  const doc: unknown = JSON.parse(readFileSync(file, "utf8"));
  const field = (key: string): unknown =>
    typeof doc === "object" && doc !== null ? Reflect.get(doc, key) : undefined;
  if (field("format") !== RECORD_FORMAT || field("header_normalize") !== HEADER_NORMALIZE_VERSION)
    throw new Error(`記録の形か header-normalize のバージョンが違う（採り直す）: ${file}`);
  const actual = injection ? injection(name, value) : value;
  expect(withoutIgnored(actual, ignore)).toEqual(withoutIgnored(field("value"), ignore));
}
