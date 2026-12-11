// ノイズ基準値の 2 回撮りの撮影時刻を記録する処理（原本）。
//
// 何のためか: ノイズ基準値は、現行を同じ条件で 2 回撮った差分の量である。2 回目はスイートを最初から実行し直して撮るので、
// 2 回の間はスイート 1 回分の実行時間だけ空く。サーバーが決める値（サーバーの時刻・他の利用者が更新したデータ・キャッシュ）は、
// 間隔が長いほど 2 回の間で変わりやすく、間隔が短いと後の日に撮る新側との比較より小さなノイズしか記録しない。
// 「環境ノイズ」の誤分類が起きたときに間隔が原因かを後から切り分けられるように、各回の撮影時刻と間隔を
// `metadata.json.noise_baseline[]` の行に残す。記録するだけで、判定と分類には使わない。
//
// 採取のスペックは各回の撮影の直後に `stampCaptureTime` を呼び、転記するときに CLI の `fields` が行に書く欄を出す。
// 採取のスペックが import するので、プロジェクトの vendor/ へコピーして使う。コピー先で動くように、
// Node.js の組み込みのモジュールのほかは import しない。CLI はスキルのディレクトリから直接実行してよい。
// 原本は parity-suite の references/baseline.md「2 回撮りの撮影時刻を記録する」。TypeScript 構文は使わない（型は JSDoc）。
//
// CLI の終了コード: 0 ＝ 欄を出した、1 ＝ 時刻のファイルが無いか読めない・順序が逆、2 ＝ 使い方の誤り。

import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

/**
 * ツールのバージョン（原本）。ファイルの形・欄の形・検査の規則を変えたら上げる。
 * @type {string}
 */
export const VERSION = "1";

/** 回ごとの時刻のファイル名。2 回目の組のディレクトリに置く。 */
export const TIME_FILES = Object.freeze({
  1: "pass1-captured-at.json",
  2: "pass2-captured-at.json",
});

// 時刻の書式と解析は determinism.mjs（撮る前に当てる時刻の検査）と同じ規則にする。
// 1 ファイルだけコピーして使うので import せず、印の間に同じ内容を持つ。
// fixed-time-parse-js:begin
/** 時刻の書式。タイムゾーンを省いた形は、撮る環境のタイムゾーンで解釈が変わるので受け付けない。 */
const FIXED_TIME_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|([+-])(\d{2}):(\d{2}))$/;

/**
 * 時刻の文字列を UTC のミリ秒にする。暦に無い日時（2 月 31 日・24 時など）とオフセットは null にする。
 * `Date.parse` は暦に無い日付を次の月へ繰り越して有限の値を返す（`2026-02-31` は `2026-03-03` になる）ので、
 * 年月日と時分秒を組み立て直して、入力と同じになるかで確かめる。
 * @param {string} value - 時刻の文字列（FIXED_TIME_PATTERN に一致しなければ null を返す）
 * @returns {number | null}
 */
function parseFixedTime(value) {
  const match = FIXED_TIME_PATTERN.exec(value);
  if (match === null) return null;
  const [
    ,
    year,
    month,
    day,
    hour,
    minute,
    second,
    fraction = "",
    ,
    sign,
    offsetHour = "0",
    offsetMinute = "0",
  ] = match;
  const fields = [year, month, day, hour, minute, second].map(Number);
  // Date.UTC は 0〜99 年に 1900 を足すので、setUTCFullYear で年をそのまま当てる
  const back = new Date(0);
  back.setUTCFullYear(fields[0], fields[1] - 1, fields[2]);
  back.setUTCHours(fields[3], fields[4], fields[5], Number(fraction.padEnd(3, "0")));
  const local = back.getTime();
  const same = [
    back.getUTCFullYear(),
    back.getUTCMonth() + 1,
    back.getUTCDate(),
    back.getUTCHours(),
    back.getUTCMinutes(),
    back.getUTCSeconds(),
  ].every((n, i) => n === fields[i]);
  if (!same || Number(offsetHour) > 23 || Number(offsetMinute) > 59) return null;
  const offset =
    sign === undefined
      ? 0
      : (sign === "-" ? -1 : 1) * (Number(offsetHour) * 60 + Number(offsetMinute));
  return local - offset * 60000;
}
// fixed-time-parse-js:end

/**
 * タイムゾーン付きの ISO 8601 の日時を、エポックからのミリ秒にする。形が違うか、暦に無い日時なら null を返す。
 * 小数はミリ秒（3 桁）までにする。それより細かい桁は `Date` が切り捨てるので、間隔を再計算したときに記録と合わなくなる。
 * @param {unknown} value
 * @returns {number | null}
 */
export function parseZonedTimestamp(value) {
  return typeof value === "string" ? parseFixedTime(value) : null;
}

/**
 * 値が JSON のオブジェクト（配列と null を除く）か。
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
  return Object.prototype.toString.call(value) === "[object Object]";
}

/**
 * 撮影の直後に、その回の撮影時刻をファイルに書く。書き出し先は、どちらの回も 2 回目の組のディレクトリにする。
 * @param {string} pass2Dir - 2 回目の組のディレクトリ（`.replace/parity/<slug>/noise-pass2/<組>/`）
 * @param {1 | 2} pass - 何回目の撮影か
 * @param {Date} [now] - 撮影時刻（テストで渡す。デフォルトは呼んだ時点）
 * @returns {string} 書いた時刻
 */
export function stampCaptureTime(pass2Dir, pass, now = new Date()) {
  if (pass !== 1 && pass !== 2)
    throw new TypeError(`noise times: pass must be 1 or 2 (got ${String(pass)})`);
  const capturedAt = now.toISOString();
  mkdirSync(pass2Dir, { recursive: true });
  writeFileSync(
    join(pass2Dir, TIME_FILES[pass]),
    `${JSON.stringify({ captured_at: capturedAt }, null, 2)}\n`,
  );
  return capturedAt;
}

/**
 * `noise_baseline[]` の 1 行が持つ撮影時刻の欄を検査し、問題を文の配列で返す（空なら問題なし）。
 *
 * 欄を 2 つとも持たない行は、時刻を記録する前に測った行として通す（記録が無いことを欠けとして扱わない）。
 * 片方だけを持つ行、時刻の形が違う行、2 回目が 1 回目より前の行、間隔が 2 つの時刻から求めた値と合わない行は問題にする。
 * 間隔は記録を信じず、時刻から求め直して突き合わせる。
 * @param {unknown} row
 * @returns {string[]}
 */
export function checkCaptureTimes(row) {
  const entry = isRecord(row) ? row : {};
  const hasTimes = Object.hasOwn(entry, "captured_at");
  const hasInterval = Object.hasOwn(entry, "capture_interval_seconds");
  if (!hasTimes && !hasInterval) return [];
  if (!hasTimes) return ["capture_interval_seconds があるのに captured_at が無い"];
  if (!hasInterval) return ["captured_at があるのに capture_interval_seconds が無い"];
  const times = entry.captured_at;
  if (!isRecord(times)) return ["captured_at が pass1・pass2 を持つオブジェクトでない"];
  const { pass1, pass2 } = times;
  const pass1Ms = parseZonedTimestamp(pass1);
  const pass2Ms = parseZonedTimestamp(pass2);
  if (pass1Ms === null || pass2Ms === null) {
    return [
      { name: "pass1", ms: pass1Ms, raw: pass1 },
      { name: "pass2", ms: pass2Ms, raw: pass2 },
    ]
      .filter(({ ms }) => ms === null)
      .map(
        ({ name, raw }) =>
          `captured_at.${name} がタイムゾーン付きの ISO 8601 の日時でない: ${JSON.stringify(raw)}`,
      );
  }
  if (pass2Ms <= pass1Ms)
    return [`captured_at.pass2（${String(pass2)}）が pass1（${String(pass1)}）より後でない`];
  const interval = entry.capture_interval_seconds;
  if (
    typeof interval !== "number" ||
    !Number.isFinite(interval) ||
    Math.round(interval * 1000) !== pass2Ms - pass1Ms
  ) {
    return [
      `capture_interval_seconds（${JSON.stringify(interval)}）が 2 つの時刻から求めた ${(pass2Ms - pass1Ms) / 1000} と合わない`,
    ];
  }
  return [];
}

/**
 * 時刻のファイルを読み、撮影時刻を返す。無い・読めない・形が違うときは理由を投げる。
 * @param {string} pass2Dir
 * @param {1 | 2} pass
 * @returns {{ text: string, ms: number }}
 */
function readStamp(pass2Dir, pass) {
  const path = join(pass2Dir, TIME_FILES[pass]);
  /** @type {unknown} */
  let doc;
  try {
    doc = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(
      `${pass} 回目の時刻のファイルを読めない（${path}）: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const text = isRecord(doc) ? doc.captured_at : undefined;
  const ms = parseZonedTimestamp(text);
  if (ms === null || typeof text !== "string") {
    throw new Error(
      `${pass} 回目の時刻がタイムゾーン付きの ISO 8601 の日時でない（${path}）: ${JSON.stringify(text)}`,
    );
  }
  return { text, ms };
}

/**
 * 2 回目の組のディレクトリにある 2 つの時刻のファイルから、`noise_baseline[]` の行に書く欄を作る。
 * @param {string} pass2Dir
 * @returns {{ captured_at: { pass1: string, pass2: string }, capture_interval_seconds: number }}
 */
export function captureTimeFields(pass2Dir) {
  const pass1 = readStamp(pass2Dir, 1);
  const pass2 = readStamp(pass2Dir, 2);
  const fields = {
    captured_at: { pass1: pass1.text, pass2: pass2.text },
    capture_interval_seconds: (pass2.ms - pass1.ms) / 1000,
  };
  // 順序の検査は、行を読む側（checkCaptureTimes）と同じ規則で行う
  const problems = checkCaptureTimes(fields);
  if (problems.length > 0) throw new Error(`${problems.join("。")}（${pass2Dir}）`);
  return fields;
}

const USAGE = "usage: node noise-times.mjs fields <noise-pass2 の組のディレクトリ>";

/**
 * CLI の本体。終了コードを返す。
 * @param {string[]} argv
 * @param {{ stdout: (s: string) => void, stderr: (s: string) => void }} io
 * @returns {number}
 */
export function main(argv, io) {
  if (argv.length !== 2 || argv[0] !== "fields" || argv[1] === "") {
    io.stderr(`${USAGE}\n`);
    return 2;
  }
  try {
    io.stdout(`${JSON.stringify(captureTimeFields(argv[1]), null, 2)}\n`);
    return 0;
  } catch (error) {
    io.stderr(`noise times: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

// CLI として起動されたかは、起動時のパス（process.argv[1]）を実パスに解決し、ファイルの名前が CLI_FILE_NAME かで判定する。
// 自分のパスを知るには import.meta.url が要る。しかし、package.json に "type": "module" の無いプロジェクトでは、
// Playwright はスペックが import するこのファイルを CommonJS に変換して読むので、import.meta の構文で読み込みに失敗する。
// そのため import.meta を使わず、コピーはこの名前のまま置く取り決めにする（header-normalize.mjs と同じ判定）。
// 実パスに解決するので、別の名前のシンボリックリンクから起動しても main() が呼ばれる。
const CLI_FILE_NAME = "noise-times.mjs";

// cli-entry-by-name-js:begin
/**
 * CLI として起動されたか。
 * @returns {boolean}
 */
function isCliEntry() {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return basename(realpathSync(entry)) === CLI_FILE_NAME;
  } catch {
    // 実パスへの解決に失敗したら、起動時のパスのまま突き合わせる（何もせずに終わるより、誤って起動する方を選ぶ）。
    return basename(entry) === CLI_FILE_NAME;
  }
}
// cli-entry-by-name-js:end

if (isCliEntry()) {
  process.exitCode = main(process.argv.slice(2), {
    stdout: (s) => process.stdout.write(s),
    stderr: (s) => process.stderr.write(s),
  });
}
