/**
 * スイートの基になる test（雛形）— spec-parity
 *
 * このファイルは、プロジェクトへコピーして使う雛形である。コピー先は `tests/parity/test.ts` にする。
 * スイートのすべてのテストは、`@e2e-dev/web` の test ではなく、このファイルの test を import する。
 *
 *   import { test } from "../parity/test.ts";
 *
 * スイート全体に共通の fixture を足すときは、ここで `base.extend` する。
 * 操作中のエラーは、テストの中で記録しない。e2e が結果の JSON（.e2e/report.json）の attempts[].appLog に残したものを、
 * spec-parity に同梱した applog-records.mjs が記録にする。
 */
import { test as base } from "@e2e-dev/web";

export const test = base;
