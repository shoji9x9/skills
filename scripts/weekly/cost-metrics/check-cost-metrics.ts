// チェックと CI の費用の指標を集め、直す候補を挙げる（Issue #939。親は #508 の週次のセルフ点検）。
// 週次のワークフロー（.github/workflows/check-cost-metrics.yml）が実行し、候補を追跡 Issue に載せる。
// 候補を挙げるだけで、チェックを廃止するか、ジョブを直すかは人が決める。
//
// 集める指標は次の 6 つである。対象と閾値は、隣の check-cost-metrics.json で決める。
// - 空の免除・保留の一覧: check-cost-metrics.json の lists に挙げた一覧のファイルが空になっている（readers は確かめず、案内として添える）
// - 修正の PR が多いチェック: 直近の期間に、チェックのファイルを変えた fix の PR の数（lists の一覧と fix_prs.exclude のファイルは数えない）
// - GitHub Actions のジョブの所要時間: 直近の期間と前の期間の中央値を比べ、遅くなったジョブを挙げる（最大値は所要時間の表にだけ載せる）
// - セッションの開始時に読み込む文書のバイト数: 起点のファイルと `@path` で取り込む文書の合計が、上限の報告の割合に達したら挙げる（session-context.ts）
//   Antigravity CLI が読む文書（agy_context）は、取り込みの形と上限が違うので別に数える。
//   起点のファイルごとに `@[label](path)` の取り込みを展開した後の大きさを数え、1 ファイルを読む上限の報告の割合に達したものを挙げる
// - kaizen の学び: status ごとの件数と増減・直近の期間の記録と適用と忘却・適用までの日数・古い pending・再発を数え、閾値を超えたら挙げる（kaizen-learnings.ts）
// - テストと実装の行数: 直近の期間の増分と比を数え、テスト ÷ 実装の比の上昇率が上限を超えたら挙げる（test-lines.ts）
//
// 確かめられなかったものを「該当なし」として扱わない。次のときは exit 1 で止まる。
// - 設定・一覧のファイルを読めない
// - セッションの開始時に読み込む文書と Antigravity CLI が読む文書（起点か取り込み先）が無い
// - git の履歴が浅い
// - kaizen の学びを読めない、または学びの status が git の履歴と食い違う（kaizen-learnings.ts の冒頭に条件がある）
// - テストと実装の行数を数えられない（test-lines.ts の冒頭に条件がある）
// - fix_prs.exclude のファイルが今無い、または数えるときにテストの本体の名前に寄せられて何も外さない
// - git や API が失敗する、または API の一覧が上限（1000 件）を超えて取りこぼす
//
// 使い方: node scripts/weekly/cost-metrics/check-cost-metrics.ts --out <本文のパス> --comment-out <コメントのパス> [--previous <前回の本文のパス>]
// 標準出力の最後の行に `due=<件数>` を出す。件数が 0 のときも本文とコメントのファイルは書く。
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isCliEntry } from "../../lib/cli/entry.ts";
import { errorMessage } from "../../lib/errors.ts";
import { isNonBlankString, isPlainObject, isRecord } from "../../lib/guards.ts";
import { isArray } from "../../lib/is-array.ts";
import { defaultRunner, type Runner } from "./runner.ts";
import { median } from "./median.ts";
import {
  type AgyContextFile,
  agyContextFiles,
  type ContextFile,
  sessionContextFiles,
} from "./session-context.ts";
import {
  collectKaizen,
  type KaizenConfig,
  type KaizenFinding,
  type KaizenMetrics,
  kaizenFindings,
  kaizenTable,
} from "./kaizen-learnings.ts";
import {
  collectTestLines,
  type TestLinesConfig,
  type TestLinesFinding,
  parseTestLinesConfig,
  testLinesFindings,
  type TestLinesMetrics,
  testLinesTable,
} from "./test-lines.ts";
import {
  formatDiffComment,
  kindTracking,
  naturalOrder,
  parseTrackingCli,
  tableCell,
} from "../../lib/text/tracking-diff.ts";

const CONFIG = join(dirname(fileURLToPath(import.meta.url)), "check-cost-metrics.json");
const DAY_MS = 24 * 60 * 60 * 1000;

export { defaultRunner, type Runner };

/** ジョブの API を並べて呼ぶ数。API は run ごとに 1 回呼び、1 回に数秒かかるので、1 件ずつでは run の数に比例して長くなる。 */
const CONCURRENCY = 8;

/** items を limit 件ずつ並べて処理し、入力の順で結果を返す。1 件でも失敗したら reject する。 */
export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  task: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  // 1 つの反復子を全員で読み、次の 1 件を取り合う。
  const entries = items.entries();
  const worker = async (): Promise<void> => {
    for (const [index, item] of entries) results[index] = await task(item);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

// ---- 設定

export type CountRule =
  | { kind: "json-array"; key: string }
  | { kind: "json-object"; key: string }
  | { kind: "json-arrays"; exclude: string[] }
  | { kind: "ts-export"; export: string };
type FixExclude = { file: string; reason: string };
/** keepEmpty は、意図して空にしている一覧の理由。書いた一覧は空でも候補に挙げない。 */
type ListTarget = { file: string; count: CountRule; readers: string[]; keepEmpty?: string };
export type Config = {
  lists: ListTarget[];
  /** exclude は、チェックの本体ではないので数えないファイル（起動の設定・宣言の一覧）と、その理由。 */
  fixPrs: { days: number; min: number; paths: string[]; exclude?: FixExclude[] };
  durations: {
    days: number;
    workflows: string[];
    minRuns: number;
    minRatio: number;
    minSeconds: number;
  };
  /** entries は読み込みの起点のファイル、reportRatio は limitBytes に対して候補に挙げる割合（0 より大きく 1 以下）。 */
  sessionContext: { entries: string[]; limitBytes: number; reportRatio: number };
  /** Antigravity CLI が読む文書。fileLimitBytes は 1 ファイルを読む上限で、取り込みを展開した後の起点のファイルが reportRatio に達したら挙げる。 */
  agyContext: { entries: string[]; fileLimitBytes: number; reportRatio: number };
  /** dir は学びのディレクトリ、days は直近の期間、stale_days は古い pending の日数、max_* は候補に挙げない上限の件数。 */
  kaizen: KaizenConfig;
  /** tests と implementation は数えるファイルの glob、max_ratio_increase_percent はテスト ÷ 実装の比の上昇率の上限（百分率の整数）。 */
  testLines: TestLinesConfig;
};

function stringList(value: unknown, where: string): string[] {
  if (!isArray(value) || value.length === 0 || !value.every(isNonBlankString)) {
    throw new Error(`${where} が、空でない文字列の空でない配列でない`);
  }
  return [...value];
}

function positive(value: unknown, where: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new Error(`${where} が正の数でない`);
  }
  return value;
}

function parseCountRule(value: unknown, where: string): CountRule {
  if (!isRecord(value)) throw new Error(`${where} がオブジェクトでない`);
  const { kind } = value;
  if (kind === "json-array" || kind === "json-object") {
    if (!isNonBlankString(value["key"])) throw new Error(`${where}.key が無い`);
    return { kind, key: value["key"] };
  }
  if (kind === "json-arrays") {
    const exclude = value["exclude"];
    if (!isArray(exclude) || !exclude.every(isNonBlankString)) {
      throw new Error(`${where}.exclude が文字列の配列でない`);
    }
    return { kind, exclude: [...exclude] };
  }
  if (kind === "ts-export") {
    if (!isNonBlankString(value["export"])) throw new Error(`${where}.export が無い`);
    return { kind, export: value["export"] };
  }
  throw new Error(`${where}.kind が知らない値: ${JSON.stringify(kind)}`);
}

function parseList(value: unknown, index: number): ListTarget {
  const where = `lists[${index}]`;
  if (!isRecord(value) || !isNonBlankString(value["file"])) {
    throw new Error(`${where}.file が無い`);
  }
  const keep = value["keep_empty"];
  if (keep !== undefined && !isNonBlankString(keep)) {
    throw new Error(`${where}.keep_empty が空でない文字列（空のままにする理由）でない`);
  }
  return {
    file: value["file"],
    count: parseCountRule(value["count"], `${where}.count`),
    readers: stringList(value["readers"], `${where}.readers`),
    ...(keep === undefined ? {} : { keepEmpty: keep }),
  };
}

/** 最初に重複した値。重複が無ければ undefined。 */
function firstDuplicate(values: readonly string[]): string | undefined {
  return values.find((v, i) => values.indexOf(v) !== i);
}

/** fix_prs.exclude を読む。理由の無い項目と、同じファイルの重複は例外にする。 */
function parseFixExclude(value: unknown): FixExclude[] | undefined {
  if (value === undefined) return undefined;
  if (!isArray(value)) throw new Error("fix_prs.exclude が配列でない");
  const entries = value.map((entry, index): FixExclude => {
    const where = `fix_prs.exclude[${index}]`;
    if (!isRecord(entry) || !isNonBlankString(entry["file"]))
      throw new Error(`${where}.file が無い`);
    if (!isNonBlankString(entry["reason"])) {
      throw new Error(`${where}.reason が空でない文字列（数えない理由）でない`);
    }
    return { file: entry["file"], reason: entry["reason"] };
  });
  const duplicated = firstDuplicate(entries.map((e) => e.file));
  if (duplicated !== undefined)
    throw new Error(`fix_prs.exclude の file が重複している: ${duplicated}`);
  return entries;
}

/** 0 以上の整数。上限の件数は 0（1 件でもあれば挙げる）を許す。 */
function count(value: unknown, where: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new Error(`${where} が 0 以上の整数でない`);
  }
  return value;
}

/**
 * リポジトリのルートからの相対のディレクトリ。git の出力のパスと文字列で比べるので、
 * 末尾の `/`・`./`・`..`・絶対パスのように、同じ場所を別の字面で書いた値は例外にする。
 */
function relativeDir(value: unknown, where: string): string {
  if (!isNonBlankString(value)) throw new Error(`${where} が空でない文字列でない`);
  const parts = value.split("/");
  if (parts.some((p) => p === "" || p === "." || p === "..")) {
    throw new Error(
      `${where} がルートからの相対パス（末尾の / や . と .. を含まない形）でない: ${value}`,
    );
  }
  return value;
}

/** 0 より大きく 1 以下の割合。1 を超えると、上限を超えても候補に挙げない設定になるので例外にする。 */
function ratio(value: unknown, where: string): number {
  const found = positive(value, where);
  if (found > 1) throw new Error(`${where} が 1 を超えている`);
  return found;
}

function section(value: Record<string, unknown>, key: string): Record<string, unknown> {
  const found = value[key];
  if (!isRecord(found)) throw new Error(`${key} がオブジェクトでない`);
  return found;
}

/** check-cost-metrics.json を読む。足りない・型の違う項目は例外にする。 */
export function parseConfig(text: string): Config {
  const value: unknown = JSON.parse(text);
  if (!isRecord(value) || !isArray(value["lists"]) || value["lists"].length === 0) {
    throw new Error("lists が空でない配列でない");
  }
  const fix = section(value, "fix_prs");
  const dur = section(value, "durations");
  const ctx = section(value, "session_context");
  const agy = section(value, "agy_context");
  const kz = section(value, "kaizen");
  const lists = value["lists"].map(parseList);
  // 同じ一覧を 2 回書くと、識別子が重複し、次の実行が前回の本文を読めなくなる。
  const duplicated = firstDuplicate(lists.map((l) => l.file));
  if (duplicated !== undefined) throw new Error(`lists の file が重複している: ${duplicated}`);
  const exclude = parseFixExclude(fix["exclude"]);
  return {
    lists,
    fixPrs: {
      days: positive(fix["days"], "fix_prs.days"),
      min: positive(fix["min"], "fix_prs.min"),
      paths: stringList(fix["paths"], "fix_prs.paths"),
      ...(exclude === undefined ? {} : { exclude }),
    },
    durations: {
      days: positive(dur["days"], "durations.days"),
      workflows: stringList(dur["workflows"], "durations.workflows"),
      minRuns: positive(dur["min_runs"], "durations.min_runs"),
      minRatio: positive(dur["min_ratio"], "durations.min_ratio"),
      minSeconds: positive(dur["min_seconds"], "durations.min_seconds"),
    },
    sessionContext: {
      entries: stringList(ctx["entries"], "session_context.entries"),
      limitBytes: positive(ctx["limit_bytes"], "session_context.limit_bytes"),
      reportRatio: ratio(ctx["report_ratio"], "session_context.report_ratio"),
    },
    agyContext: {
      entries: stringList(agy["entries"], "agy_context.entries"),
      fileLimitBytes: positive(agy["file_limit_bytes"], "agy_context.file_limit_bytes"),
      reportRatio: ratio(agy["report_ratio"], "agy_context.report_ratio"),
    },
    kaizen: {
      dir: relativeDir(kz["dir"], "kaizen.dir"),
      days: positive(kz["days"], "kaizen.days"),
      staleDays: positive(kz["stale_days"], "kaizen.stale_days"),
      maxPending: count(kz["max_pending"], "kaizen.max_pending"),
      maxStale: count(kz["max_stale"], "kaizen.max_stale"),
    },
    testLines: parseTestLinesConfig(value["test_lines"]),
  };
}

// ---- 指標 1: 空の免除・保留の一覧

function lengthOf(value: unknown, where: string, kind: "array" | "object"): number {
  if (kind === "array") {
    if (!isArray(value)) throw new Error(`${where} が配列でない`);
    return value.length;
  }
  if (!isRecord(value)) throw new Error(`${where} がオブジェクトでない`);
  return Object.keys(value).length;
}

/** 一覧の件数を数える。value は JSON を読んだ値か、ts-export ならモジュールの名前空間。 */
export function countEntries(rule: CountRule, value: unknown, file: string): number {
  if (!isRecord(value)) throw new Error(`${file} がオブジェクトでない`);
  switch (rule.kind) {
    case "json-array":
      return lengthOf(value[rule.key], `${file} の ${rule.key}`, "array");
    case "json-object":
      return lengthOf(value[rule.key], `${file} の ${rule.key}`, "object");
    case "ts-export": {
      // Map や Set は Object.keys が 0 件を返し、要素があっても空として扱ってしまうので、配列と素のオブジェクトだけを数える。
      const exported = value[rule.export];
      if (isArray(exported)) return exported.length;
      if (isPlainObject(exported)) return Object.keys(exported).length;
      throw new Error(`${file} の ${rule.export} が配列か素のオブジェクトでない`);
    }
    case "json-arrays": {
      const arrays = Object.entries(value).filter(
        ([key, v]) => isArray(v) && !rule.exclude.includes(key),
      );
      if (arrays.length === 0) throw new Error(`${file} に数える配列が無い`);
      return arrays.reduce((sum, [, v]) => sum + lengthOf(v, file, "array"), 0);
    }
  }
}

export type Finding =
  | {
      kind: "empty-list" | "fix-heavy" | "slow-job" | "context-size" | "agy-context-size";
      target: string;
      detail: string;
    }
  | KaizenFinding
  | TestLinesFinding;

async function loadList(target: ListTarget, root: string): Promise<unknown> {
  const path = join(root, target.file);
  if (target.count.kind === "ts-export") {
    const module: unknown = await import(pathToFileURL(path).href);
    return module;
  }
  return JSON.parse(readFileSync(path, "utf8"));
}

/**
 * 空の一覧を挙げる。一覧を読めないときは例外にする。
 * readers は表に出す案内で、読む処理が今も一覧を読むかは確かめない（Issue #948）。
 */
export async function emptyLists(lists: readonly ListTarget[], root: string): Promise<Finding[]> {
  const findings: Finding[] = [];
  for (const target of lists) {
    const count = countEntries(target.count, await loadList(target, root), target.file);
    if (count === 0 && target.keepEmpty === undefined) {
      findings.push({ kind: "empty-list", target: target.file, detail: target.readers.join("、") });
    }
  }
  return findings;
}

// ---- 指標 2: 修正の PR が多いチェック

const RECORD = "\u001e";
const FIELD = "\u001f";
const FIX_TITLE = /^fix(\([^)]*\))?!?: /u;
const MERGE_SUBJECT = /^Merge pull request #\d+ /u;

/** first-parent の 1 件（PR のマージか、squash した PR）のタイトル。マージの commit は本文の 1 行目にタイトルがある。 */
export function prTitle(subject: string, body: string): string {
  if (!MERGE_SUBJECT.test(subject)) return subject;
  return body.split("\n").find((line) => line.trim() !== "") ?? "";
}

/**
 * テストとミューテーションテストの定義は、チェックの本体の修正として数える。
 * 同じ名前の本体が無いテスト（設定を確かめるテストなど）は、テストそのものをチェックとして数える。
 */
export function checkFileOf(path: string, exists: (path: string) => boolean = () => true): string {
  const body = path.replace(/\.test\.ts$/u, ".ts").replace(/\.mutations\.json$/u, ".ts");
  if (body === path || exists(body)) return body;
  return path.replace(/\.mutations\.json$/u, ".test.ts");
}

type LogEntry = { title: string; changes: string[][] };

/** `git log --name-status` の 1 件を読む。changes は [状態, パス...] の並び。 */
function parseLogRecord(record: string): LogEntry | null {
  const [, subject = "", body = "", status = ""] = record.split(FIELD);
  if (subject === "") return null;
  const changes = status
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => line.split("\t"));
  return { title: prTitle(subject, body), changes };
}

/**
 * fix の PR が変えたファイルごとに、PR の数を数える。ログは新しい順で、名前を変えたファイルは今の名前に寄せる。
 */
export function countFixPrs(
  log: string,
  exists: (path: string) => boolean = () => true,
): Map<string, number> {
  const check = (path: string): string => checkFileOf(path, exists);
  const renamed = new Map<string, string>();
  const current = (path: string): string => renamed.get(path) ?? path;
  const counts = new Map<string, number>();
  for (const record of log.split(RECORD)) {
    const entry = parseLogRecord(record);
    if (entry === null) continue;
    const touched = new Set<string>();
    for (const [state = "", from = "", to] of entry.changes) {
      if (state.startsWith("R") && to !== undefined) {
        renamed.set(check(from), current(check(to)));
      }
      touched.add(current(check(to ?? from)));
    }
    if (!FIX_TITLE.test(entry.title)) continue;
    for (const file of touched) counts.set(file, (counts.get(file) ?? 0) + 1);
  }
  return counts;
}

/**
 * 数えないファイルの集合。exclude のファイルが今無いときや、数えるときに別の名前（テストの本体）に寄せるときは、
 * 除外が何も外さないので例外にする。
 */
function excludedFiles(
  fix: Config["fixPrs"],
  lists: readonly string[],
  tracked: ReadonlySet<string>,
): Set<string> {
  const has = (path: string): boolean => tracked.has(path);
  const files = (fix.exclude ?? []).map((e) => e.file);
  const unmatched = files.filter((f) => !has(f) || checkFileOf(f, has) !== f);
  if (unmatched.length > 0) {
    throw new Error(
      `fix_prs.exclude のファイルが無いか、数えるときに別の名前に寄せる: ${unmatched.join(", ")}`,
    );
  }
  return new Set([...files, ...lists]);
}

/**
 * 修正の PR が多いチェックを挙げる。git の履歴が浅いときは数えられないので例外にする。
 * lists は免除・保留の一覧のファイルで、チェックの本体ではないので数えない（項目を足したり消したりするのは、ほかの修正に伴う）。
 */
export async function fixHeavyChecks(
  run: Runner,
  fix: Config["fixPrs"],
  input: { root: string; now: Date; lists: readonly string[] },
): Promise<Finding[]> {
  const { root, now, lists } = input;
  const git = (args: string[]): Promise<string> => run("git", ["-C", root, ...args]);
  if ((await git(["rev-parse", "--is-shallow-repository"])).trim() !== "false") {
    throw new Error("git の履歴が浅い（checkout の fetch-depth を 0 にする）");
  }
  const since = new Date(now.getTime() - fix.days * DAY_MS).toISOString();
  const log = await git([
    "log",
    "--first-parent",
    "-m",
    "-M",
    `--since=${since}`,
    `--format=${RECORD}%H${FIELD}%s${FIELD}%b${FIELD}`,
    "--name-status",
    "HEAD",
    "--",
    ...fix.paths,
  ]);
  // 今あるファイルの一覧は、テストの本体があるかの判定と、消えたチェックを外すのに使う。
  const tracked = new Set((await git(["ls-files"])).split("\n"));
  const excluded = excludedFiles(fix, lists, tracked);
  return [...countFixPrs(log, (path) => tracked.has(path))]
    .filter(([file, count]) => count >= fix.min && tracked.has(file) && !excluded.has(file))
    .sort(([a, x], [b, y]) => y - x || (a < b ? -1 : 1))
    .map(([file, count]) => ({
      kind: "fix-heavy",
      target: file,
      detail: `直近 ${fix.days} 日の fix の PR: ${count} 件`,
    }));
}

// ---- 指標 3: GitHub Actions のジョブの所要時間

type JobSample = { key: string; seconds: number; at: number };
type Stats = { runs: number; median: number; max: number };

async function pages(run: Runner, path: string): Promise<Record<string, unknown>[]> {
  const value: unknown = JSON.parse(await run("gh", ["api", "--paginate", "--slurp", path]));
  if (!isArray(value) || !value.every(isRecord))
    throw new Error(`${path} の応答がページの配列でない`);
  return value;
}

function items(
  page: Record<string, unknown>,
  key: string,
  path: string,
): Record<string, unknown>[] {
  const list = page[key];
  if (!isArray(list) || !list.every(isRecord)) throw new Error(`${path} の ${key} が配列でない`);
  return list;
}

function time(value: unknown, where: string): number {
  const ms = typeof value === "string" ? Date.parse(value) : Number.NaN;
  if (Number.isNaN(ms)) throw new Error(`${where} が日時でない`);
  return ms;
}

/** ジョブのキーの材料。欠けた値を "undefined" のまま使うと、別のジョブが 1 つのキーにまとまるので例外にする。 */
function text(value: unknown, where: string): string {
  if (!isNonBlankString(value)) throw new Error(`${where} が空でない文字列でない`);
  return value;
}

/** 1 つのワークフローの、成功した run を期間の始まりから取得する。1000 件を超えると取りこぼすので例外にする。 */
async function workflowRuns(
  run: Runner,
  workflow: string,
  from: Date,
): Promise<Record<string, unknown>[]> {
  const path = `repos/{owner}/{repo}/actions/workflows/${workflow}/runs?status=success&per_page=100&created=%3E%3D${from.toISOString().slice(0, 10)}`;
  const all = await pages(run, path);
  const total = all[0]?.["total_count"];
  if (typeof total !== "number") throw new Error(`${path} に total_count が無い`);
  if (total > 1000)
    throw new Error(`${workflow} の run が ${total} 件あり、API の上限で取りこぼす`);
  return all.flatMap((page) => items(page, "workflow_runs", path));
}

/** 1 つの run の、成功したジョブの所要時間を取る。キーはワークフロー・ジョブ・イベントの組。 */
export function jobSamples(
  runRecord: Record<string, unknown>,
  jobs: Record<string, unknown>[],
): JobSample[] {
  const name = text(runRecord["name"], "run の name");
  const event = text(runRecord["event"], "run の event");
  const at = time(runRecord["created_at"], "run の created_at");
  return jobs
    .filter((job) => job["conclusion"] === "success")
    .map((job) => {
      const seconds =
        (time(job["completed_at"], "job の completed_at") -
          time(job["started_at"], "job の started_at")) /
        1000;
      return { key: `${name} / ${text(job["name"], "job の name")}（${event}）`, seconds, at };
    });
}

export function stats(seconds: readonly number[]): Stats {
  const sorted = [...seconds].sort((a, b) => a - b);
  return { runs: sorted.length, median: median(sorted) ?? 0, max: sorted.at(-1) ?? 0 };
}

export type JobRow = { key: string; current: Stats; previous: Stats };

/** ジョブごとに、直近の期間と前の期間の統計を出す。境界は split（ミリ秒）で、それより前が前の期間。 */
export function compareJobs(samples: readonly JobSample[], split: number): JobRow[] {
  const groups = new Map<string, { current: number[]; previous: number[] }>();
  for (const s of samples) {
    const group = groups.get(s.key) ?? { current: [], previous: [] };
    (s.at >= split ? group.current : group.previous).push(s.seconds);
    groups.set(s.key, group);
  }
  return (
    [...groups]
      .map(([key, g]) => ({ key, current: stats(g.current), previous: stats(g.previous) }))
      // shard 2 を shard 10 より前に並べる。
      .sort((a, b) => naturalOrder(a.key, b.key))
  );
}

/**
 * 遅くなったジョブか。両方の期間に min_runs 回以上あり、中央値が割合と秒数の両方で増えたものだけを挙げる。
 * 週に 1 回だけ起動するワークフロー（outdated など）は min_runs に届かないので候補に挙げず、所要時間の表にだけ載せる。
 * 1 回ずつの値は実行ごとのばらつきが大きく、比べても遅くなったと判断できないためである。
 */
export function isSlower(row: JobRow, dur: Config["durations"]): boolean {
  const { current, previous } = row;
  if (current.runs < dur.minRuns || previous.runs < dur.minRuns) return false;
  const diff = current.median - previous.median;
  return diff >= dur.minSeconds && current.median >= previous.median * (1 + dur.minRatio);
}

/** run の対象の repository の full_name を読む。欠けていれば、fork かを決められないので例外にする。 */
function repoName(
  runRecord: Record<string, unknown>,
  key: "head_repository" | "repository",
): string {
  const repo = runRecord[key];
  const name =
    typeof repo === "object" && repo !== null ? Reflect.get(repo, "full_name") : undefined;
  return text(name, `run の ${key}.full_name`);
}

/**
 * fork の PR の run かを返す。fork の PR の run は fork 側のワークフローの定義で実行されるので、
 * ワークフロー名とジョブ名を PR の作者が決められる。その名前は追跡 Issue の本文に載り、
 * self-review.yml がエージェントの入力として読むので、同じリポジトリの branch の run だけを数える。
 */
function isForkRun(runRecord: Record<string, unknown>): boolean {
  // fork が削除された PR の run は、head_repository が null になる。同じリポジトリの branch の run とは確かめられないので、fork として外す。
  // null 以外の欠け（キーが無い・full_name が空）は応答の形の誤りなので、例外にする。
  if (runRecord["head_repository"] === null) return true;
  return repoName(runRecord, "head_repository") !== repoName(runRecord, "repository");
}

/** 対象のワークフローの run とジョブを取得し、ジョブごとの統計を出す。 */
export async function jobRows(run: Runner, dur: Config["durations"], now: Date): Promise<JobRow[]> {
  const split = now.getTime() - dur.days * DAY_MS;
  const from = new Date(split - dur.days * DAY_MS);
  const perWorkflow = await Promise.all(
    dur.workflows.map((workflow) => workflowRuns(run, workflow, from)),
  );
  const runs = perWorkflow
    .flat()
    .filter((r) => time(r["created_at"], "run の created_at") >= from.getTime())
    .filter((r) => !isForkRun(r));
  const samples = await mapLimit(runs, CONCURRENCY, async (r) => {
    const path = `repos/{owner}/{repo}/actions/runs/${String(r["id"])}/jobs?filter=latest&per_page=100`;
    const jobs = (await pages(run, path)).flatMap((page) => items(page, "jobs", path));
    return jobSamples(r, jobs);
  });
  return compareJobs(samples.flat(), split);
}

function seconds(value: number): string {
  return `${Math.round(value)} 秒`;
}

export function slowJobs(rows: readonly JobRow[], dur: Config["durations"]): Finding[] {
  return rows
    .filter((row) => isSlower(row, dur))
    .map((row) => ({
      kind: "slow-job",
      target: row.key,
      detail: `中央値 ${seconds(row.previous.median)} → ${seconds(row.current.median)}`,
    }));
}

// ---- 指標 4: セッションの開始時に読み込む文書のバイト数

function totalBytes(files: readonly ContextFile[]): number {
  return files.reduce((sum, f) => sum + f.bytes, 0);
}

function percent(bytes: number, limit: number): string {
  return `${Math.round((bytes / limit) * 100)}%`;
}

/** 合計が上限の報告の割合に達したら、起点のファイルを対象にして 1 件挙げる。 */
export function contextSize(
  files: readonly ContextFile[],
  ctx: Config["sessionContext"],
): Finding[] {
  const total = totalBytes(files);
  if (total < ctx.limitBytes * ctx.reportRatio) return [];
  return [
    {
      kind: "context-size",
      target: ctx.entries.join("、"),
      detail: `合計 ${total} バイト（上限 ${ctx.limitBytes} バイトの ${percent(total, ctx.limitBytes)}）`,
    },
  ];
}

/** agy が読む起点のファイルのうち、取り込みを展開した後の大きさが上限の報告の割合に達したものを 1 件ずつ挙げる。 */
export function agyContextSize(
  files: readonly AgyContextFile[],
  agy: Config["agyContext"],
): Finding[] {
  return files.flatMap(({ path, expandedBytes }) =>
    expandedBytes !== undefined && expandedBytes >= agy.fileLimitBytes * agy.reportRatio
      ? [
          {
            kind: "agy-context-size" as const,
            target: path,
            detail: `取り込みを展開した後 ${expandedBytes} バイト（1 ファイルを読む上限 ${agy.fileLimitBytes} バイトの ${percent(expandedBytes, agy.fileLimitBytes)}）`,
          },
        ]
      : [],
  );
}

// ---- 追跡 Issue の本文

const KIND_LABEL: Record<Finding["kind"], string> = {
  "empty-list": "空の免除・保留の一覧",
  "fix-heavy": "修正の PR が多いチェック",
  "slow-job": "遅くなったジョブ",
  "context-size": "セッションの開始時に読み込む文書",
  "agy-context-size": "Antigravity CLI が読む文書",
  "kaizen-pending": "pending の kaizen の学び",
  "kaizen-stale": "古い pending の kaizen の学び",
  "kaizen-recurrence": "適用した後に再発した kaizen の学び",
  "test-growth": "行数の増えすぎたテスト",
};

/** 前回との差分に使う識別子は、種別と対象だけで作る（件数や秒数は週ごとに変わる）。 */
const tracking = kindTracking("check-cost-metrics", KIND_LABEL);
export const { previousKeys, diff: diffFindings } = tracking;

/** 空の一覧の候補があるときに、候補の表の下に 1 回だけ出す注記（Issue #948）。 */
const READERS_NOTE =
  "空の一覧の行で「内容」に出すファイルは、check-cost-metrics.json の readers に書いた案内で、一覧を読む処理を示す。スクリプトは、そのファイルが今も一覧を読んでいるかを確かめていない。";

function findingTable(findings: readonly Finding[], kept: readonly string[]): string[] {
  if (findings.length === 0) return [];
  const lines = tracking.table(findings, kept, "指標");
  if (findings.some((f) => f.kind === "empty-list")) {
    lines.push("", READERS_NOTE);
  }
  return [...lines, ""];
}

function durationTable(rows: readonly JobRow[], days: number): string[] {
  const lines = [
    `<details><summary>ジョブの所要時間（直近 ${days} 日と、その前の ${days} 日）</summary>`,
    "",
    "| ジョブ | 回数 | 中央値 | 最大 | 前の回数 | 前の中央値 | 前の最大 |",
    "| --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const { key, current: c, previous: p } of rows) {
    lines.push(
      `| ${tableCell(key)} | ${c.runs} | ${seconds(c.median)} | ${seconds(c.max)} | ${p.runs} | ${seconds(p.median)} | ${seconds(p.max)} |`,
    );
  }
  return [...lines, "", "</details>", ""];
}

function filesTable(summary: string, files: readonly ContextFile[]): string[] {
  const lines = [
    `<details><summary>${summary}</summary>`,
    "",
    "| 文書 | 取り込みの段 | バイト数 |",
    "| --- | --- | --- |",
  ];
  for (const f of files) lines.push(`| ${tableCell(f.path)} | ${f.hops} | ${f.bytes} |`);
  return [...lines, "", "</details>", ""];
}

function contextTable(files: readonly ContextFile[], ctx: Config["sessionContext"]): string[] {
  const total = totalBytes(files);
  return filesTable(
    `セッションの開始時に読み込む文書（合計 ${total} バイト、上限 ${ctx.limitBytes} バイトの ${percent(total, ctx.limitBytes)}）`,
    files,
  );
}

function agyContextTable(files: readonly AgyContextFile[], agy: Config["agyContext"]): string[] {
  const lines = [
    `<details><summary>Antigravity CLI が読む文書（1 ファイルを読む上限 ${agy.fileLimitBytes} バイト）</summary>`,
    "",
    "| 文書 | 取り込みの段 | バイト数 | 取り込みを展開した後 |",
    "| --- | --- | --- | --- |",
  ];
  for (const f of files) {
    lines.push(`| ${tableCell(f.path)} | ${f.hops} | ${f.bytes} | ${f.expandedBytes ?? ""} |`);
  }
  return [...lines, "", "</details>", ""];
}

type Result = {
  findings: Finding[];
  rows: JobRow[];
  context: ContextFile[];
  agyContext: AgyContextFile[];
  kaizen: KaizenMetrics | null;
  testLines: TestLinesMetrics;
  config: Config;
  now: Date;
};

/** 追跡 Issue の本文。最後の行に、次の実行が差分に使う識別子の一覧を埋める。 */
export function formatBody(result: Result, previous: readonly string[] = []): string {
  const { findings, rows, context, agyContext, kaizen, testLines, config, now } = result;
  const { kept, resolved } = diffFindings(findings, previous);
  const lines = [
    "チェックと CI の費用の指標から挙げた、直す候補の一覧です。廃止するか直すかは人が決めます。",
    "この Issue は `Check cost metrics` ワークフローが作成・更新・クローズします。対象と閾値は `scripts/weekly/cost-metrics/check-cost-metrics.json` にあります。",
    "",
    `直す候補: ${findings.length} 件`,
    "",
    ...findingTable(findings, kept),
    ...durationTable(rows, config.durations.days),
    ...contextTable(context, config.sessionContext),
    ...agyContextTable(agyContext, config.agyContext),
    ...kaizenTable(kaizen, { now, config: config.kaizen }),
    ...testLinesTable(testLines, config.testLines),
  ];
  return tracking.finish(lines, findings, resolved);
}

export function formatComment(findings: readonly Finding[], previous: readonly string[]): string {
  return formatDiffComment("直す候補", findings.length, diffFindings(findings, previous));
}

// ---- 実行

/** 6 つの指標を集める。確かめられなければ例外を投げる。 */
export async function collect(
  run: Runner,
  input: { config: Config; root: string; now: Date },
): Promise<Result> {
  const { config, root, now } = input;
  // 手元で済む指標を先に集め、一覧を読めないときや履歴が浅いときは、時間のかかるジョブの API を呼ぶ前に止める。
  const lists = await emptyLists(config.lists, root);
  const context = sessionContextFiles(root, config.sessionContext.entries);
  const agyContext = agyContextFiles(root, config.agyContext.entries);
  const fixes = await fixHeavyChecks(run, config.fixPrs, {
    root,
    now,
    lists: config.lists.map((l) => l.file),
  });
  const kaizen = await collectKaizen(run, { root, now, config: config.kaizen });
  const testLines = await collectTestLines(run, { root, now, config: config.testLines });
  const rows = await jobRows(run, config.durations, now);
  const findings = [
    ...lists,
    ...fixes,
    ...slowJobs(rows, config.durations),
    ...contextSize(context, config.sessionContext),
    ...agyContextSize(agyContext, config.agyContext),
    ...kaizenFindings(kaizen, { now, config: config.kaizen }),
    ...testLinesFindings(testLines, config.testLines),
  ];
  return { findings, rows, context, agyContext, kaizen, testLines, config, now };
}

/** `options` はテストが一時ディレクトリと偽の時刻を渡すためにある。ワークフローはデフォルトで呼ぶ。 */
export async function main(
  args: readonly string[],
  run: Runner = defaultRunner,
  options: { config?: string; root?: string; now?: Date } = {},
): Promise<number> {
  const cli = parseTrackingCli(args);
  if (cli === null) {
    console.error(
      "使い方: node scripts/weekly/cost-metrics/check-cost-metrics.ts --out <本文のパス> --comment-out <コメントのパス> [--previous <前回の本文のパス>]",
    );
    return 2;
  }
  try {
    const previous =
      cli.previous === undefined ? [] : previousKeys(readFileSync(cli.previous, "utf8"));
    const config = parseConfig(readFileSync(options.config ?? CONFIG, "utf8"));
    const root = options.root ?? process.cwd();
    if (!existsSync(root)) throw new Error(`${root} が無い`);
    const result = await collect(run, { config, root, now: options.now ?? new Date() });
    writeFileSync(cli.out, formatBody(result, previous));
    writeFileSync(cli.commentOut, formatComment(result.findings, previous));
    console.log(`due=${result.findings.length}`);
    return 0;
  } catch (error) {
    console.error(`check-cost-metrics: 確かめられない: ${errorMessage(error)}`);
    return 1;
  }
}

if (isCliEntry(import.meta.url)) process.exit(await main(process.argv.slice(2)));
