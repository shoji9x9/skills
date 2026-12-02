// e2e で 1 回ずつ書いた性能の記録（perf-runs/）を、同梱の perf-stats.mjs が読む採取（perf-samples.json）にまとめる（spec-parity の suite と verify）。
//
// 何のためか: parity-suite の性能の採取は、Playwright の 1 つのテストの中でコンテキストを作り直して N 回読み込む。
// e2e にはそれが無いので、テストを --repeat-each で繰り返し、試行ごとに作り直されるコンテキストで 1 回ずつ読み込む。
// 雛形（assets/perf.e2e.template.ts）は 1 回ごとに 1 ファイルを書くので、このスクリプトが集めて採取の形にする。
// 比べる規則（許容幅・環境の指紋）は perf-stats.mjs のままで、parity-suite と同じ判定になる。
//
// 集め方は次のとおりである。
//   組（ページ × 幅）は、metadata.json の capture_conditions から作る（測った記録からは作らない）。
//   ページの name は path そのもの、幅の label は「<幅>x<高さ>」にする。
//   結果の JSON（--report）で、組ごとのテスト（「性能の採取 <path> <幅>x<高さ>」）が、repeat 0〜R-1 で 1 回ずつ passed であることを確かめる。
//   組ごとの記録の数が R と同じで、どの組も同じ R であることを確かめる。R - 1 が回数（runs）で、perf-stats.mjs の下限以上を求める。
//   組ごとに読み込みを始めた時刻の順に並べ、最初の 1 回をウォームアップとして捨てる。
//   どの記録も、結果の JSON の実行の時刻の中にあることを確かめる（前の実行の記録を混ぜない）。
//   記録の時刻が互いに重ならないことを確かめる（直列に実行したこと。並列に読み込むと互いの値を遅くする）。
//   環境の指紋（ブラウザ・コンテキストの設定・置き場所・機械・待つ時間）が、すべての記録で同じことを確かめる。
// 現側では、perf-stats.mjs が読む組の定義（perf-metadata.json の capture_conditions）も書く。前の performance は残す。
// 新側では、採った新側のバージョン（--tree。verify-metadata.json の new.tree）を採取に残す。収束の判定が古い採取を数えないためである。
//
// 決定論的: 乱数・現在時刻・ネットワークに依存しない。TypeScript 構文は使わない（型は JSDoc）。
//
// 終了コード: 0 ＝ 採取を書いた、1 ＝ 記録がそろわない・環境が揃わない（何も書かない。採り直す）、
// 2 ＝ 使い方の誤り・読めない入力・形の誤り（何も書かない）。

import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { isArray } from "./lib/is-array.mjs";
import { isCliEntry } from "./lib/cli.mjs";
import { REPORT_SCHEMA } from "./lib/e2e-report.mjs";
import { parseFlags, stripDashes } from "./lib/flags.mjs";
import { isPlainObject, nonEmptyString, nonNegativeNumber } from "./lib/guards.mjs";
import { UsageError, judgeIo, jsonText, readJsonFile, runJudge } from "./lib/read-json.mjs";
import { MIN_E2E_VERSION, dirName, supportsAppLog as supportedE2e } from "./applog-records.mjs";
import { readDeclaration } from "./overflow-check.mjs";
import { KEY_SEPARATOR, MIN_RUNS, SAMPLES_VERSION, TARGET_PLACEMENTS } from "./perf-stats.mjs";

// repeat を記録する e2e の最低のバージョンは、appLog を出すバージョン（applog-records.mjs）と同じ 0.24.0 で確かめた

/** 雛形が書く 1 回分の記録の形のバージョン。雛形の `PERF_RUN_VERSION` と同じ値にする。 */
export const RUN_VERSION = "1";

/** 雛形がテストに付ける名前の先頭。後ろに「 <path> <幅>x<高さ>」が続く。 */
export const TITLE_PREFIX = "性能の採取";

/** Chromium 系のブラウザの User-Agent からバージョンを読む。headless shell は HeadlessChrome と名乗る。 */
const CHROME_UA = /\b(HeadlessChrome|Chrome)\/(\d+(?:\.\d+)*)/u;

/**
 * 1 組の定義。name と label は perf-stats.mjs の組の鍵になる。
 * @typedef {{ name: string, path: string, label: string, width: number, height: number, title: string }} Pair
 */

/**
 * 読んだ 1 回分の記録。
 * @typedef {{ file: string, pair: string, started: number, finished: number, settle: number, values: Record<string, number | null>, context: Record<string, unknown>, placement: string, runner: Record<string, unknown> }} RunRecord
 */

/**
 * metadata.json の capture_conditions から、組の一覧（幅 × ページの順）と、perf-stats.mjs が読む組の定義を作る。
 * 組の定義は、ページの name を path そのもの、幅の label を「<幅>x<高さ>」にした capture_conditions の形である。
 * @param {unknown} metadata
 * @returns {{ slug: string, pairs: Pair[], capture: { pages: { name: string, path: string }[], viewports: { label: string, width: number, height: number }[] } }}
 */
export function capturePairs(metadata) {
  const decl = readDeclaration(metadata);
  // path は perf-stats.mjs の組の鍵（ページ名）になり、鍵の区切りの | を含むと集計で止まる。ここで先に止める
  const bad = decl.pages.find((path) => path.includes(KEY_SEPARATOR));
  if (bad !== undefined)
    throw new UsageError(
      `capture_conditions.pages の path が性能の組の鍵の区切り（${KEY_SEPARATOR}）を含む: ${bad}`,
    );
  const pages = decl.pages.map((path) => ({ name: path, path }));
  const viewports = decl.viewports.map((v) => ({
    label: `${v.width}x${v.height}`,
    width: v.width,
    height: v.height,
  }));
  const pairs = viewports.flatMap((v) =>
    pages.map((p) => ({ ...p, ...v, title: `${TITLE_PREFIX} ${p.path} ${v.label}` })),
  );
  return { slug: decl.slug, pairs, capture: { pages, viewports } };
}

/**
 * ISO 8601 の時刻をミリ秒にする。読めなければ UsageError。
 * @param {unknown} v
 * @param {string} where
 * @returns {number}
 */
function timeOf(v, where) {
  const t = typeof v === "string" ? Date.parse(v) : Number.NaN;
  if (!Number.isFinite(t)) throw new UsageError(`${where} が ISO 8601 の時刻でない`);
  return t;
}

/**
 * 結果の JSON の実行を読み、性能の採取のテストの結果を組ごとの repeat の一覧にする。
 * @param {unknown} report
 * @param {{ side: string, pairs: Pair[], where: string }} ctx
 * @returns {{ window: { start: number, end: number }, repeats: Map<string, number[]>, e2e: string, engine: Record<string, unknown>, problems: string[] }}
 */
export function readReport(report, { side, pairs, where }) {
  const head = readRunHeader(report, { side, where });
  /** @type {Map<string, number[]>} */
  const repeats = new Map(pairs.map((p) => [p.title, []]));
  const problems = [];
  for (const [i, r] of head.results.entries()) {
    const hit = perfResult(r, side, `${where} の results[${i}]`);
    if (hit === null) continue;
    const list = repeats.get(hit.title);
    if (list === undefined) {
      problems.push(
        `capture_conditions に無い組のテストがある（宣言を変えたなら採り直す）: ${hit.title}`,
      );
      continue;
    }
    const problem = resultProblem(hit.result, hit.title);
    if (problem !== null) problems.push(problem);
    else list.push(Number(hit.result.repeat));
  }
  const { window, e2e, engine } = head;
  return { window, repeats, e2e, engine, problems };
}

/**
 * 結果の JSON の形・e2e のバージョン・実行の時刻・target の engine を読む。
 * @param {unknown} report
 * @param {{ side: string, where: string }} ctx
 */
function readRunHeader(report, { side, where }) {
  if (!isPlainObject(report) || report.schemaVersion !== REPORT_SCHEMA)
    throw new UsageError(`${where} が e2e の結果（schemaVersion: ${REPORT_SCHEMA}）でない`);
  const run = report.run;
  if (!isPlainObject(run) || !isArray(run.results) || !isArray(run.targets))
    throw new UsageError(`${where} に run.results か run.targets が無い`);
  const runner = isPlainObject(run.runner) ? run.runner : {};
  if (!supportedE2e(runner.version))
    throw new UsageError(
      `${where} の e2e のバージョン（${JSON.stringify(runner.version)}）が確かめた ${MIN_E2E_VERSION.join(".")} より古い`,
    );
  const window = {
    start: timeOf(run.startedAt, `${where} の run.startedAt`),
    end: timeOf(run.finishedAt, `${where} の run.finishedAt`),
  };
  return {
    window,
    results: run.results,
    e2e: String(runner.version),
    engine: targetEngine(run.targets, { side, where }),
  };
}

/**
 * target の engine（name と version）を読む。
 * @param {unknown[]} targets
 * @param {{ side: string, where: string }} ctx
 * @returns {Record<string, unknown>}
 */
function targetEngine(targets, { side, where }) {
  const target = targets.find((t) => isPlainObject(t) && t.id === side);
  const engine = isPlainObject(target) && isPlainObject(target.engine) ? target.engine : null;
  if (engine === null || !nonEmptyString(engine.name) || !nonEmptyString(engine.version))
    throw new UsageError(`${where} の run.targets に ${side} の engine の name と version が無い`);
  return engine;
}

/**
 * 性能の採取のテストの結果なら、テストの名前と結果を返す。ほかのテスト・別の target・選ばれなかった結果は null。
 * @param {unknown} r
 * @param {string} side
 * @param {string} where
 * @returns {{ title: string, result: Record<string, unknown> } | null}
 */
function perfResult(r, side, where) {
  if (!isPlainObject(r)) throw new UsageError(`${where} がオブジェクトでない`);
  if (r.targetId !== side || r.selected !== true) return null;
  if (!isArray(r.titlePath) || r.titlePath.length === 0)
    throw new UsageError(`${where} に titlePath が無い`);
  const title = String(r.titlePath.at(-1));
  return title.startsWith(`${TITLE_PREFIX} `) ? { title, result: r } : null;
}

/**
 * 1 つの結果が、1 回の試行で通っていなければ理由を返す。
 * 再試行した結果は、読み込みが 2 回あって記録の数が合わないので、通ったことにしない。
 * @param {Record<string, unknown>} r
 * @param {string} title
 * @returns {string | null}
 */
function resultProblem(r, title) {
  if (typeof r.repeat !== "number" || !Number.isInteger(r.repeat) || r.repeat < 0)
    return `repeat が 0 以上の整数でない: ${title}`;
  if (r.status !== "passed")
    return `passed でない（${String(r.status)}）: ${title} repeat ${r.repeat}`;
  if (!isArray(r.attempts) || r.attempts.length !== 1)
    return `試行が 1 回でない（--retries 0 で採り直す）: ${title} repeat ${r.repeat}`;
  return null;
}

/**
 * 組ごとの repeat が 0〜R-1 を 1 回ずつ持ち、どの組も同じ R かを確かめる。
 * @param {Map<string, number[]>} repeats
 * @param {string[]} problems - 足りない・重なる理由を足す
 * @returns {number | null} R。決められなければ null
 */
export function repeatCount(repeats, problems) {
  /** @type {Set<number>} */
  const counts = new Set();
  for (const [title, list] of repeats) {
    const sorted = [...list].sort((a, b) => a - b);
    if (sorted.length === 0) {
      problems.push(`通った結果が無い: ${title}`);
      continue;
    }
    if (!sorted.every((v, i) => v === i))
      problems.push(`repeat が 0 から 1 つずつ並ばない（${sorted.join(",")}）: ${title}`);
    counts.add(sorted.length);
  }
  if (counts.size > 1) {
    problems.push(`組によって回数が違う（${[...counts].sort((a, b) => a - b).join(",")}）`);
    return null;
  }
  const [count] = counts;
  if (count === undefined) return null;
  if (count - 1 < MIN_RUNS) {
    problems.push(
      `ウォームアップを除いた回数 ${count - 1} が ${MIN_RUNS} より少ない（--repeat-each を ${MIN_RUNS + 1} 以上にする）`,
    );
    return null;
  }
  return count;
}

/**
 * 1 回分の記録の数値を読む。
 * @param {unknown} values
 * @param {string} where
 * @returns {Record<string, number | null>}
 */
function readValues(values, where) {
  if (!isPlainObject(values)) throw new UsageError(`${where} の values が無い`);
  const lcp = values.lcp;
  if (lcp !== null && !nonNegativeNumber(lcp))
    throw new UsageError(`${where} の values.lcp が null か 0 以上の数でない`);
  /** @type {Record<string, number | null>} */
  const out = { lcp };
  for (const m of ["cls", "tbt", "ttfb"]) {
    if (!nonNegativeNumber(values[m]))
      throw new UsageError(`${where} の values.${m} が 0 以上の数でない`);
    out[m] = values[m];
  }
  return out;
}

/**
 * 1 回分の記録の環境（コンテキストの設定・置き場所・機械）を読む。
 * @param {Record<string, unknown>} doc
 * @param {string} where
 */
function readEnvironment(doc, where) {
  const c = doc.context;
  if (
    !isPlainObject(c) ||
    !nonEmptyString(c.user_agent) ||
    !nonNegativeNumber(c.device_pixel_ratio) ||
    !nonEmptyString(c.language) ||
    !nonEmptyString(c.timezone)
  )
    throw new UsageError(
      `${where} の context に user_agent・device_pixel_ratio・language・timezone が無い`,
    );
  if (typeof doc.target_placement !== "string" || !TARGET_PLACEMENTS.includes(doc.target_placement))
    throw new UsageError(`${where} の target_placement が ${TARGET_PLACEMENTS.join(" / ")} でない`);
  const r = doc.runner;
  if (
    !isPlainObject(r) ||
    !nonEmptyString(r.platform) ||
    !nonEmptyString(r.arch) ||
    !nonEmptyString(r.cpu_model) ||
    !Number.isInteger(r.cpu_count) ||
    Number(r.cpu_count) < 1
  )
    throw new UsageError(`${where} の runner に platform・arch・cpu_model・cpu_count が無い`);
  const context = {
    user_agent: c.user_agent,
    device_pixel_ratio: c.device_pixel_ratio,
    language: c.language,
    timezone: c.timezone,
  };
  const runner = {
    platform: r.platform,
    arch: r.arch,
    cpu_model: r.cpu_model,
    cpu_count: r.cpu_count,
  };
  return { context, placement: doc.target_placement, runner };
}

/**
 * 形は読めるが、今回の採取のものでない記録（side・slug・target が違う、capture_conditions に無い組）なら、理由を返す。
 * 前の実行の残りなので、形の誤り（exit 2）ではなく採り直し（exit 1）として扱う。形を読めない記録は null を返し、readRun が止める。
 * @param {unknown} doc
 * @param {{ side: string, slug: string, target: string | null, pairs: Pair[] }} ctx
 * @returns {string | null}
 */
export function staleRun(doc, ctx) {
  if (!isPlainObject(doc) || doc.version !== RUN_VERSION) return null;
  if (doc.side !== ctx.side || doc.slug !== ctx.slug || doc.target !== ctx.target)
    return "side・slug・target が違う";
  const v = isPlainObject(doc.viewport) ? doc.viewport : {};
  const hit = ctx.pairs.some(
    (p) => p.path === doc.page && p.width === v.width && p.height === v.height,
  );
  return hit ? null : "capture_conditions に無い組";
}

/**
 * 1 回分の記録を読む。
 * @param {unknown} doc
 * @param {{ file: string, side: string, slug: string, target: string | null, pairs: Pair[] }} ctx
 * @returns {RunRecord}
 */
export function readRun(doc, ctx) {
  const where = ctx.file;
  if (!isPlainObject(doc) || doc.version !== RUN_VERSION)
    throw new UsageError(`${where} が性能の記録（version: ${RUN_VERSION}）でない`);
  // side・slug・target が違う記録と、組に無い記録は、staleRun が先に除いている
  const v = isPlainObject(doc.viewport) ? doc.viewport : {};
  const pair = ctx.pairs.find(
    (p) => p.path === doc.page && p.width === v.width && p.height === v.height,
  );
  if (pair === undefined)
    throw new UsageError(`${where} の page と viewport が capture_conditions の組に無い`);
  const started = doc.started_at_ms;
  const finished = doc.finished_at_ms;
  if (
    !Number.isInteger(started) ||
    !Number.isInteger(finished) ||
    Number(finished) < Number(started)
  )
    throw new UsageError(`${where} の started_at_ms と finished_at_ms が整数の時刻の順でない`);
  if (!Number.isInteger(doc.settle_ms) || Number(doc.settle_ms) < 0)
    throw new UsageError(`${where} の settle_ms が 0 以上の整数でない`);
  const env = readEnvironment(doc, where);
  return {
    file: ctx.file,
    pair: pair.title,
    started: Number(started),
    finished: Number(finished),
    settle: Number(doc.settle_ms),
    values: readValues(doc.values, where),
    ...env,
  };
}

/**
 * 記録の時刻を確かめる。結果の JSON の実行の外の記録（前の実行の残り）と、重なる記録（並列の実行）を理由に足す。
 * @param {RunRecord[]} runs
 * @param {{ start: number, end: number }} window
 * @param {string[]} problems
 */
export function checkTiming(runs, window, problems) {
  for (const r of runs) {
    if (r.started < window.start || r.finished > window.end)
      problems.push(
        `結果の JSON の実行の外で書いた記録がある（前の実行の記録を消してから採り直す）: ${r.file}`,
      );
  }
  const sorted = [...runs].sort((a, b) => a.started - b.started);
  for (let i = 1; i < sorted.length; i += 1) {
    if (sorted[i].started < sorted[i - 1].finished)
      problems.push(
        `読み込みの時刻が重なる（--workers 1 で採り直す）: ${sorted[i - 1].file} と ${sorted[i].file}`,
      );
  }
}

/**
 * 環境の指紋がすべての記録で同じかを確かめる。
 * @param {RunRecord[]} runs
 * @param {string[]} problems
 */
function checkFingerprint(runs, problems) {
  const prints = new Set(
    runs.map((r) => JSON.stringify([r.settle, r.context, r.placement, r.runner])),
  );
  if (prints.size > 1)
    problems.push(
      `記録によって環境（ブラウザ・コンテキストの設定・置き場所・機械・待つ時間）が違う（${prints.size} 通り）`,
    );
}

/**
 * 記録の環境から、perf-stats.mjs の environment を作る。Chromium 系でなければ理由を足して null を返す。
 * @param {RunRecord} first
 * @param {{ e2e: string, engine: Record<string, unknown> }} report
 * @param {string[]} problems
 */
export function environmentOf(first, report, problems) {
  const m = CHROME_UA.exec(String(first.context.user_agent));
  if (m === null) {
    problems.push(
      `User-Agent が Chromium 系でない（LCP と longtask は Chromium 系でしか観測できない）: ${String(first.context.user_agent)}`,
    );
    return null;
  }
  return {
    browser_name: "chromium",
    browser_version: m[2],
    channel: null,
    headless: m[1] === "HeadlessChrome",
    target_placement: first.placement,
    context_options: first.context,
    launch_options: {
      runner: "e2e",
      e2e_version: report.e2e,
      engine: `${String(report.engine.name)} ${String(report.engine.version)}`,
    },
    runner: first.runner,
  };
}

/**
 * 組ごとに記録を時刻の順に並べ、最初の 1 回を捨てて samples にする。数が R と違う組は理由に足す。
 * @param {RunRecord[]} runs
 * @param {{ pairs: Pair[], count: number, problems: string[] }} ctx
 */
export function samplesOf(runs, { pairs, count, problems }) {
  const samples = [];
  for (const p of pairs) {
    const mine = runs.filter((r) => r.pair === p.title).sort((a, b) => a.started - b.started);
    if (mine.length !== count) {
      problems.push(`記録の数 ${mine.length} が通った回数 ${count} と違う: ${p.title}`);
      continue;
    }
    for (const [i, r] of mine.slice(1).entries())
      samples.push({ page: p.name, viewport: p.label, run: i + 1, ...r.values });
  }
  return samples;
}

/**
 * 結果の JSON と 1 回分の記録から、採取を作る。そろわなければ problems に理由を並べ、doc は null。
 * @param {{ report: unknown, runDocs: { file: string, doc: unknown }[], metadata: unknown }} input
 * @param {{ side: "current" | "new", slug: string, target: string | null, tree: string | null, where: string }} ctx
 * @returns {{ doc: Record<string, unknown> | null, pairs: Pair[], capture: ReturnType<typeof capturePairs>["capture"], problems: string[] }}
 */
export function buildSamples(input, ctx) {
  const { slug, pairs, capture } = capturePairs(input.metadata);
  if (slug !== ctx.slug)
    throw new UsageError(`metadata.json の slug（${slug}）が --slug（${ctx.slug}）と違う`);
  const report = readReport(input.report, { side: ctx.side, pairs, where: ctx.where });
  const problems = [...report.problems];
  const count = repeatCount(report.repeats, problems);
  const current = input.runDocs.filter(({ file, doc }) => {
    const stale = staleRun(doc, { ...ctx, pairs });
    if (stale !== null)
      problems.push(
        `前の実行か別の機能の記録がある（${stale}。perf-runs/ を消して採り直す）: ${file}`,
      );
    return stale === null;
  });
  const runs = current.map(({ file, doc }) => readRun(doc, { ...ctx, file, pairs }));
  if (runs.length === 0)
    problems.push("1 回分の記録が 1 件も無い（雛形を PARITY_PERF_CAPTURE=1 で実行する）");
  checkTiming(runs, report.window, problems);
  checkFingerprint(runs, problems);
  const environment = runs.length > 0 ? environmentOf(runs[0], report, problems) : null;
  const samples = count === null ? [] : samplesOf(runs, { pairs, count, problems });
  if (problems.length > 0 || count === null || environment === null)
    return { doc: null, pairs, capture, problems };
  const doc = {
    version: SAMPLES_VERSION,
    side: ctx.side,
    slug: ctx.slug,
    target: ctx.target,
    ...(ctx.tree === null ? {} : { tree: ctx.tree }),
    measured_at: new Date(report.window.start).toISOString(),
    capture,
    environment,
    settings: { runs: count - 1, warmup: 1, settle_ms: runs[0].settle, cache: "cold", workers: 1 },
    samples,
  };
  return { doc, pairs, capture, problems };
}

/**
 * perf-stats.mjs が読む組の定義を、前の perf-metadata.json に重ねる。performance（基準と下限の履歴）は残す。
 * @param {unknown} previous - 前の perf-metadata.json。無ければ null
 * @param {{ slug: string, capture: ReturnType<typeof capturePairs>["capture"] }} ctx
 * @returns {Record<string, unknown>}
 */
export function perfMetadataOf(previous, { slug, capture }) {
  if (previous !== null && !isPlainObject(previous))
    throw new UsageError("perf-metadata.json がオブジェクトでない");
  const base = previous ?? {};
  if (previous !== null && previous.slug !== slug)
    throw new UsageError(`perf-metadata.json の slug（${String(previous.slug)}）が ${slug} でない`);
  return {
    _note:
      "spec-parity の perf-records.mjs が書く、性能の基準の置き場所。capture_conditions は metadata.json の capture_conditions から作り、performance は perf-stats.mjs summarize --write が書く。手で書き換えない",
    ...base,
    slug,
    mode: "feature",
    capture_conditions: capture,
  };
}

const USAGE =
  "usage: perf-records.mjs --report <結果の JSON> --side current|new --slug <slug> [--target <target> --tree <new.tree>] [--root <リポジトリのルート>]";

/**
 * 引数を読む。
 * @param {string[]} argv
 * @returns {{ report: string, side: "current" | "new", slug: string, target: string | null, tree: string | null, root: string | undefined }}
 */
function readOptions(argv) {
  const parsed = parseFlags(argv, {
    values: ["--report", "--side", "--slug", "--target", "--tree", "--root"],
  });
  if (parsed.error !== undefined) throw new UsageError(parsed.error);
  const opts = stripDashes(parsed.strings);
  if (!nonEmptyString(opts.report)) throw new UsageError("--report が要る");
  const side = opts.side;
  if (side !== "current" && side !== "new")
    throw new UsageError(`--side は current か new（${String(side)}）`);
  if (side === "current" && (opts.target !== undefined || opts.tree !== undefined))
    throw new UsageError("--side current には --target と --tree を付けない");
  if (side === "new" && (!nonEmptyString(opts.tree) || opts.tree === "none"))
    throw new UsageError(
      "--side new には --tree（verify-metadata.json の new.tree。none は受けない）が要る",
    );
  return {
    report: opts.report,
    side,
    slug: dirName(opts.slug, "--slug"),
    target: side === "new" ? dirName(opts.target, "--target") : null,
    tree: side === "new" ? String(opts.tree) : null,
    root: opts.root,
  };
}

/**
 * 1 回分の記録のファイル（*.json）を読む。ディレクトリが無ければ空（listDir が空を返す）。
 * @param {string} dir
 * @param {{ listDir: (p: string) => string[] } & import("./lib/read-json.mjs").JudgeIo} io
 */
function readRunDocs(dir, io) {
  return io
    .listDir(dir)
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => ({ file: join(dir, name), doc: readJsonFile(join(dir, name), io) }));
}

/**
 * @param {string[]} argv - process.argv.slice(2)
 * @param {Partial<import("./lib/read-json.mjs").JudgeIo> & { listDir?: (p: string) => string[] }} [deps]
 * @returns {number}
 */
export function main(argv, deps = {}) {
  const listDir =
    deps.listDir ?? ((/** @type {string} */ p) => (existsSync(p) ? readdirSync(p) : []));
  const io = { ...judgeIo(deps), listDir };
  return runJudge({ io, usage: USAGE }, () => {
    const opts = readOptions(argv);
    const base = join(resolve(io.cwd, opts.root ?? "."), ".replace", "parity", opts.slug);
    const sideDir = opts.target === null ? base : join(base, "new", opts.target);
    const metadata = readJsonFile(join(base, "metadata.json"), io);
    const { doc, pairs, capture, problems } = buildSamples(
      {
        report: readJsonFile(opts.report, io),
        runDocs: readRunDocs(join(sideDir, "perf-runs"), io),
        metadata,
      },
      {
        side: opts.side,
        slug: opts.slug,
        target: opts.target,
        tree: opts.tree,
        where: opts.report,
      },
    );
    if (doc === null) {
      for (const p of problems) io.stderr(`error: ${p}\n`);
      io.stdout(jsonText({ tool: "perf-records", written: null, problems }));
      return 1;
    }
    const samplesPath = join(sideDir, "perf-samples.json");
    if (opts.side === "current") {
      const metaPath = join(base, "perf-metadata.json");
      const previous = io.exists(metaPath) ? readJsonFile(metaPath, io) : null;
      io.writeFile(metaPath, jsonText(perfMetadataOf(previous, { slug: opts.slug, capture })));
    }
    io.writeFile(samplesPath, jsonText(doc));
    io.stdout(
      jsonText({
        tool: "perf-records",
        written: samplesPath,
        pairs: pairs.length,
        runs: doc.settings,
      }),
    );
    return 0;
  });
}

if (isCliEntry(import.meta.url)) {
  // process.exit は書き込み中の stdout を捨てるため、終了コードだけ設定して自然終了させる。
  process.exitCode = main(process.argv.slice(2));
}
