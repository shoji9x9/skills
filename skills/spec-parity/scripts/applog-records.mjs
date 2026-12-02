// e2e の結果の JSON（.e2e/report.json）の appLog から、操作中のエラーの記録を作る（spec-parity の suite と verify）。
// 作った記録は、同梱の runtime-errors.mjs の summarize と compare が読む（テストごとに 1 ファイル、run-<回>/ に並べる）。
//
// 何のためか: e2e には console と pageerror のイベントが無い。代わりに @e2e-dev/web は、ブラウザのコンテキストで起きた
// console の出力・捕まえていない例外・失敗したリクエスト・4xx と 5xx の応答を、試行ごとに記録する。
// 記録は、結果の JSON の attempts[].appLog に残る。
// これを runtime-errors.mjs の記録の形に変えれば、ページに init script を入れずに記録できる。
// ブラウザ自身が出すエラー（CSP の違反など）と XMLHttpRequest の応答も、appLog には残る。
//
// 変換の規則（appLog の 1 行 → 記録のイベント）は次のとおりである。
//   console・level error → console-error。末尾の「 (at <URL>:<行>)」を除く（出した場所は実装ごとに違う）。
//   console・level warning と info → 記録しない（parity-suite の fixture も console の error だけを記録する）。
//   error → pageerror。末尾のスタックの 1 行（「 at <関数> (<URL>:<行>:<列>)」）を除く。
//   network・「<メソッド> <URL> <状態コード>[ <理由>]」 → http-error。
//   network・「<メソッド> <URL> <理由>」 → requestfailed（接続の失敗など。ページの移動で取り消したものは e2e が記録しない）。
//   system → 記録しない（ブラウザでは出ない）。
// page は、行を記録したステップか、それより前で最も近いステップの画面の URL（steps[].screen.location）である。
// appLog の行はページの URL を持たないので、画面の移動の直後に届いた行は、移動の後のページになることがある。
// 現行と新側を同じ規則で変えるので、比較の単位（テスト × 署名）はそろう。
//
// 次のテストは判定できないので、記録を書かない（0 件の記録として通さない）。一部の回だけで欠けたテストは、runtime-errors.mjs が止める。
//   - 1 回の試行で、エラーと警告の行が e2e の上限（APP_LOG_LIMIT 行）に達した（上限を超えた行は e2e が捨てる）
//   - network の行が e2e の文字数の上限で切られ、状態コードか URL を読めない
//   - 試行が 1 つも無い（直列のグループの試行にこのテストの分が無いときも含む）
// 記録しないテストは stderr に 1 行ずつ出し、exit 1 にする。ほかのテストの記録は書く。
// すべての回で記録を書かなかったテストは、runtime-errors.mjs summarize が基準のテストに入れないので、検出できない。
// そのため、exit 1 のときは summarize に進まない。
//
// 決定論的: 乱数・現在時刻・ネットワークに依存しない。TypeScript 構文は使わない（型は JSDoc）。
//
// 終了コード: 0 ＝ 選ばれたすべてのテストの記録を書いた、1 ＝ 判定できず記録を書かなかったテストがある、
// 2 ＝ 使い方の誤り・読めない入力・形の誤り・出力先に記録が既にある（何も書かない）。

import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { isArray } from "./lib/is-array.mjs";
import { isCliEntry } from "./lib/cli.mjs";
import { selectedResults } from "./lib/e2e-report.mjs";
import { parseFlags, stripDashes } from "./lib/flags.mjs";
import { isInteger, isPlainObject, nonEmptyString } from "./lib/guards.mjs";
import { UsageError, judgeIo, jsonText, readJsonFile, runJudge } from "./lib/read-json.mjs";
import { RECORD_VERSION } from "./runtime-errors.mjs";

/** appLog を出す e2e の最低のバージョン（確かめたバージョン）。 */
export const MIN_E2E_VERSION = [0, 24, 0];

// 次の 2 つは e2e 0.24.0 の値をコピーしたもので、e2e の結果の JSON には書かれない。
// e2e が値を変えると判定がずれ、バージョンの検査では検出できないので、e2e を上げたら配布物の値と突き合わせる。

/** 1 回の試行で e2e が残すエラーと警告の行の上限（@e2e-dev/core の APP_LOG_LIMITS.errorsAndWarnings）。 */
export const APP_LOG_LIMIT = 200;

/** e2e が 1 行を切る文字数（@e2e-dev/core の MAX_EVENT_DETAIL_CHARS）。切った行は「…」で終わる。 */
export const APP_LOG_TEXT_LIMIT = 300;

// e2e の結果の状態 → runtime-errors.mjs の語彙（Playwright の testInfo.status）
/** @type {Record<string, string>} */
const STATUS = {
  passed: "passed",
  flaky: "passed",
  failed: "failed",
  "timed-out": "timedOut",
  skipped: "skipped",
  interrupted: "interrupted",
};

const SOURCES = ["console", "error", "network", "system"];
const LEVELS = ["error", "warning", "info"];

/**
 * @typedef {{ source: string, level: string, text: string, step: number | null }} AppLine
 * @typedef {{ page: string, kind: string, text: string, method?: string, url?: string, status?: number }} RuntimeEvent
 * @typedef {{ index: number, location: string }} StepPlace
 */

/**
 * e2e が文字数の上限で切った行か。上限の 1 文字手前で切り、「…」を付ける（サロゲートの対を割らないよう 1 文字短くなることがある）。
 * @param {string} text
 * @returns {boolean}
 */
export function isClipped(text) {
  return text.endsWith("…") && text.length >= APP_LOG_TEXT_LIMIT - 2;
}

/**
 * 末尾の「 (at <URL>:<行>)」を除く。切られて閉じ括弧が無いときは、最後の「 (at 」から後を除く。
 * @param {string} text
 * @returns {string}
 */
function stripConsoleLocation(text) {
  const full = text.replace(/ \(at \S+:\d+\)$/u, "");
  if (full !== text || !isClipped(text)) return full;
  const at = text.lastIndexOf(" (at ");
  return at < 0 ? text : text.slice(0, at);
}

/**
 * 末尾のスタックの 1 行を除く。本文に「 at 」があっても、最後の「 at 」から後だけを除く。
 * @param {string} text
 * @returns {string}
 */
function stripStackFrame(text) {
  return text.replace(/ at (?!.* at )(?:\S.* \()?\S+:\d+:\d+\)?$/u, "");
}

/**
 * network の行をイベントにする。読めないときは null を返す。
 * @param {string} text
 * @param {string} page
 * @returns {RuntimeEvent | null}
 */
function networkEvent(text, page) {
  const http = /^(\S+) (\S+) (\d{3})(?: (.*))?$/u.exec(text);
  if (http) {
    const status = Number(http[3]);
    if (status < 400 || status > 599) return null;
    return { page, kind: "http-error", text: http[4] ?? "", method: http[1], url: http[2], status };
  }
  // 切られた行は、状態コードの途中で切られた http-error と、requestfailed を見分けられない
  if (isClipped(text)) return null;
  const failed = /^(\S+) (\S+) (.+)$/u.exec(text);
  if (!failed) return null;
  return { page, kind: "requestfailed", text: failed[3], method: failed[1], url: failed[2] };
}

/**
 * appLog の 1 行をイベントにする。記録しない行は skip、読めない行は unreadable を返す。
 * @param {AppLine} line
 * @param {string} page
 * @returns {RuntimeEvent | "skip" | "unreadable"}
 */
export function toEvent(line, page) {
  if (line.source === "console") {
    if (line.level !== "error") return "skip";
    return { page, kind: "console-error", text: stripConsoleLocation(line.text) };
  }
  if (line.source === "error") return { page, kind: "pageerror", text: stripStackFrame(line.text) };
  if (line.source === "network") return networkEvent(line.text, page) ?? "unreadable";
  return "skip";
}

/**
 * ステップの番号から、そのステップの画面の URL を決める。番号以前で最も近い画面を使い、無ければ後で最も近い画面を使う。
 * @param {StepPlace[]} places - 画面のあるステップだけを、index の昇順で並べたもの
 * @param {number | null} step
 * @returns {string}
 */
export function pageAt(places, step) {
  if (places.length === 0) return "";
  const before = step === null ? [] : places.filter((p) => p.index <= step);
  return (before.at(-1) ?? places[0]).location;
}

/**
 * 試行の steps のうち画面のあるものを、番号と画面の URL の一覧にする。
 * @param {unknown} steps
 * @param {string} where
 * @returns {StepPlace[]}
 */
function readSteps(steps, where) {
  if (steps === undefined) return [];
  if (!isArray(steps)) throw new UsageError(`${where} の steps が配列でない`);
  /** @type {StepPlace[]} */
  const places = [];
  for (const [i, s] of steps.entries()) {
    if (!isPlainObject(s) || !isInteger(s.index))
      throw new UsageError(`${where} の steps[${i}] に index が無い`);
    const screen = s.screen;
    if (isPlainObject(screen) && nonEmptyString(screen.location))
      places.push({ index: s.index, location: screen.location });
  }
  return places.sort((a, b) => a.index - b.index);
}

/**
 * 試行の appLog を読む。無いときは、e2e が「何も記録しなかった」として省いたものとして空にする。
 * @param {unknown} log
 * @param {string} where
 * @returns {AppLine[]}
 */
function readAppLog(log, where) {
  if (log === undefined) return [];
  if (!isArray(log)) throw new UsageError(`${where} の appLog が配列でない`);
  return log.map((l, i) => {
    if (
      !isPlainObject(l) ||
      typeof l.source !== "string" ||
      !SOURCES.includes(l.source) ||
      typeof l.level !== "string" ||
      !LEVELS.includes(l.level) ||
      typeof l.text !== "string"
    )
      throw new UsageError(`${where} の appLog[${i}] の source・level・text が e2e の形でない`);
    if (l.step !== undefined && !isInteger(l.step))
      throw new UsageError(`${where} の appLog[${i}] の step が整数でない`);
    return {
      source: l.source,
      level: l.level,
      text: l.text,
      step: isInteger(l.step) ? l.step : null,
    };
  });
}

/**
 * 1 回の試行（通常の試行か、直列のグループの試行のうちこのテストの分）をイベントにする。
 * 判定できないときは、理由を返す。
 * @param {Record<string, unknown>} attempt
 * @param {string} where
 * @returns {{ events: RuntimeEvent[] } | { reason: string }}
 */
export function attemptEvents(attempt, where) {
  const lines = readAppLog(attempt.appLog, where);
  const places = readSteps(attempt.steps, where);
  const loud = lines.filter((l) => l.level !== "info").length;
  if (loud >= APP_LOG_LIMIT)
    return {
      reason: `エラーと警告の行が e2e の上限（${APP_LOG_LIMIT} 行）に達し、後の行が捨てられたかもしれない`,
    };
  /** @type {RuntimeEvent[]} */
  const events = [];
  for (const line of lines) {
    const e = toEvent(line, pageAt(places, line.step));
    if (e === "unreadable") return { reason: `network の行を読めない: ${line.text}` };
    if (e !== "skip") events.push(e);
  }
  return { events };
}

/**
 * 通常のテストの試行を読む。
 * @param {Record<string, unknown>} result
 * @param {string} where
 * @returns {Record<string, unknown>[]}
 */
function ownAttempts(result, where) {
  if (!isArray(result.attempts)) throw new UsageError(`${where} の attempts が配列でない`);
  return result.attempts.map((a, i) => {
    if (!isPlainObject(a)) throw new UsageError(`${where} の attempts[${i}] がオブジェクトでない`);
    return a;
  });
}

/**
 * 直列のグループのテストの試行を、グループの試行の中から取り出す。
 * @param {Record<string, unknown>} result
 * @param {Record<string, unknown>} run
 * @param {string} where
 * @returns {Record<string, unknown>[]}
 */
function serialAttempts(result, run, where) {
  const groups = isArray(run.serialGroups) ? run.serialGroups : [];
  const group = groups.find((g) => isPlainObject(g) && g.id === result.serialGroupId);
  if (!isPlainObject(group) || !isArray(group.attempts))
    throw new UsageError(
      `${where} の直列のグループ ${JSON.stringify(result.serialGroupId)} が無い`,
    );
  /** @type {Record<string, unknown>[]} */
  const members = [];
  for (const a of group.attempts) {
    if (!isPlainObject(a) || !isArray(a.members)) continue;
    for (const m of a.members) if (isPlainObject(m) && m.testId === result.testId) members.push(m);
  }
  return members;
}

/**
 * テストの試行を挙げる。
 * @param {Record<string, unknown>} result
 * @param {Record<string, unknown>} run
 * @param {string} where
 * @returns {Record<string, unknown>[]}
 */
function attemptsOf(result, run, where) {
  const serial = result.serialGroupId !== undefined && result.serialGroupId !== null;
  return serial ? serialAttempts(result, run, where) : ownAttempts(result, where);
}

/**
 * テストのすべての試行をイベントにする。判定できない試行があれば、理由を返す。
 * @param {Record<string, unknown>[]} attempts
 * @param {string} where
 * @returns {{ events: RuntimeEvent[], reason: string | null }}
 */
function testEvents(attempts, where) {
  /** @type {RuntimeEvent[]} */
  const events = [];
  for (const [i, a] of attempts.entries()) {
    const r = attemptEvents(a, `${where} の試行 ${i}`);
    if ("reason" in r) return { events: [], reason: r.reason };
    events.push(...r.events);
  }
  return { events, reason: null };
}

/**
 * 結果の JSON を出した e2e のバージョンが、appLog を出すバージョン以上か。
 * @param {unknown} version
 * @returns {boolean}
 */
export function supportsAppLog(version) {
  if (typeof version !== "string") return false;
  const m = /^(\d+)\.(\d+)\.(\d+)/u.exec(version);
  if (!m) return false;
  const v = [Number(m[1]), Number(m[2]), Number(m[3])];
  for (let i = 0; i < 3; i += 1) {
    if (v[i] !== MIN_E2E_VERSION[i]) return v[i] > MIN_E2E_VERSION[i];
  }
  return true;
}

/**
 * 記録の見出しのうち、実行ごとに決まる欄。
 * @param {{ side: "current" | "new", slug: string, target: string | null, run: number }} ctx
 * @returns {Record<string, unknown>}
 */
function header(ctx) {
  return {
    version: RECORD_VERSION,
    side: ctx.side,
    slug: ctx.slug,
    target: ctx.target,
    run: ctx.run,
  };
}

/**
 * 結果の JSON から、選ばれたテストの記録を作る。
 * @param {unknown} report
 * @param {{ side: "current" | "new", slug: string, target: string | null, run: number, where: string }} ctx
 * @returns {{ records: { test: string, doc: Record<string, unknown> }[], incomplete: { test: string, reason: string }[] }}
 */
export function buildRecords(report, ctx) {
  const { run, results } = selectedResults(report, { targetId: ctx.side, where: ctx.where });
  const runner = isPlainObject(run.runner) ? run.runner : {};
  if (!supportsAppLog(runner.version))
    throw new UsageError(
      `${ctx.where} の e2e のバージョン（${JSON.stringify(runner.version)}）が appLog を出す ${MIN_E2E_VERSION.join(".")} より古い`,
    );
  if (results.size === 0)
    throw new UsageError(`${ctx.where} に target ${ctx.side} で選ばれたテストが無い`);
  const records = [];
  const incomplete = [];
  for (const [test, { result, index }] of results) {
    const where = `${ctx.where} の results[${index}]`;
    const status = STATUS[String(result.status)];
    if (status === undefined)
      throw new UsageError(`${where} の status が e2e の語彙の外: ${String(result.status)}`);
    const attempts = attemptsOf(result, run, where);
    const tested = testEvents(attempts, where);
    const events = tested.events;
    // 試行が 1 つも無いテストは、操作中のエラーを判定できない（空の記録として通さない）
    const reason = attempts.length === 0 ? "結果の JSON にこのテストの試行が無い" : tested.reason;
    // スキップしたテストのイベントは runtime-errors.mjs が数えないので、読めない行があっても空の記録を書く
    if (reason !== null && status !== "skipped") {
      incomplete.push({ test, reason });
      continue;
    }
    const retry = Math.max(0, attempts.length - 1);
    records.push({ test, doc: { ...header(ctx), test, status, retry, events } });
  }
  return { records, incomplete };
}

/**
 * 1 つのディレクトリ名に限る（`..`・区切り文字を通さない）。
 * @param {string | undefined} value
 * @param {string} flag
 * @returns {string}
 */
export function dirName(value, flag) {
  if (!nonEmptyString(value)) throw new UsageError(`${flag} が要る`);
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(value) || value.includes(".."))
    throw new UsageError(`${flag} がディレクトリ名の形でない: ${value}`);
  return value;
}

/**
 * 記録の名前。テストの名前から決める（同じ回の記録は、テストごとに 1 つ）。
 * @param {string} test
 * @returns {string}
 */
function fileNameOf(test) {
  return `${createHash("sha256").update(test).digest("hex").slice(0, 16)}.json`;
}

const USAGE =
  "usage: applog-records.mjs --report <.e2e/report.json> --side current|new --slug <slug> --run <回> [--target <target>] [--root <リポジトリのルート>]";

/**
 * 引数を読む。
 * @param {string[]} argv
 * @returns {{ report: string, side: "current" | "new", slug: string, target: string | null, run: number, root: string | undefined }}
 */
function readOptions(argv) {
  const parsed = parseFlags(argv, {
    values: ["--report", "--side", "--slug", "--run", "--target", "--root"],
  });
  if (parsed.error !== undefined) throw new UsageError(parsed.error);
  const opts = stripDashes(parsed.strings);
  if (!nonEmptyString(opts.report)) throw new UsageError("--report が要る");
  const side = opts.side;
  if (side !== "current" && side !== "new")
    throw new UsageError(`--side は current か new（${String(side)}）`);
  if (side === "current" && opts.target !== undefined)
    throw new UsageError("--side current には --target を付けない");
  const run = Number(opts.run);
  if (!Number.isInteger(run) || run < 1)
    throw new UsageError(`--run は 1 以上の整数（${String(opts.run)}）`);
  return {
    report: opts.report,
    side,
    slug: dirName(opts.slug, "--slug"),
    target: side === "new" ? dirName(opts.target, "--target") : null,
    run,
    root: opts.root,
  };
}

/**
 * @param {string[]} argv - process.argv.slice(2)
 * @param {Partial<import("./lib/read-json.mjs").JudgeIo> & { mkdir?: (p: string) => void }} [deps]
 * @returns {number}
 */
export function main(argv, deps = {}) {
  const io = judgeIo(deps);
  const mkdir = deps.mkdir ?? ((/** @type {string} */ p) => void mkdirSync(p, { recursive: true }));
  return runJudge({ io, usage: USAGE }, () => {
    const opts = readOptions(argv);
    const base = join(resolve(io.cwd, opts.root ?? "."), ".replace", "parity", opts.slug);
    const dir =
      opts.target === null
        ? join(base, "runtime-errors", `run-${opts.run}`)
        : join(base, "new", opts.target, "runtime-errors", `run-${opts.run}`);
    // 前の記録と混ぜない。採り直すときは、利用者が前の記録を消してから実行する
    if (io.exists(dir))
      throw new UsageError(`出力先が既にある（前の記録を消してから実行する）: ${dir}`);
    const { records, incomplete } = buildRecords(readJsonFile(opts.report, io), {
      side: opts.side,
      slug: opts.slug,
      target: opts.target,
      run: opts.run,
      where: opts.report,
    });
    mkdir(dir);
    for (const r of records) io.writeFile(join(dir, fileNameOf(r.test)), jsonText(r.doc));
    io.stdout(jsonText({ tool: "applog-records", dir, written: records.length, incomplete }));
    if (incomplete.length === 0) return 0;
    for (const i of incomplete)
      io.stderr(`error: 判定できないので記録を書かない: ${i.test}（${i.reason}）\n`);
    return 1;
  });
}

if (isCliEntry(import.meta.url)) {
  // process.exit は書き込み中の stdout を捨てるため、終了コードだけ設定して自然終了させる。
  process.exitCode = main(process.argv.slice(2));
}
