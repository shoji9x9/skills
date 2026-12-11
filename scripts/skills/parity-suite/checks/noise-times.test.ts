// ノイズ基準値の 2 回撮りの撮影時刻を記録する処理（parity-suite 同梱の noise-times.mjs）のテスト（Issue #1282）。
//
// 期待値は parity-suite の references/baseline.md「2 回撮りの撮影時刻を記録する」から決める。
// 時刻はタイムゾーン付きの ISO 8601 で記録し、間隔は 2 つの時刻の差（秒）にする。
// 欄を持たない既存の行は、記録が無いことを欠けとして扱わずに通す。
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect } from "vitest";
import {
  TIME_FILES,
  captureTimeFields,
  checkCaptureTimes,
  main,
  parseZonedTimestamp,
  stampCaptureTime,
} from "../../../../skills/parity-suite/scripts/noise-times.mjs";
import { CHILD_TIMEOUT_MS } from "../../../lib/testing/child-timeout.ts";
import { makeTempDir } from "../../../lib/testing/test-tmpdir.ts";

const SCRIPT = fileURLToPath(
  new URL("../../../../skills/parity-suite/scripts/noise-times.mjs", import.meta.url),
);

/** 時刻を記録した行。差し替えたい欄だけ渡す。 */
function rowWith(override: Record<string, unknown> = {}) {
  return {
    page: "list",
    state: "default",
    viewport: "desktop",
    pixel_diff: 0,
    captured_at: { pass1: "2026-12-11T09:00:00.000Z", pass2: "2026-12-11T09:12:30.500Z" },
    capture_interval_seconds: 750.5,
    ...override,
  };
}

/** main をメモリ上の出力で実行する。 */
function runMain(argv: string[]) {
  let stdout = "";
  let stderr = "";
  const code = main(argv, {
    stdout: (s: string) => {
      stdout += s;
    },
    stderr: (s: string) => {
      stderr += s;
    },
  });
  return { code, stdout, stderr };
}

test.each([
  ["Z のオフセット", "2026-12-11T09:18:13Z", Date.UTC(2026, 11, 11, 9, 18, 13)],
  ["ミリ秒つき", "2026-12-11T09:18:13.123Z", Date.UTC(2026, 11, 11, 9, 18, 13, 123)],
  ["小数 1 桁は 100 ミリ秒", "2026-12-11T09:18:13.1Z", Date.UTC(2026, 11, 11, 9, 18, 13, 100)],
  ["+09:00 のオフセット", "2026-12-11T18:18:13+09:00", Date.UTC(2026, 11, 11, 9, 18, 13)],
  ["-05:30 のオフセット", "2026-12-11T03:48:13-05:30", Date.UTC(2026, 11, 11, 9, 18, 13)],
  ["うるう年の 2 月 29 日", "2028-02-29T00:00:00Z", Date.UTC(2028, 1, 29)],
  [
    "0〜99 年（Date.UTC なら 1900 を足す年）",
    "0096-02-29T00:00:00Z",
    new Date("0096-02-29T00:00:00Z").getTime(),
  ],
])("タイムゾーン付きの日時を読む: %s", (_label, text, expected) => {
  expect(parseZonedTimestamp(text)).toBe(expected);
});

test.each([
  ["オフセットの無い日時（ローカル時刻として読まれる）", "2026-12-11T09:18:13"],
  ["暦に無い日（繰り上がる）", "2026-02-30T00:00:00Z"],
  ["うるう年でない年の 2 月 29 日", "2027-02-29T00:00:00Z"],
  ["24 時", "2026-12-11T24:00:00Z"],
  ["60 秒", "2026-12-11T09:18:60Z"],
  ["13 月", "2026-13-01T00:00:00Z"],
  ["オフセットの分が 60", "2026-12-11T09:18:13+09:60"],
  ["オフセットの時が 24", "2026-12-11T09:18:13+24:00"],
  ["ミリ秒より細かい小数", "2026-12-11T09:18:13.1234Z"],
  ["秒の無い日時", "2026-12-11T09:18Z"],
  ["日付だけ", "2026-12-11"],
  ["空文字", ""],
  ["数値（エポックのミリ秒）", 1796980693123],
  ["null", null],
  ["テンプレートのプレースホルダ", "<1 回目の撮影時刻>"],
])("タイムゾーン付きの日時として読まない: %s", (_label, value) => {
  expect(parseZonedTimestamp(value)).toBeNull();
});

test("欄を 2 つとも持たない既存の行は問題にしない（記録が無いことを欠けとして扱わない）", () => {
  expect(
    checkCaptureTimes({ page: "list", state: "default", viewport: "desktop", pixel_diff: 0 }),
  ).toEqual([]);
});

test("誤検知しないことの確認: 正しく記録した行は問題にしない（オフセットが 2 つの時刻で違っても）", () => {
  expect(checkCaptureTimes(rowWith())).toEqual([]);
  expect(
    checkCaptureTimes(
      rowWith({
        captured_at: { pass1: "2026-12-11T18:00:00+09:00", pass2: "2026-12-11T09:00:01Z" },
        capture_interval_seconds: 1,
      }),
    ),
  ).toEqual([]);
});

test("間隔だけ・時刻だけを持つ行は問題にする（片方を書き忘れた）", () => {
  const { captured_at: _times, ...intervalOnly } = rowWith();
  const { capture_interval_seconds: _interval, ...timesOnly } = rowWith();
  expect(checkCaptureTimes(intervalOnly)).toEqual([
    "capture_interval_seconds があるのに captured_at が無い",
  ]);
  expect(checkCaptureTimes(timesOnly)).toEqual([
    "captured_at があるのに capture_interval_seconds が無い",
  ]);
});

test.each([
  ["null", null],
  ["配列", ["2026-12-11T09:00:00Z", "2026-12-11T09:10:00Z"]],
  ["文字列", "2026-12-11T09:00:00Z"],
])("captured_at がオブジェクトでなければ問題にする: %s", (_label, value) => {
  expect(checkCaptureTimes(rowWith({ captured_at: value }))).toEqual([
    "captured_at が pass1・pass2 を持つオブジェクトでない",
  ]);
});

test("時刻の形が違えば、違う回をすべて問題にする（テンプレートのプレースホルダを含む）", () => {
  const problems = checkCaptureTimes(
    rowWith({ captured_at: { pass1: "<1 回目の撮影時刻>", pass2: "2026-12-11T09:10:00" } }),
  );
  expect(problems).toHaveLength(2);
  expect(problems[0]).toContain("captured_at.pass1");
  expect(problems[1]).toContain("captured_at.pass2");
});

test.each([
  {
    label: "2 回目が 1 回目より前",
    pass1: "2026-12-11T09:10:00Z",
    pass2: "2026-12-11T09:00:00Z",
    interval: -600,
  },
  {
    label: "2 回目が 1 回目と同じ時刻",
    pass1: "2026-12-11T09:00:00Z",
    pass2: "2026-12-11T09:00:00Z",
    interval: 0,
  },
])("$label なら問題にする", ({ pass1, pass2, interval }) => {
  expect(
    checkCaptureTimes(
      rowWith({ captured_at: { pass1, pass2 }, capture_interval_seconds: interval }),
    ),
  ).toEqual([`captured_at.pass2（${pass2}）が pass1（${pass1}）より後でない`]);
});

test.each([
  ["時刻から求めた値と違う数", 750],
  ["分の単位で書いた数", 12.5],
  ["文字列", "750.5"],
  ["null", null],
  ["無限大", Number.POSITIVE_INFINITY],
])("間隔が 2 つの時刻から求めた値と合わなければ問題にする: %s", (_label, interval) => {
  expect(checkCaptureTimes(rowWith({ capture_interval_seconds: interval }))).toEqual([
    `capture_interval_seconds（${JSON.stringify(interval)}）が 2 つの時刻から求めた 750.5 と合わない`,
  ]);
});

test("撮影の直後に書いた 2 つの時刻から、行に書く欄を作る", () => {
  const dir = join(makeTempDir("noise-times-"), "noise-pass2", "list", "default", "desktop");
  const pass1 = stampCaptureTime(dir, 1, new Date(Date.UTC(2026, 11, 11, 9, 0, 0)));
  const pass2 = stampCaptureTime(dir, 2, new Date(Date.UTC(2026, 11, 11, 9, 12, 30, 500)));
  expect(pass1).toBe("2026-12-11T09:00:00.000Z");
  expect(JSON.parse(readFileSync(join(dir, TIME_FILES[2]), "utf8"))).toEqual({
    captured_at: pass2,
  });
  const fields = captureTimeFields(dir);
  expect(fields).toEqual({
    captured_at: { pass1: "2026-12-11T09:00:00.000Z", pass2: "2026-12-11T09:12:30.500Z" },
    capture_interval_seconds: 750.5,
  });
  // 作った欄は、行の検査をそのまま通る（書き手と読み手の取り決めが合う）
  expect(
    checkCaptureTimes({ page: "list", state: "default", viewport: "desktop", ...fields }),
  ).toEqual([]);
});

test("回の番号が 1 か 2 でなければ書かずに例外にする", () => {
  const dir = makeTempDir("noise-times-");
  // 型の検査を外さずに範囲の外の値を渡すため、Reflect.apply で呼ぶ
  expect(() => Reflect.apply(stampCaptureTime, undefined, [dir, 3])).toThrow(/pass must be 1 or 2/);
});

test("1 回目の時刻のファイルが無ければ、欄を作らずに失敗する（2 回目のスペックがディレクトリを消した場合など）", () => {
  const dir = makeTempDir("noise-times-");
  stampCaptureTime(dir, 2, new Date(Date.UTC(2026, 11, 11, 9, 0, 0)));
  expect(() => captureTimeFields(dir)).toThrow(/1 回目の時刻のファイルを読めない/);
});

test("時刻のファイルの値がタイムゾーン付きでなければ失敗する（手で書き換えた場合）", () => {
  const dir = makeTempDir("noise-times-");
  stampCaptureTime(dir, 1, new Date(Date.UTC(2026, 11, 11, 9, 0, 0)));
  writeFileSync(join(dir, TIME_FILES[2]), JSON.stringify({ captured_at: "2026-12-11T09:10:00" }));
  expect(() => captureTimeFields(dir)).toThrow(
    /2 回目の時刻がタイムゾーン付きの ISO 8601 の日時でない/,
  );
});

test("2 回目の時刻が 1 回目より後でなければ失敗する（回の番号を取り違えた場合）", () => {
  const dir = makeTempDir("noise-times-");
  stampCaptureTime(dir, 1, new Date(Date.UTC(2026, 11, 11, 9, 10, 0)));
  stampCaptureTime(dir, 2, new Date(Date.UTC(2026, 11, 11, 9, 0, 0)));
  expect(() => captureTimeFields(dir)).toThrow(/captured_at\.pass2.*より後でない/);
});

test("CLI: fields は欄を JSON で出して exit 0、時刻が無ければ exit 1、引数の誤りは exit 2", () => {
  const dir = makeTempDir("noise-times-");
  expect(runMain(["fields", dir])).toMatchObject({ code: 1, stdout: "" });
  stampCaptureTime(dir, 1, new Date(Date.UTC(2026, 11, 11, 9, 0, 0)));
  stampCaptureTime(dir, 2, new Date(Date.UTC(2026, 11, 11, 9, 0, 1)));
  const ok = runMain(["fields", dir]);
  expect(ok.code).toBe(0);
  expect(JSON.parse(ok.stdout)).toEqual({
    captured_at: { pass1: "2026-12-11T09:00:00.000Z", pass2: "2026-12-11T09:00:01.000Z" },
    capture_interval_seconds: 1,
  });
  for (const argv of [[], ["fields"], ["fields", ""], ["stamp", dir], ["fields", dir, "extra"]]) {
    const r = runMain(argv);
    expect(r.code, JSON.stringify(argv)).toBe(2);
    expect(r.stderr).toContain("usage:");
  }
});

test("CLI: スキルのディレクトリから直接実行しても同じ欄を出す", () => {
  const dir = makeTempDir("noise-times-");
  stampCaptureTime(dir, 1, new Date(Date.UTC(2026, 11, 11, 9, 0, 0)));
  stampCaptureTime(dir, 2, new Date(Date.UTC(2026, 11, 11, 9, 0, 2, 250)));
  const r = spawnSync(process.execPath, [SCRIPT, "fields", dir], {
    encoding: "utf8",
    timeout: CHILD_TIMEOUT_MS,
  });
  expect(r.status, r.stderr).toBe(0);
  expect(JSON.parse(r.stdout)).toMatchObject({ capture_interval_seconds: 2.25 });
});
