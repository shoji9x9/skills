import { afterAll, describe, expect, test } from "vitest";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, relative } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { spawnAsync } from "../lib/spawn-async.ts";
import { makeSharedTempDir, makeTempDirFactory } from "../lib/testing/test-tmpdir.ts";
import { CHILD_TIMEOUT_MS } from "../lib/testing/child-timeout.ts";
import { gitInit } from "../lib/testing/repo-file.ts";
import { parseDrifts } from "./update-mutation-durations.ts";

// `check-mutation-proof.ts` は「変異が当たったこと」と「狙ったテストが落ちたこと」の両方で
// 判定する。**当たらなかった変異を成功として扱わない**のがこのチェックの主目的なので、
// わざと当たらない変異・生き残る変異・宣言外まで落とす変異を入れて、
// それぞれが FAIL として報告されることを実測する（Issue #420 の受け入れ条件）。
//
// **本物の vitest を通すのは end-to-end の 2 本だけにする**（Issue #442・#588）。
// このファイルは、ランナー自身のミューテーションテストで、変異 1 件ごとに丸ごと実行される。
// テストごとに runner → vitest を起動すると、1 変異に 40 秒かかった。
// ロック・復元・宣言の検証・判定の分岐は、決まった JSON レポートを返すスタブ（`STUB_COMMAND`）で足りる。
// 本物を通す 2 本は、「fixture への変異 → vitest の結果の読み取り」と「選択 → 測定」のつながりを、実行して確かめる。対象は次の 2 本である。
//   - 本物の vitest でも … PASS（子の掃引で使用中の fixture が消えない）
//   - 対象ファイルが変わった宣言だけを選ぶ
//
// **テストは `describe.concurrent` で並べて実行する**（Issue #588）。どのテストも子プロセスの終了を待つだけなので、
// 並べた分だけ 1 回の実行が縮み、変異の数だけ反映される。そのため、テストの間で状態を共有しない。
// ランナーのロックと復元情報は起動ごとに別のパスにし（`runnerEnv`）、fixture はテストごとに別のディレクトリに作る。
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const RUNNER = "scripts/mutation/check-mutation-proof.ts";

// fixture は `scripts/` 配下に置く。vitest の include（`scripts/**/*.test.ts`）に
// 入っていないと、runner が起動した vitest が「テストが 1 件も実行されなかった」になり、
// チェックの対象（変異の判定）ではなく置き場所を測ってしまう。
const FIXTURE_TARGET = `# fixture
check_prefix() {
  if [ -z "$X" ]; then
    return 1
  fi
}
limit=100
`;

const FIXTURE_TEST = `import { test, expect } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const target = () => readFileSync(join(here, "target.sh"), "utf8");

test("guard", () => {
  expect(target()).toContain('if [ -z "$X" ]; then');
});

test("limit", () => {
  expect(target()).toContain("limit=100");
});
`;

const GUARD = `  if [ -z "$X" ]; then
    return 1
  fi
`;

// スタブが読む「テストファイル」。各テストは target に `contains` が含まれていれば passed
// （`FIXTURE_TEST` の 2 本と同じ判定）。
const STUB_TESTS = [
  { name: "guard", contains: 'if [ -z "$X" ]; then' },
  { name: "limit", contains: "limit=100" },
];

// テストを並べて実行する（`describe.concurrent`）ので、fixture は各テストの終わりではなくファイルの終わりに消す。
// 共有の `afterEach` は、並んで実行中の他のテストの fixture まで消す。
// fixture は vitest が収集する `scripts/` 配下に置く（本物の vitest を通すテストが、そこにある `fixture.test.ts` を実行する）。
const makeFixtureDir = makeTempDirFactory("mutation-proof-fixture-", join(repoRoot, "scripts"));

const lockDir = makeSharedTempDir("mutation-proof-lock-");

// vitest の代わりに起動されるスタブ（`MUTATION_PROOF_TEST_COMMAND`）。
// 引数は vitest と同じ `run <testFile> --reporter=json --outputFile=<path>` を受ける。
// 結果は**実物の JSON reporter と同じ単位**で書く。
// 単位は `testResults[].assertionResults[]` の `fullName` / `status` / `title` / `ancestorTitles` / `failureMessages` である。
// 形は、fixture を本物の vitest 4 で実行した出力から作った。vitest 5.0.3 の出力でも、上の単位とフィールドは同じだった。
const STUB_COMMAND = join(lockDir, "stub-vitest.js");

// 存在しえない pid（Linux の pid_max の上限より大きい）。中断で残った一時ファイルの名前に使う。
const DEAD_PID = 2147483646;
writeFileSync(
  STUB_COMMAND,
  `#!${process.execPath}
const { readFileSync, unlinkSync, writeFileSync } = require("node:fs");
const { dirname, join, resolve } = require("node:path");
const args = process.argv.slice(2);
const testFile = resolve(args[1]);
const out = args.find((a) => a.startsWith("--outputFile=")).slice("--outputFile=".length);
const def = JSON.parse(readFileSync(testFile, "utf8"));
const content = readFileSync(join(dirname(testFile), def.target), "utf8");
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
// 所要時間の差を作る（\`sleepMs\` を持つ fixture だけ。宣言ごとの時間の並びを確かめるため）。
if (def.sleepMs) sleep(def.sleepMs);
// 本物の progress-reporter と同じ形の行を書きながら、時間をかける（\`steps\` を持つ fixture だけ）。
const progress = process.env.MUTATION_PROOF_PROGRESS_FILE;
const note = (line) => progress && require("node:fs").appendFileSync(progress, line + "\\n");
for (const step of def.steps ?? []) {
  note("ready\\t" + (step.timeout ?? 0) + "\\t" + step.id + "\\t" + step.id);
  sleep(step.ms);
  note("result\\t" + step.id + "\\t" + step.id);
}
// 終わらなくなる（\`hang\` を持つ fixture だけ）。\`always\` が無ければ、変異した run（対象が unless と違う）だけ。
const hang = def.hang && (def.hang.always || content !== def.hang.unless) ? def.hang : null;
if (hang) {
  const pids = [process.pid];
  // 親（包む側）が先に終わったら自分で終わる。包む側が止めずに終わると（後始末の SIGKILL・変異を入れた包む側）、
  // 包む側の外のグループに残り、CPU を使い続けて後のテストを遅くする（実測で 13 時間残った）。
  const parent = process.ppid;
  const exitIfOrphaned = () => {
    if (process.ppid !== parent) process.exit(1);
  };
  // forks のワーカーのように、同じプロセスグループに無限ループの子を残す。ワーカーも、親（スタブ）が替わったら終わる。
  if (hang.worker) {
    const loop = "const p = process.ppid; for (;;) { if (process.ppid !== p) process.exit(1); }";
    const worker = require("node:child_process").spawn(process.execPath, ["-e", loop], {
      stdio: "ignore",
    });
    pids.push(worker.pid);
  }
  // 改行で終えない出力の途中で止まる状態を作る（包む側の知らせが、この行の後ろに続く）。
  if (hang.partial) process.stderr.write("進み具合 50%");
  // 止められたテストが、対象の外のファイルに変異を残した状態を作る。
  if (hang.touch) writeFileSync(hang.touch.path, hang.touch.content);
  writeFileSync(hang.pidFile, pids.join("\\n"));
  if (hang.onTerm === "exit") {
    // 入れ子のランナーのように、SIGTERM を受けたら後始末をして終わる。
    process.on("SIGTERM", () => {
      writeFileSync(hang.pidFile + ".term", "SIGTERM");
      process.exit(143);
    });
    setInterval(exitIfOrphaned, 200);
  } else if (hang.onTerm === "ignore") {
    process.on("SIGTERM", () => {});
    setInterval(exitIfOrphaned, 200);
  } else {
    for (;;) exitIfOrphaned();
  }
  return;
}
// 実行中に対象を外から編集する状態を作る（\`editDuringRun\` を持つ fixture だけ）。
const editing = Boolean(def.editDuringRun && content !== def.editDuringRun.unless);
if (editing) {
  const targetPath = join(dirname(testFile), def.target);
  // restore: 元の内容（unless）に戻す / remove: 消す / それ以外: 末尾に追記する。
  if (def.editDuringRun.restore) writeFileSync(targetPath, def.editDuringRun.unless);
  else if (def.editDuringRun.remove) unlinkSync(targetPath);
  else if (def.editDuringRun.append) writeFileSync(targetPath, content + def.editDuringRun.append);
}
// 入れ子のランナーの知らせ（別の ID）を、テストの出力に出す（\`foreignMark\` を持つ fixture だけ）。
if (def.foreignMark) console.error('mutation-proof-wrapper[other-run]: {"event":"leftover","pgid":1}');
const assertionResults = def.tests.map((t) => {
  const ok = content.includes(t.contains);
  return {
    ancestorTitles: [],
    fullName: t.name,
    status: ok ? "passed" : "failed",
    title: t.name,
    failureMessages: ok ? [] : ["expected target to contain " + JSON.stringify(t.contains)],
  };
});
// 編集した run でだけテスト名を重複させ、ランナーを die（finally を通らない終わり方）させる。
if (editing && def.editDuringRun.duplicate) assertionResults.push({ ...assertionResults[0] });
const failed = assertionResults.filter((a) => a.status === "failed").length;
writeFileSync(
  out,
  JSON.stringify({
    numTotalTests: assertionResults.length,
    numFailedTests: failed,
    success: failed === 0,
    // 編集した run でだけ反復できない testResults を返し、ランナーの読み取りに例外を投げさせる。
    testResults:
      editing && def.editDuringRun.badReport
        ? 5
        : [{ name: testFile, status: failed ? "failed" : "passed", assertionResults }],
  }),
);
process.exit(failed ? 1 : 0);
`,
);
chmodSync(STUB_COMMAND, 0o755);

// 本物の vitest を通す run に渡す env（スタブの注入を外す）。
const REAL = { MUTATION_PROOF_TEST_COMMAND: undefined };

/** ランナーに渡す env。`undefined` を渡したキーは継承しない（`runnerEnv`）。 */
type Env = Record<string, string | undefined>;

/**
 * fixture 一式を `scripts/` 配下の使い捨てディレクトリに作る。
 * デフォルトはスタブ用（`fixture.stub.json`）。`real: true` なら、本物の vitest が実行する `fixture.test.ts` を置く。
 */
function makeFixture({
  real = false,
  stubTests = STUB_TESTS,
  sleepMs,
  stub = {},
}: {
  real?: boolean;
  stubTests?: { name: string; contains: string }[];
  sleepMs?: number;
  // スタブの振る舞いを足すキー（`steps`・`hang`）。
  stub?: Record<string, unknown>;
} = {}) {
  const dir = makeFixtureDir("case-");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "target.sh"), FIXTURE_TARGET);
  const testName = real ? "fixture.test.ts" : "fixture.stub.json";
  writeFileSync(
    join(dir, testName),
    real
      ? FIXTURE_TEST
      : JSON.stringify({ target: "target.sh", tests: stubTests, sleepMs, ...stub }),
  );
  return {
    dir,
    target: join(dir, "target.sh"),
    // 形を検証するテストが不正な宣言も渡すので、mutations と overrides は形を決めずに受ける。
    spec(mutations: unknown, overrides: Record<string, unknown> = {}) {
      const path = join(dir, "case.mutations.json");
      writeFileSync(
        path,
        JSON.stringify({
          test_file: relative(repoRoot, join(dir, testName)),
          mutations,
          ...overrides,
        }),
      );
      return path;
    },
  };
}

// 起動ごとに別のロックにする番号。
let runSeq = 0;

type Fixture = ReturnType<typeof makeFixture>;

function runnerEnv(env: Env): NodeJS.ProcessEnv {
  const merged: NodeJS.ProcessEnv = {
    ...process.env,
    // ロックは使い捨てのパスにする（デフォルトのパスを使うと、手元で実行中の本番の実行と取り合う）。
    // 起動ごとに分ける。並んで実行中のテストとロックを取り合わず、復元情報（`<ロック>.recovery.json`）も共有しない。
    // 共有すると、変異させたランナーが残した復元情報を別のテストが読み、変異と関係のないテストが実行の順序しだいで落ちる。
    MUTATION_PROOF_LOCK: join(lockDir, `run-${++runSeq}.lock`),
    // デフォルトはスタブ。本物の vitest を通すテストは `REAL` で外す。
    MUTATION_PROOF_TEST_COMMAND: STUB_COMMAND,
    // 時間の上限の注入は、外側（手元の設定や、このファイルを測る外側のランナー）から引き継がない。
    // 引き継ぐと、上限を指定しないテストまで短い上限で測り、変異と関係なく落ちる。
    MUTATION_PROOF_IDLE_TIMEOUT_MS: undefined,
    MUTATION_PROOF_KILL_GRACE_MS: undefined,
    MUTATION_PROOF_OUTER_GRACE_MS: undefined,
    ...env,
  };
  // `undefined` を渡したキーは「継承しない」の意味にする（ambient な値を測定に混ぜない）。
  for (const [key, value] of Object.entries(merged)) {
    if (value === undefined) delete merged[key];
  }
  return merged;
}

/**
 * node を起動して終了を待つ。テストを並べて実行するので、`spawnSync` でイベントループを止めない。
 *
 * **テストがタイムアウトしても、子のランナーは止めない**（PR #589 のレビューで 3 回議論した）。
 * ランナーには signal handler が無く、止めると変異を当てたまま終わる。復元情報はこのファイルの使い捨ての
 * `lockDir` にあり、`afterAll` で消えるので、次回の起動でも戻せない。止めなければ最後まで実行して `finally` で戻し、
 * 親が先に終わってパイプが切れても、`exit` ハンドラが照合してから戻す。
 * 返す形は `spawnAsync` の結果（`spawnSync` と同じ形）に、出力をつないだ `out` を足したものである。
 * 起動できなかったとき（`error`）は、結果を返さずに例外にする。ランナーを起動できないのは、どのテストにとっても前提の誤りなので、
 * `status` が null の結果として assertion に渡さない。
 */
type NodeResult = {
  pid: number | undefined;
  status: number | null;
  stdout: string;
  stderr: string;
  out: string;
};
async function runNode(
  args: string[],
  // timeout は、testTimeout より長いテストから呼ぶときだけ、そのテストの timeout より短い値を渡す。
  options: { cwd: string; env: NodeJS.ProcessEnv; timeout?: number },
): Promise<NodeResult> {
  const { pid, status, stdout, stderr, error } = await spawnAsync(process.execPath, args, {
    ...options,
    timeout: options.timeout ?? CHILD_TIMEOUT_MS,
  });
  if (error) throw error;
  return { pid, status, stdout, stderr, out: `${stdout}${stderr}` };
}

function runRunner(...args: (string | Env)[]) {
  return runRunnerWithin(CHILD_TIMEOUT_MS, ...args);
}

/** 子の vitest を何度も起動する長いテストから呼ぶ。timeout はそのテストの timeout より短くする。 */
function runRunnerWithin(timeout: number, ...args: (string | Env)[]) {
  // 最後の引数が object なら env、残りはランナーへの引数の文字列。
  const last = args.at(-1);
  const env: Env = typeof last === "object" ? last : {};
  const runnerArgs = args.filter((a): a is string => typeof a === "string");
  return runNode([RUNNER, ...runnerArgs], { cwd: repoRoot, env: runnerEnv(env), timeout });
}

function mutation(over: Record<string, unknown> = {}) {
  return {
    id: "G",
    why: "ガードを外す",
    file: "<set by caller>",
    find: GUARD,
    replace: "",
    expect_failing: ["guard"],
    ...over,
  };
}

describe.concurrent("変異の判定", () => {
  test("当たって狙ったテストだけが落ちる変異は PASS（検出されることの確認）", async () => {
    const fx = makeFixture();
    const spec = fx.spec([mutation({ file: relative(repoRoot, fx.target) })]);
    const res = await runRunner(spec);
    expect(res.out).toContain("PASS G");
    expect(res.status, res.out).toBe(0);
    // スタブを使ったことを必ず出力する（注入に気づかないまま測るのを防ぐ）。
    expect(res.out).toContain("テスト用の注入");
    // 変異は必ず戻す（戻せないと以降の run が別のバージョンを測る）。
    expect(readFileSync(fx.target, "utf8")).toBe(FIXTURE_TARGET);
  });

  // **当たらない変異は「偽の生存」を作る。** 置換がスキップされたのに全テストが緑になり、
  // 「変異しても落ちなかった」ではなく「そもそも変異していない」状態を実証と読みかける。
  test("置換が 1 件も当たらない変異は FAIL（成功として扱わない）", async () => {
    const fx = makeFixture();
    const spec = fx.spec([
      mutation({ file: relative(repoRoot, fx.target), find: "この文字列はファイルに無い" }),
    ]);
    const res = await runRunner(spec);
    expect(res.status, res.out).toBe(1);
    expect(res.out).toContain("FAIL G");
    expect(res.out).toContain("置換が当たらない");
    expect(res.out).toContain("出現数が 0 件");
  });

  test("宣言した出現数と食い違う変異は FAIL", async () => {
    const fx = makeFixture();
    const spec = fx.spec([mutation({ file: relative(repoRoot, fx.target), occurrences: 2 })]);
    const res = await runRunner(spec);
    expect(res.status, res.out).toBe(1);
    expect(res.out).toContain("出現数が 1 件（宣言は 2 件）");
  });

  test("当たったのに狙ったテストが落ちない変異は FAIL（生存）", async () => {
    const fx = makeFixture();
    const spec = fx.spec([
      mutation({
        file: relative(repoRoot, fx.target),
        why: "コメントだけ変える（どのテストも見ていない）",
        find: "# fixture",
        replace: "# FIXTURE",
      }),
    ]);
    const res = await runRunner(spec);
    expect(res.status, res.out).toBe(1);
    expect(res.out).toContain("落ちなかった: guard");
    expect(readFileSync(fx.target, "utf8")).toBe(FIXTURE_TARGET);
  });

  test("宣言外のテストまで落ちる変異は FAIL（帰属のずれ）", async () => {
    const fx = makeFixture();
    const spec = fx.spec([
      mutation({ file: relative(repoRoot, fx.target), expect_failing: ["limit"] }),
    ]);
    const res = await runRunner(spec);
    expect(res.status, res.out).toBe(1);
    expect(res.out).toContain("落ちなかった: limit");
    expect(res.out).toContain("宣言外で落ちた: guard");
  });
});

// 実リポジトリを読むテスト（名前に「実リポジトリ」を含む）が検出するかは、その時点の文書の中身で決まる。
// 合成した入力のテスト（guard）と同じ変異で落ちても、通っても、判定に数えない。
// このブロックのテスト名には、その語を入れない。入れると、ランナー自身のミューテーションテストでこのテストが数えられない。
describe.concurrent("文書の中身で結果が変わるテストの扱い", () => {
  const REAL_REPO = "合成と同じ: 実リポジトリの文書にガードがある";

  test.each([
    ["落ちる", GUARD],
    ["落ちない", "limit=100"],
  ])("そのテストが変異で%s場合も、宣言外として数えず PASS", async (_label, contains) => {
    const fx = makeFixture({ stubTests: [...STUB_TESTS, { name: REAL_REPO, contains }] });
    const spec = fx.spec([mutation({ file: relative(repoRoot, fx.target) })]);
    const res = await runRunner(spec);
    expect(res.out).not.toContain("宣言外で落ちた");
    expect(res.out).toContain("PASS G");
    expect(res.status, res.out).toBe(0);
    // 数えなかった失敗は、名前を出力して見えるようにする。
    const reported = res.out.includes(`数えなかった（実リポジトリを読む）: ${REAL_REPO}`);
    expect(reported).toBe(contains === GUARD);
  });

  test("expect_failing にそのテストを書いたら exit 2", async () => {
    const fx = makeFixture({ stubTests: [...STUB_TESTS, { name: REAL_REPO, contains: GUARD }] });
    const spec = fx.spec([
      mutation({ file: relative(repoRoot, fx.target), expect_failing: ["guard", REAL_REPO] }),
    ]);
    const res = await runRunner(spec);
    expect(res.status, res.out).toBe(2);
    expect(res.out).toContain("実リポジトリを読むテストがある");
    expect(res.out).toContain(REAL_REPO);
  });
});

describe.concurrent("宣言と前提の検証（実行する前に落とす）", () => {
  // テストをリネームすると、`expect_failing` は決して失敗しない名前を指す。
  // 変異が機能しなくなったのではなく、**チェックが何も見ていない**ので、実行する前に落とす。
  test("実在しないテスト名を宣言したら exit 2", async () => {
    const fx = makeFixture();
    const spec = fx.spec([
      mutation({ file: relative(repoRoot, fx.target), expect_failing: ["存在しないテスト"] }),
    ]);
    const res = await runRunner(spec);
    expect(res.status, res.out).toBe(2);
    expect(res.out).toContain("実在しないテスト名");
  });

  // 基準が赤いまま変異を当てると、落ちた原因を変異に帰属できない。
  test("基準 run が緑でなければ exit 2", async () => {
    const fx = makeFixture({
      stubTests: [STUB_TESTS[0], { name: "limit", contains: "このファイルに無い文字列" }],
    });
    const spec = fx.spec([mutation({ file: relative(repoRoot, fx.target) })]);
    const res = await runRunner(spec);
    expect(res.status, res.out).toBe(2);
    expect(res.out).toContain("基準 run が緑でない");
  });

  test.each([
    [{ find: GUARD, replace: GUARD }, "find と replace が同じ"],
    [{ expect_failing: [] }, "expect_failing が空"],
    [{ occurrences: 0 }, "occurrences が 1 以上の整数でない"],
    [{ file: "scripts/この-ファイルは-無い.sh" }, "file が実在しない"],
  ])("形の違う宣言は実行する前に exit 2: %o", async (over, message) => {
    const fx = makeFixture();
    const spec = fx.spec([mutation({ file: relative(repoRoot, fx.target), ...over })]);
    const res = await runRunner(spec);
    expect(res.status, res.out).toBe(2);
    expect(res.out).toContain(message);
  });

  test.each(["null", "[]", '"文字列"'])(
    "宣言が %s なら exit 2（stack trace にしない）",
    async (json) => {
      const fx = makeFixture();
      const spec = join(fx.dir, "broken.mutations.json");
      writeFileSync(spec, json);
      const res = await runRunner(spec);
      expect(res.status, res.out).toBe(2);
      expect(res.out).toContain("JSON オブジェクトでない");
      expect(res.out).not.toContain("TypeError");
    },
  );

  // 名前で合否を判定する設計なので、名前の一意性が前提。重複したら前提が破れたことを出す。
  test("テスト名が重複していたら exit 2", async () => {
    const fx = makeFixture({
      stubTests: [...STUB_TESTS, { name: "guard", contains: "# fixture" }],
    });
    const spec = fx.spec([mutation({ file: relative(repoRoot, fx.target) })]);
    const res = await runRunner(spec);
    expect(res.status, res.out).toBe(2);
    expect(res.out).toContain("テスト名が重複している");
    expect(res.out).toContain("guard");
  });

  test("mutations が空なら exit 2（0 件を成功として扱わない）", async () => {
    const fx = makeFixture();
    const spec = fx.spec([]);
    const res = await runRunner(spec);
    expect(res.status, res.out).toBe(2);
    expect(res.out).toContain("mutations が空");
  });

  test.each([null, "文字列"])(
    "mutations の要素が %j なら exit 2（stack trace にしない）",
    async (entry) => {
      const fx = makeFixture();
      const spec = fx.spec([entry]);
      const res = await runRunner(spec);
      expect(res.status, res.out).toBe(2);
      expect(res.out).toContain("mutations[0].id が非空の文字列でない");
      expect(res.out).not.toContain("TypeError");
    },
  );

  // **この検査は作業ツリーを書き換えて戻す。** 並行実行は互いに変異中のファイルを読ませ、
  // 無関係なテストを赤くする（実測で踏んだ）。単一実行をロックで担保する。
  test("別の実行が変異を当てている間は落ちる", async () => {
    const fx = makeFixture();
    const spec = fx.spec([mutation({ file: relative(repoRoot, fx.target) })]);
    const lock = join(lockDir, "live.lock");
    // 生きている pid（このテストプロセス自身）を書く。
    writeFileSync(lock, `${process.pid}\n`);
    const res = await runRunner(spec, { MUTATION_PROOF_LOCK: lock });
    expect(res.status, res.out).toBe(2);
    expect(res.out).toContain("変異を当てている最中");
    // 生きているロックは奪わない。
    expect(readFileSync(lock, "utf8").trim()).toBe(String(process.pid));
  });

  test("死んだプロセスのロックは奪って続け、終了時に外す", async () => {
    const fx = makeFixture();
    const spec = fx.spec([mutation({ file: relative(repoRoot, fx.target) })]);
    const lock = join(lockDir, "stale.lock");
    // 実在しない pid（残骸）。奪えないと、以降このチェックは二度と実行されない。
    writeFileSync(lock, "2147483646\n");
    const res = await runRunner(spec, { MUTATION_PROOF_LOCK: lock });
    expect(res.status, res.out).toBe(0);
    expect(res.out).toContain("PASS G");
    expect(existsSync(lock), "終了時にロックを外していない").toBe(false);
  });

  // ロックの読み取りも失敗しうる（EEXIST を受けた直後に持ち主が unlink する窓）。
  // 読めないロックを残骸として扱わないと、一過性の競合が未処理例外で exit 1 になり、
  // 「実証できない変異がある」（この検査の exit 1 の意味）と区別できなくなる。
  test("pid を読めないロックは残骸として奪う", async () => {
    const fx = makeFixture();
    const spec = fx.spec([mutation({ file: relative(repoRoot, fx.target) })]);
    const lock = join(lockDir, "empty.lock");
    writeFileSync(lock, "");
    const res = await runRunner(spec, { MUTATION_PROOF_LOCK: lock });
    expect(res.status, res.out).toBe(0);
    expect(res.out).toContain("PASS G");
    expect(existsSync(lock), "終了時にロックを外していない").toBe(false);
  });

  test("ロックの読み取りが ENOENT 以外で失敗したら exit 2（stack trace にしない）", async () => {
    const fx = makeFixture();
    const spec = fx.spec([mutation({ file: relative(repoRoot, fx.target) })]);
    // ディレクトリをロックのパスに置くと open は EEXIST、read は EISDIR になる。
    const lock = join(lockDir, "dir.lock");
    mkdirSync(lock, { recursive: true });
    const res = await runRunner(spec, { MUTATION_PROOF_LOCK: lock });
    expect(res.status, res.out).toBe(2);
    expect(res.out).toContain("を読めない");
    expect(res.out).not.toContain("Error: EISDIR");
  });

  // 起動できなかったのは「実証できない変異がある」（exit 1）ではなく前提の誤り（exit 2）。
  test("テストを起動できなければ exit 2（理由を捨てない）", async () => {
    const fx = makeFixture();
    const spec = fx.spec([mutation({ file: relative(repoRoot, fx.target) })]);
    const res = await runRunner(spec, {
      MUTATION_PROOF_TEST_COMMAND: join(lockDir, "no-such-command"),
    });
    expect(res.status, res.out).toBe(2);
    expect(res.out).toContain("テストを起動できない");
    expect(res.out).toContain("ENOENT");
    // 変異を当てたファイルは戻っていること（起動できなくても復元する）。
    expect(readFileSync(fx.target, "utf8")).toBe(FIXTURE_TARGET);
  });

  // 空の注入を「未指定」として扱うと、スタブのつもりで本物の vitest を測る。
  test("MUTATION_PROOF_TEST_COMMAND が空なら exit 2", async () => {
    const fx = makeFixture();
    const spec = fx.spec([mutation({ file: relative(repoRoot, fx.target) })]);
    const res = await runRunner(spec, { MUTATION_PROOF_TEST_COMMAND: "" });
    expect(res.status, res.out).toBe(2);
    expect(res.out).toContain("MUTATION_PROOF_TEST_COMMAND が空");
  });

  // vitest は `node_modules` からモジュール解決で求める。解決できない（`pnpm install` 前・リポジトリ外）
  // のは前提の誤り。**ランナーを 1 ファイルだけリポジトリ外へコピーして**解決を失敗させる
  // （ランナーは自分の位置から repoRoot を決めるので、コピー先には `node_modules` が無い）。
  test("vitest を解決できなければ exit 2", async () => {
    // `makeTempDir` は後片付けを共有の `onTestFinished` に登録するが、並べて実行するテストではそれを使えない。
    // リポジトリの外にある共有の一時ディレクトリの下に作り、ファイルの終わりに消す。
    const root = mkdtempSync(join(lockDir, "noroot-")); // tmpdir-ok: lockDir（makeSharedTempDir）の下・afterAll で消す
    mkdirSync(join(root, "scripts", "mutation"), { recursive: true });
    copyFileSync(join(repoRoot, RUNNER), join(root, RUNNER));
    writeFileSync(join(root, "scripts", "target.sh"), FIXTURE_TARGET);
    writeFileSync(
      join(root, "scripts", "fixture.stub.json"),
      JSON.stringify({ target: "target.sh", tests: STUB_TESTS }),
    );
    const spec = join(root, "scripts", "case.mutations.json");
    writeFileSync(
      spec,
      JSON.stringify({
        test_file: "scripts/fixture.stub.json",
        mutations: [mutation({ file: "scripts/target.sh" })],
      }),
    );
    const { status, out } = await runNode([join(root, RUNNER), spec], {
      cwd: root,
      env: runnerEnv({ ...REAL, NODE_PATH: undefined, MUTATION_PROOF_LOCK: join(root, "lock") }),
    });
    expect(status, out).toBe(2);
    expect(out).toContain("vitest を解決できない");
  });

  // SIGKILL のように、ランナーが変異を戻せずに終わる中断もある。
  // そこで変異が残る可能性は**次回起動の復元**で受ける、という取り決めを固定する。
  test("前回の中断で残った変異を次回起動で戻す", async () => {
    const fx = makeFixture();
    const spec = fx.spec([mutation({ file: relative(repoRoot, fx.target) })]);
    const lock = join(lockDir, "recover.lock");
    // 中断された run の状態を作る: 復元情報が残っていて、対象は変異したまま。
    const mutated = FIXTURE_TARGET.replace(GUARD, "");
    writeFileSync(
      `${lock}.recovery.json`,
      JSON.stringify({ file: fx.target, before: FIXTURE_TARGET, after: mutated }),
    );
    writeFileSync(fx.target, mutated);

    const res = await runRunner(spec, { MUTATION_PROOF_LOCK: lock });
    expect(res.status, res.out).toBe(0);
    expect(res.out).toContain("前回の中断で残っていた変異を戻した");
    // 戻したうえで、その run の基準・変異の判定まで通っていること。
    expect(res.out).toContain("PASS G");
    expect(readFileSync(fx.target, "utf8")).toBe(FIXTURE_TARGET);
    expect(existsSync(`${lock}.recovery.json`), "復元情報を消していない").toBe(false);
  });

  // 変異後の内容と一致したときだけ戻す。人が直してさらに編集した状態を上書きしない。
  test("復元情報と作業ツリーが食い違えば自動で戻さず exit 2", async () => {
    const fx = makeFixture();
    const spec = fx.spec([mutation({ file: relative(repoRoot, fx.target) })]);
    const lock = join(lockDir, "conflict.lock");
    writeFileSync(
      `${lock}.recovery.json`,
      JSON.stringify({
        file: fx.target,
        before: FIXTURE_TARGET,
        after: FIXTURE_TARGET.replace(GUARD, ""),
      }),
    );
    // 中断後に人が直してさらに編集した状態（before でも after でもない）。
    const edited = `${FIXTURE_TARGET}# 人が足した行\n`;
    writeFileSync(fx.target, edited);
    const res = await runRunner(spec, { MUTATION_PROOF_LOCK: lock });
    expect(res.status, res.out).toBe(2);
    expect(res.out).toContain("復元情報と作業ツリーが食い違う");
    // **編集を消していないこと**（この検査の主目的）。
    expect(readFileSync(fx.target, "utf8")).toBe(edited);
    expect(existsSync(`${lock}.recovery.json`), "記録を消してしまった").toBe(true);
  });

  // 実行中に同じファイルを編集されたら、変異前の内容で上書きしてその編集を消さない。
  test("実行中に対象が変異の外から書き換えられたら上書きせず exit 2", async () => {
    const fx = makeFixture();
    // 基準 run（変異前の内容）では編集せず、変異を当てた run でだけ追記する。
    writeFileSync(
      join(fx.dir, "fixture.stub.json"),
      JSON.stringify({
        target: "target.sh",
        tests: STUB_TESTS,
        editDuringRun: { unless: FIXTURE_TARGET, append: "# 実行中に足した行\n" },
      }),
    );
    const spec = fx.spec([mutation({ file: relative(repoRoot, fx.target) })]);
    const lock = join(lockDir, "edited-during-run.lock");
    const res = await runRunner(spec, { MUTATION_PROOF_LOCK: lock });
    expect(res.status, res.out).toBe(2);
    expect(res.out).toContain("変異の外から書き換えられた");
    // **編集を消していないこと**（この検査の主目的）。
    expect(readFileSync(fx.target, "utf8")).toBe(
      `${FIXTURE_TARGET.replace(GUARD, "")}# 実行中に足した行\n`,
    );
    expect(existsSync(`${lock}.recovery.json`), "記録を消してしまった").toBe(true);
    rmSync(`${lock}.recovery.json`, { force: true });
  });

  // finally を通らない終わり方（die → exit ハンドラ）でも、照合せずに上書きしない。
  test("実行中の編集の後に die しても、exit ハンドラが編集を上書きしない", async () => {
    const fx = makeFixture();
    writeFileSync(
      join(fx.dir, "fixture.stub.json"),
      JSON.stringify({
        target: "target.sh",
        tests: STUB_TESTS,
        editDuringRun: { unless: FIXTURE_TARGET, append: "# 実行中に足した行\n", duplicate: true },
      }),
    );
    const spec = fx.spec([mutation({ file: relative(repoRoot, fx.target) })]);
    const lock = join(lockDir, "edited-then-die.lock");
    const res = await runRunner(spec, { MUTATION_PROOF_LOCK: lock });
    expect(res.status, res.out).toBe(2);
    expect(res.out).toContain("テスト名が重複している");
    expect(res.out).toContain("変異の外から書き換えられた");
    expect(readFileSync(fx.target, "utf8")).toBe(
      `${FIXTURE_TARGET.replace(GUARD, "")}# 実行中に足した行\n`,
    );
    expect(existsSync(`${lock}.recovery.json`), "記録を消してしまった").toBe(true);
    rmSync(`${lock}.recovery.json`, { force: true });
  });

  // 外からの編集で止めるときも、テストの実行中に投げられた元の例外を隠さない。
  test("実行中の編集の後に例外が投げられても、元の例外を出力に残す", async () => {
    const fx = makeFixture();
    writeFileSync(
      join(fx.dir, "fixture.stub.json"),
      JSON.stringify({
        target: "target.sh",
        tests: STUB_TESTS,
        editDuringRun: { unless: FIXTURE_TARGET, append: "# 実行中に足した行\n", badReport: true },
      }),
    );
    const spec = fx.spec([mutation({ file: relative(repoRoot, fx.target) })]);
    const lock = join(lockDir, "edited-then-throw.lock");
    const res = await runRunner(spec, { MUTATION_PROOF_LOCK: lock });
    expect(res.status, res.out).toBe(2);
    expect(res.out).toContain("変異の外から書き換えられた");
    expect(res.out).toContain("元の例外: TypeError");
    expect(readFileSync(fx.target, "utf8")).toBe(
      `${FIXTURE_TARGET.replace(GUARD, "")}# 実行中に足した行\n`,
    );
    rmSync(`${lock}.recovery.json`, { force: true });
  });

  /** 変異を当てた run でだけ対象を触るスタブの fixture（editDuringRun に渡す内容を追加で指定する）。 */
  function editingFixture(edit: Record<string, unknown>) {
    const fx = makeFixture();
    writeFileSync(
      join(fx.dir, "fixture.stub.json"),
      JSON.stringify({
        target: "target.sh",
        tests: STUB_TESTS,
        editDuringRun: { unless: FIXTURE_TARGET, ...edit },
      }),
    );
    return fx;
  }

  // 元の内容に戻されていても、テストは変異を最後まで測れていないので結果を出さずに止める。
  test("実行中に対象が元の内容へ戻されたら、結果を出さずに exit 2", async () => {
    const fx = editingFixture({ restore: true });
    const spec = fx.spec([mutation({ file: relative(repoRoot, fx.target) })]);
    const lock = join(lockDir, "restored-during-run.lock");
    const res = await runRunner(spec, { MUTATION_PROOF_LOCK: lock });
    expect(res.status, res.out).toBe(2);
    expect(res.out).toContain("元の内容へ戻された");
    expect(res.out).not.toContain("PASS G");
    expect(readFileSync(fx.target, "utf8")).toBe(FIXTURE_TARGET);
    rmSync(`${lock}.recovery.json`, { force: true });
  });

  // die で終わる途中では結果を出さないので、元の内容に戻っていれば exit ハンドラは何もしない（警告も出さない）。
  test("元の内容へ戻された後に die しても、exit ハンドラは警告せず内容を変えない", async () => {
    const fx = editingFixture({ restore: true, duplicate: true });
    const spec = fx.spec([mutation({ file: relative(repoRoot, fx.target) })]);
    const lock = join(lockDir, "restored-then-die.lock");
    const res = await runRunner(spec, { MUTATION_PROOF_LOCK: lock });
    expect(res.status, res.out).toBe(2);
    expect(res.out).toContain("テスト名が重複している");
    expect(res.out).not.toContain("変異の外から書き換えられた");
    expect(readFileSync(fx.target, "utf8")).toBe(FIXTURE_TARGET);
    rmSync(`${lock}.recovery.json`, { force: true });
  });

  // 消されたファイルは作り直さない（意図した削除を戻さない。作り直すとモードや親ディレクトリも戻らない）。
  test("実行中に対象が消されたら、作り直さずに exit 2 で止め、復元情報を残す", async () => {
    const fx = editingFixture({ remove: true });
    const spec = fx.spec([mutation({ file: relative(repoRoot, fx.target) })]);
    const lock = join(lockDir, "removed-during-run.lock");
    const res = await runRunner(spec, { MUTATION_PROOF_LOCK: lock });
    expect(res.status, res.out).toBe(2);
    expect(res.out).toContain("が消された。作り直さずに止める");
    expect(res.out).not.toContain("PASS G");
    expect(existsSync(fx.target), "消された対象を作り直した").toBe(false);
    expect(existsSync(`${lock}.recovery.json`), "復元情報を消してしまった").toBe(true);
    rmSync(`${lock}.recovery.json`, { force: true });
  });

  test("中断の後に対象が消えていたら、次回の起動は作り直さずに exit 2", async () => {
    const fx = makeFixture();
    const spec = fx.spec([mutation({ file: relative(repoRoot, fx.target) })]);
    const lock = join(lockDir, "removed-after-interrupt.lock");
    writeFileSync(
      `${lock}.recovery.json`,
      JSON.stringify({
        file: fx.target,
        before: FIXTURE_TARGET,
        after: FIXTURE_TARGET.replace(GUARD, ""),
      }),
    );
    rmSync(fx.target);
    const res = await runRunner(spec, { MUTATION_PROOF_LOCK: lock });
    expect(res.status, res.out).toBe(2);
    expect(res.out).toContain("が消された。作り直さずに止める");
    expect(existsSync(fx.target), "消された対象を作り直した").toBe(false);
    expect(existsSync(`${lock}.recovery.json`), "記録を消してしまった").toBe(true);
    rmSync(`${lock}.recovery.json`, { force: true });
  });

  /**
   * 対象への書き込みを途中で失敗させる preload を置き、ランナーに渡す env を返す。
   * ランナーは対象の隣の一時ファイルに書いてから rename するので、その一時ファイルへの書き込みを数える。
   * writeAt 回目（1 回目は変異、2 回目は後始末の書き戻し）の書き込みを、途中まで書いて ENOSPC で失敗させる。
   */
  function faultEnv(fx: Fixture, lock: string, { writeAt }: { writeAt: number }): Env {
    const preload = join(fx.dir, "fault.cjs");
    writeFileSync(
      preload,
      `const fs = require("node:fs");
const realWrite = fs.writeFileSync;
const prefix = process.env.FAULT_TARGET + ".mutation-proof-";
const at = Number(process.env.FAULT_WRITE_AT);
let writes = 0;
fs.writeFileSync = function (path, data, ...rest) {
  if (typeof path === "string" && path.startsWith(prefix)) {
    writes += 1;
    if (writes === at) {
      realWrite.call(fs, path, String(data).slice(0, 5));
      const err = new Error("ENOSPC: no space left on device, write");
      err.code = "ENOSPC";
      throw err;
    }
  }
  return realWrite.call(fs, path, data, ...rest);
};
require("node:module").syncBuiltinESMExports();
`,
    );
    return {
      MUTATION_PROOF_LOCK: lock,
      NODE_OPTIONS: `--require ${preload}`,
      FAULT_TARGET: fx.target,
      FAULT_WRITE_AT: String(writeAt),
    };
  }

  /** ランナーが対象の隣に残した一時ファイル。 */
  const leftovers = (fx: Fixture) =>
    readdirSync(fx.dir).filter((n) => n.includes(".mutation-proof-"));

  // 書き込みが途中で失敗しても、対象は書く前の内容のままになる（一時ファイルに書いてから rename する）。
  // 途中の内容が対象に残ると、自分の書き込みの失敗を「変異の外から書き換えられた」と案内してしまう。
  // 変異の書き込みが失敗したら後始末の書き戻しは起きない（対象は元の内容のまま）ので、書き戻しの失敗は別のテストで作る。
  test("変異の書き込みが途中で失敗しても、対象を変えずに元の例外を返し、外からの編集として案内しない", async () => {
    const fx = makeFixture();
    const spec = fx.spec([mutation({ file: relative(repoRoot, fx.target) })]);
    const lock = join(lockDir, "partial-write.lock");
    const res = await runRunner(spec, faultEnv(fx, lock, { writeAt: 1 }));
    // 環境の誤りなので exit 2（exit 1 は「実証できない変異がある」の意味）。
    expect(res.status, res.out).toBe(2);
    expect(res.out).toContain("G の変異を当てられない: ENOSPC");
    expect(res.out).not.toContain("変異の外から書き換えられた");
    expect(res.out).not.toContain("mutation-proof: 実行中に");
    expect(readFileSync(fx.target, "utf8")).toBe(FIXTURE_TARGET);
    expect(leftovers(fx), "書きかけの一時ファイルを残した").toEqual([]);
    expect(existsSync(`${lock}.recovery.json`), "元の内容のままなのに復元情報を残した").toBe(false);
  });

  // die（finally を通らない終わり方）の後の exit ハンドラで書き戻しが失敗した場合も、手で戻すようには案内しない。
  test("die の後の書き戻しが途中で失敗したら、次回の起動に任せると案内し、次回の起動が戻す", async () => {
    // 対象を編集せずに、テスト名を重複させて die させる。
    const fx = editingFixture({ duplicate: true });
    const spec = fx.spec([mutation({ file: relative(repoRoot, fx.target) })]);
    const lock = join(lockDir, "exit-restore-fails.lock");
    const res = await runRunner(spec, faultEnv(fx, lock, { writeAt: 2 }));
    expect(res.status, res.out).toBe(2);
    expect(res.out).toContain("テスト名が重複している");
    expect(res.out).toContain("を後始末できない: ENOSPC");
    expect(res.out).toContain("次回の起動が復元情報");
    expect(res.out).not.toContain("手で戻す");
    expect(readFileSync(fx.target, "utf8")).toBe(FIXTURE_TARGET.replace(GUARD, ""));
    expect(existsSync(`${lock}.recovery.json`), "復元情報を消してしまった").toBe(true);

    const next = await runRunner(spec, { MUTATION_PROOF_LOCK: lock });
    expect(next.out).toContain("前回の中断で残っていた変異を戻した");
    expect(readFileSync(fx.target, "utf8")).toBe(FIXTURE_TARGET);
  });

  // 書き戻しが失敗したら、対象は自分の書いた変異のまま残る。次回の起動は、それを自分の変異として戻す。
  // 止めるときは、exit ハンドラで同じ後始末を繰り返さない。
  test("後始末の書き戻しが途中で失敗したら、変異のまま止め、次回の起動が自分の変異として戻す", async () => {
    const fx = makeFixture();
    const spec = fx.spec([mutation({ file: relative(repoRoot, fx.target) })]);
    const lock = join(lockDir, "restore-fails.lock");
    const res = await runRunner(spec, faultEnv(fx, lock, { writeAt: 2 }));
    expect(res.status, res.out).toBe(2);
    expect(res.out.split("を後始末できない: ENOSPC").length - 1, res.out).toBe(1);
    expect(res.out).not.toContain("変異の外から書き換えられた");
    expect(readFileSync(fx.target, "utf8")).toBe(FIXTURE_TARGET.replace(GUARD, ""));
    expect(leftovers(fx), "書きかけの一時ファイルを残した").toEqual([]);
    expect(existsSync(`${lock}.recovery.json`), "復元情報を消してしまった").toBe(true);

    const next = await runRunner(spec, { MUTATION_PROOF_LOCK: lock });
    expect(next.status, next.out).toBe(0);
    expect(next.out).toContain("前回の中断で残っていた変異を戻した");
    expect(next.out).not.toContain("復元情報と作業ツリーが食い違う");
    expect(readFileSync(fx.target, "utf8")).toBe(FIXTURE_TARGET);
  });

  // 変異を書く前に失敗したら照合しない（照合すると、元の失敗を「外からの編集」として報告する）。
  // 一時ファイルを作れないように、対象のディレクトリを読み取り専用にする。
  // root は読み取り専用のディレクトリにも書けるので、書き込みの失敗を作れない。
  test.skipIf(process.getuid?.() === 0)(
    "変異を書く前に失敗したら、外からの編集として報告しない",
    async () => {
      const fx = makeFixture();
      const spec = fx.spec([mutation({ file: relative(repoRoot, fx.target) })]);
      const lock = join(lockDir, "write-fails.lock");
      let res;
      chmodSync(fx.dir, 0o555);
      try {
        res = await runRunner(spec, { MUTATION_PROOF_LOCK: lock });
      } finally {
        chmodSync(fx.dir, 0o755);
      }
      expect(res.status, res.out).toBe(2);
      expect(res.out).toContain("G の変異を当てられない: EACCES");
      expect(res.out).not.toContain("変異の外から書き換えられた");
      expect(res.out).not.toContain("mutation-proof: 実行中に");
      expect(readFileSync(fx.target, "utf8")).toBe(FIXTURE_TARGET);
      rmSync(`${lock}.recovery.json`, { force: true });
    },
  );

  // rename は対象を新しいファイルに差し替えるので、直接書いていたときに保たれていたものを確かめる。
  test("対象がハードリンクを持つなら、変異させずに exit 2 で止める", async () => {
    const fx = makeFixture();
    const other = join(fx.dir, "hard.sh");
    linkSync(fx.target, other);
    const spec = fx.spec([mutation({ file: relative(repoRoot, fx.target) })]);
    const res = await runRunner(spec, { MUTATION_PROOF_LOCK: join(lockDir, "hardlink.lock") });
    expect(res.status, res.out).toBe(2);
    expect(res.out).toContain("ハードリンクを持つ");
    expect(readFileSync(fx.target, "utf8")).toBe(FIXTURE_TARGET);
    expect(statSync(fx.target).ino, "リンクが切れた").toBe(statSync(other).ino);
  });

  // 一時ファイルへの書き込みから rename までの間に SIGKILL されると、一時ファイルが作業ツリーに残る。
  // 次回の起動の書き戻しの失敗も、環境の誤りとして exit 2 にする（捕捉しないと exit 1 になる）。
  test.skipIf(process.getuid?.() === 0)(
    "前回の中断で残った変異を戻せなければ、exit 2 で止めて復元情報を残す",
    async () => {
      const fx = makeFixture();
      const spec = fx.spec([mutation({ file: relative(repoRoot, fx.target) })]);
      const lock = join(lockDir, "recover-fails.lock");
      const mutated = FIXTURE_TARGET.replace(GUARD, "");
      writeFileSync(
        `${lock}.recovery.json`,
        JSON.stringify({ file: fx.target, before: FIXTURE_TARGET, after: mutated }),
      );
      writeFileSync(fx.target, mutated);
      // 一時ファイルを消せなくても、書き戻しへ進む（掃除の失敗で書き戻しの失敗と案内しない）。
      writeFileSync(`${fx.target}.mutation-proof-${DEAD_PID}.tmp`, "x");
      let res;
      chmodSync(fx.dir, 0o555);
      try {
        res = await runRunner(spec, { MUTATION_PROOF_LOCK: lock });
      } finally {
        chmodSync(fx.dir, 0o755);
      }
      expect(res.status, res.out).toBe(2);
      expect(res.out).toContain("一時ファイルを消せない");
      expect(res.out).toContain("前回の中断で残った変異を戻せない");
      expect(res.out).toContain("EACCES");
      expect(readFileSync(fx.target, "utf8")).toBe(mutated);
      expect(existsSync(`${lock}.recovery.json`), "復元情報を消してしまった").toBe(true);
      rmSync(`${lock}.recovery.json`, { force: true });
    },
  );

  // 変異を書けなかった失敗だけを「変異を当てられない」として exit 2 にし、他の例外はスタックごと返す。
  test("変異を書いた後の例外は、変異を当てられない失敗として報告せず、スタックを残して exit 2", async () => {
    // 対象を編集せずに、反復できない testResults を返してランナーの読み取りに例外を投げさせる。
    const fx = editingFixture({ badReport: true });
    const spec = fx.spec([mutation({ file: relative(repoRoot, fx.target) })]);
    const res = await runRunner(spec, {
      MUTATION_PROOF_LOCK: join(lockDir, "after-write-throw.lock"),
    });
    // exit 1 は「実証できない変異がある」の意味なので、判定でない例外には使わない。
    expect(res.status, res.out).toBe(2);
    expect(res.out).toContain("G の測定中に予期しない例外が起きた");
    expect(res.out).not.toContain("変異を当てられない");
    expect(res.out).toContain("TypeError");
    expect(res.out).toContain("at ");
    expect(readFileSync(fx.target, "utf8")).toBe(FIXTURE_TARGET);
  });

  // 一時ファイルを探せなくても、書き戻しへ進む。探せなかったことは出力に残す。
  test.skipIf(process.getuid?.() === 0)(
    "一時ファイルを探せなくても、前回の中断で残った変異を戻し、探せなかったことを出す",
    async () => {
      const fx = makeFixture();
      const spec = fx.spec([mutation({ file: relative(repoRoot, fx.target) })]);
      const lock = join(lockDir, "stray-unreadable.lock");
      const mutated = FIXTURE_TARGET.replace(GUARD, "");
      writeFileSync(
        `${lock}.recovery.json`,
        JSON.stringify({ file: fx.target, before: FIXTURE_TARGET, after: mutated }),
      );
      writeFileSync(fx.target, mutated);
      let res;
      // 一覧だけを読めなくする（書き込みと名前での参照はできる）。
      chmodSync(fx.dir, 0o333);
      try {
        res = await runRunner(spec, { MUTATION_PROOF_LOCK: lock });
      } finally {
        chmodSync(fx.dir, 0o755);
      }
      expect(res.out).toContain("一時ファイルを探せない");
      expect(res.out).toContain("前回の中断で残っていた変異を戻した");
      expect(readFileSync(fx.target, "utf8")).toBe(FIXTURE_TARGET);
      rmSync(`${lock}.recovery.json`, { force: true });
    },
  );

  // 植え付けた復元情報が、リポジトリ外を指すリポジトリ内のシンボリックリンクを指していても、外の実体を書き換えない。
  test("復元情報の対象がリポジトリ外を指すシンボリックリンクなら、外の実体を書き換えずに exit 2", async () => {
    const fx = makeFixture();
    const spec = fx.spec([mutation({ file: relative(repoRoot, fx.target) })]);
    const lock = join(lockDir, "symlink-outside.lock");
    const outside = join(lockDir, "outside-target.txt");
    writeFileSync(outside, "変異後\n");
    const link = join(fx.dir, "outside-link.sh");
    symlinkSync(outside, link);
    // リンク先の隣の一時ファイルの形のファイルも消さない。
    const outsideStray = `${outside}.mutation-proof-${DEAD_PID}.tmp`;
    writeFileSync(outsideStray, "x");
    writeFileSync(
      `${lock}.recovery.json`,
      JSON.stringify({ file: link, before: "植え付けた内容\n", after: "変異後\n" }),
    );
    const res = await runRunner(spec, { MUTATION_PROOF_LOCK: lock });
    expect(res.status, res.out).toBe(2);
    expect(res.out).toContain("一時ファイルを探す先がリポジトリ外なので探さない");
    expect(res.out).toContain("がリポジトリ外（シンボリックリンクの先を疑う）");
    expect(readFileSync(outside, "utf8")).toBe("変異後\n");
    expect(existsSync(outsideStray), "リポジトリ外のファイルを消した").toBe(true);
    rmSync(`${lock}.recovery.json`, { force: true });
  });

  // 対象が消されていても、親のディレクトリを解決してから境界を判定する（解決しないと、外を指すディレクトリの
  // リンクの下で、リポジトリ外のファイルを消しうる）。
  test("消された対象の親がリポジトリ外を指すリンクなら、外の一時ファイルを消さない", async () => {
    const fx = makeFixture();
    const spec = fx.spec([mutation({ file: relative(repoRoot, fx.target) })]);
    const lock = join(lockDir, "symlink-dir-outside.lock");
    const outsideDir = join(lockDir, "outside-dir");
    mkdirSync(outsideDir, { recursive: true });
    const outsideStray = join(outsideDir, `gone.sh.mutation-proof-${DEAD_PID}.tmp`);
    writeFileSync(outsideStray, "x");
    const linkDir = join(fx.dir, "outside-dir-link");
    symlinkSync(outsideDir, linkDir);
    writeFileSync(
      `${lock}.recovery.json`,
      JSON.stringify({ file: join(linkDir, "gone.sh"), before: "a\n", after: "b\n" }),
    );
    const res = await runRunner(spec, { MUTATION_PROOF_LOCK: lock });
    expect(res.status, res.out).toBe(2);
    expect(res.out).toContain("一時ファイルを探す先がリポジトリ外なので探さない");
    expect(existsSync(outsideStray), "リポジトリ外のファイルを消した").toBe(true);
    rmSync(`${lock}.recovery.json`, { force: true });
  });

  // 書きかけの一時ファイルを消せなくても、元の書き込みの失敗を報告する（後始末の例外で置き換えない）。
  test("一時ファイルへの書き込みも、その後始末も失敗したら、書き込みの失敗を報告する", async () => {
    const fx = makeFixture();
    const spec = fx.spec([mutation({ file: relative(repoRoot, fx.target) })]);
    const preload = join(fx.dir, "fault-rm.cjs");
    writeFileSync(
      preload,
      `const fs = require("node:fs");
const realWrite = fs.writeFileSync;
const realRm = fs.rmSync;
const prefix = process.env.FAULT_TARGET + ".mutation-proof-";
// 書き込みが失敗した後の後始末の rmSync だけを失敗させる（書く前の残骸の削除は通す）。
let writeFailed = false;
fs.writeFileSync = function (path, ...rest) {
  if (typeof path === "string" && path.startsWith(prefix)) {
    writeFailed = true;
    const err = new Error("ENOSPC: no space left on device, write");
    err.code = "ENOSPC";
    throw err;
  }
  return realWrite.call(fs, path, ...rest);
};
fs.rmSync = function (path, ...rest) {
  if (writeFailed && typeof path === "string" && path.startsWith(prefix)) {
    const err = new Error("EBUSY: resource busy, unlink");
    err.code = "EBUSY";
    throw err;
  }
  return realRm.call(fs, path, ...rest);
};
require("node:module").syncBuiltinESMExports();
`,
    );
    const res = await runRunner(spec, {
      MUTATION_PROOF_LOCK: join(lockDir, "tmp-rm-fails.lock"),
      NODE_OPTIONS: `--require ${preload}`,
      FAULT_TARGET: fx.target,
    });
    expect(res.status, res.out).toBe(2);
    expect(res.out).toContain("G の変異を当てられない: ENOSPC");
    // 消せなかった一時ファイルは、次回の起動も消さない（照合が復元情報を消す）ので、手で消すよう出す。
    expect(res.out).toContain("一時ファイルを消せない");
    expect(readFileSync(fx.target, "utf8")).toBe(FIXTURE_TARGET);
  });

  // 一時ファイルの名前にシンボリックリンクや前の実行の残骸があっても、リンク先（リポジトリ外を含む）へ書かずに測る。
  test("一時ファイルの名前にリポジトリ外を指すシンボリックリンクがあっても、リンク先へ書かずに測る", async () => {
    const fx = makeFixture();
    const spec = fx.spec([mutation({ file: relative(repoRoot, fx.target) })]);
    const outside = join(lockDir, "tmp-link-outside.txt");
    writeFileSync(outside, "外のファイル\n");
    // ランナーのプロセスの中で、そのランナーの pid の一時ファイルの名前にリンクを置く（pid は起動するまで分からない）。
    const preload = join(fx.dir, "plant-tmp-link.cjs");
    writeFileSync(
      preload,
      `const fs = require("node:fs");
if (process.argv[1]?.endsWith("check-mutation-proof.ts")) {
  fs.symlinkSync(process.env.PLANT_OUTSIDE, process.env.FAULT_TARGET + ".mutation-proof-" + process.pid + ".tmp");
}
`,
    );
    const res = await runRunner(spec, {
      MUTATION_PROOF_LOCK: join(lockDir, "tmp-link.lock"),
      NODE_OPTIONS: `--require ${preload}`,
      FAULT_TARGET: fx.target,
      PLANT_OUTSIDE: outside,
    });
    expect(res.status, res.out).toBe(0);
    expect(readFileSync(outside, "utf8")).toBe("外のファイル\n");
    // リンクそのものは消えている（同じ pid の残骸を残したまま EEXIST で止まらない）。
    const link = `${fx.target}.mutation-proof-${res.pid}.tmp`;
    expect(() => lstatSync(link), "一時ファイルの名前のリンクが残った").toThrow();
    expect(readFileSync(fx.target, "utf8")).toBe(FIXTURE_TARGET);
  });

  // 復元情報を書けないのも、変異を当てられない環境の誤りとして exit 2 にする（捕捉しないと exit 1）。
  test("復元情報を書けなければ、変異を当てずに exit 2", async () => {
    const fx = makeFixture();
    const spec = fx.spec([mutation({ file: relative(repoRoot, fx.target) })]);
    const lock = join(lockDir, "recovery-write-fails.lock");
    const preload = join(fx.dir, "fault-recovery.cjs");
    writeFileSync(
      preload,
      `const fs = require("node:fs");
const realWrite = fs.writeFileSync;
fs.writeFileSync = function (path, ...rest) {
  if (typeof path === "string" && path.endsWith(".recovery.json")) {
    const err = new Error("ENOSPC: no space left on device, write");
    err.code = "ENOSPC";
    throw err;
  }
  return realWrite.call(fs, path, ...rest);
};
require("node:module").syncBuiltinESMExports();
`,
    );
    const res = await runRunner(spec, {
      MUTATION_PROOF_LOCK: lock,
      NODE_OPTIONS: `--require ${preload}`,
    });
    expect(res.status, res.out).toBe(2);
    expect(res.out).toContain("G の変異を当てられない: ENOSPC");
    expect(readFileSync(fx.target, "utf8")).toBe(FIXTURE_TARGET);
  });

  test("前回の中断で残った一時ファイルを、次回の起動が消す", async () => {
    const fx = makeFixture();
    const spec = fx.spec([mutation({ file: relative(repoRoot, fx.target) })]);
    const lock = join(lockDir, "stray-tmp.lock");
    const mutated = FIXTURE_TARGET.replace(GUARD, "");
    writeFileSync(
      `${lock}.recovery.json`,
      JSON.stringify({ file: fx.target, before: FIXTURE_TARGET, after: mutated }),
    );
    // 書き戻しの途中で殺された状態: 対象は変異のまま、隣に書きかけの一時ファイルがある。
    writeFileSync(fx.target, mutated);
    const stray = `${fx.target}.mutation-proof-${DEAD_PID}.tmp`;
    writeFileSync(stray, FIXTURE_TARGET.slice(0, 5));
    // 名前が似ていても、形の違うファイルは消さない。
    const unrelated = `${fx.target}.mutation-proof-notes.tmp`;
    writeFileSync(unrelated, "x");
    // 名前の pid が生きているもの（別の実行が書き込み中）も消さない。
    const live = `${fx.target}.mutation-proof-${process.pid}.tmp`;
    writeFileSync(live, "x");
    const res = await runRunner(spec, { MUTATION_PROOF_LOCK: lock });
    expect(res.status, res.out).toBe(0);
    expect(res.out).toContain("前回の中断で残った一時ファイルを消した");
    expect(existsSync(stray), "一時ファイルを残した").toBe(false);
    expect(existsSync(unrelated), "形の違うファイルまで消した").toBe(true);
    expect(existsSync(live), "生きている実行の一時ファイルを消した").toBe(true);
    expect(readFileSync(fx.target, "utf8")).toBe(FIXTURE_TARGET);
  });

  test("実行ビットを持つ対象は、変異を戻した後もモードを保つ", async () => {
    const fx = makeFixture();
    chmodSync(fx.target, 0o755);
    const spec = fx.spec([mutation({ file: relative(repoRoot, fx.target) })]);
    const res = await runRunner(spec, { MUTATION_PROOF_LOCK: join(lockDir, "mode.lock") });
    expect(res.status, res.out).toBe(0);
    expect(res.out).toContain("PASS G");
    expect(statSync(fx.target).mode & 0o777).toBe(0o755);
  });

  test("対象がシンボリックリンクなら、リンクを差し替えずにリンク先を変異させて戻す", async () => {
    const fx = makeFixture();
    const link = join(fx.dir, "link.sh");
    symlinkSync("target.sh", link);
    const spec = fx.spec([mutation({ file: relative(repoRoot, link) })]);
    const res = await runRunner(spec, { MUTATION_PROOF_LOCK: join(lockDir, "symlink.lock") });
    expect(res.status, res.out).toBe(0);
    // スタブは target.sh を読むので、リンク先が変異していなければ PASS にならない。
    expect(res.out).toContain("PASS G");
    expect(lstatSync(link).isSymbolicLink(), "リンクを通常のファイルに差し替えた").toBe(true);
    expect(readFileSync(fx.target, "utf8")).toBe(FIXTURE_TARGET);
  });

  // 復元情報は他ユーザーが置けるパスに在りうる（`/tmp` を避けたが env で上書きもできる）。
  // 書き戻し先がリポジトリ外なら植え付けを疑って落とす。
  test("復元情報の書き戻し先がリポジトリ外なら exit 2", async () => {
    const fx = makeFixture();
    const spec = fx.spec([mutation({ file: relative(repoRoot, fx.target) })]);
    const lock = join(lockDir, "outside.lock");
    const outside = join(lockDir, "planted.txt");
    writeFileSync(outside, "元の内容\n");
    writeFileSync(
      `${lock}.recovery.json`,
      JSON.stringify({ file: outside, before: "植え付けた内容\n", after: "何か\n" }),
    );
    const res = await runRunner(spec, { MUTATION_PROOF_LOCK: lock });
    expect(res.status, res.out).toBe(2);
    expect(res.out).toContain("復元情報の書き戻し先がリポジトリ外");
    // 書き換えていないこと。
    expect(readFileSync(outside, "utf8")).toBe("元の内容\n");
  });

  test("復元情報が不正なら exit 2（警告なしに続けない）", async () => {
    const fx = makeFixture();
    const spec = fx.spec([mutation({ file: relative(repoRoot, fx.target) })]);
    const lock = join(lockDir, "broken-recovery.lock");
    writeFileSync(`${lock}.recovery.json`, JSON.stringify({ file: 42 }));
    const res = await runRunner(spec, { MUTATION_PROOF_LOCK: lock });
    expect(res.status, res.out).toBe(2);
    expect(res.out).toContain("復元情報が不正である");
  });

  // 差分に当たる宣言だけを測る選択。**0 件は「測るものが無い」**（全件は定期実行が測る）。
  // `MUTATION_PROOF_CHANGED_FILES` は差分の注入（git を使わずに選択だけを測るため）。
  //
  // **`--changed-since` を測るテストは、必ず `--only` で範囲を限る。**
  // ランナーの選択の判定を常に真にする誤り（変更や変異）が入ると、`--only` が無ければ、選ばれた全宣言を測りに行く。
  // すると入れ子の runner が指数的に増える。
  // 実測では 30 分以上・21 プロセス以上に膨らみ、止めた後の作業ツリーに変異が残った。
  test("差分に当たらない宣言は飛ばし、理由を印字する", async () => {
    // スタブで起動する。選択を常に真にする変異で D が選ばれても、スタブは本物のテストファイルを読めずに基準 run で止まり、
    // 実リポジトリのファイルに変異を当てない。
    const res = await runRunner("--changed-since", "origin/main", "--only", "D", {
      MUTATION_PROOF_CHANGED_FILES: "docs/skill-development.md",
    });
    expect(res.status, res.out).toBe(0);
    expect(res.out).toContain("この差分に当たる宣言は無い");
    // 警告なしに成功にしない。注入を使ったことと、飛ばした宣言が出ていることを確かめる。
    expect(res.out).toContain("テスト用の注入");
    expect(res.out).toContain(
      "飛ばす: scripts/skills/kaizen/schedule/tracking-issue-title.mutations.json",
    );
  });

  test("ランナーが変わったら全宣言を測る", async () => {
    // `--only D`（tracking の宣言にだけ在る id）で 1 変異に絞り、`--shard 2/2` でその 1 件をこのシャードから外す。
    // 選択の結果を見るのに、変異を測る必要はない（測定までのつながりは、end-to-end のテストが本物の vitest で確かめる）。
    // 全宣言へ広がったことは、「飛ばす:」が出ないことと、選んだ変異の件数で判定する。
    // 測らないので、実リポジトリのファイルも変異させない。
    const res = await runRunner("--changed-since", "origin/main", "--only", "D", "--shard", "2/2", {
      MUTATION_PROOF_CHANGED_FILES: "scripts/mutation/check-mutation-proof.ts",
    });
    expect(res.status, res.out).toBe(0);
    expect(res.out).toContain(
      "ランナー（scripts/mutation/check-mutation-proof.ts）が変わったので全宣言を測る",
    );
    expect(res.out).not.toContain("飛ばす:");
    expect(res.out).toContain("シャード 2/2: 選んだ変異 1 件のうち 0 件を測る");
  });

  // テストの組み立てと表明は、test_file が import するヘルパーにもある。ヘルパーだけが変わる差分でも宣言を選ぶ。
  // 測らずに選択だけを見るので `--list` で終える。
  // `--shard` でこのシャードから外す形にすると、シャードの割り当てを変える変異でもこのテストが失敗する。
  // 変異の判定は宣言したテストだけが失敗することを求めるので、その変異が FAIL になる。
  test("test_file が import するヘルパーが変わったら、その宣言を測る", async () => {
    const helper = "scripts/skills/kaizen/schedule/tracking-issue-title-helpers.ts";
    const res = await runRunner("--changed-since", "origin/main", "--only", "D", "--list", {
      MUTATION_PROOF_CHANGED_FILES: helper,
    });
    expect(res.status, res.out).toBe(0);
    expect(res.out).toContain(
      `測る: scripts/skills/kaizen/schedule/tracking-issue-title.mutations.json（当たった変更: ${helper}）`,
    );
  });

  // check-doc-refs.test.ts は doc-scan-files.ts を直接は import せず、check-doc-refs.ts を介して使う。
  // 中継の check-doc-refs.ts も doc-scan-files.ts も変異の対象ではなく、名前も -helpers.ts で終わらない。
  // そのため、ランナーが import を間接のものまでたどり、選ぶファイルを名前ではなく `scripts/` の下のパスで決めるときだけ、この宣言を選ぶ。
  test("test_file から間接に import されるファイルが変わったら、その宣言を測る", async () => {
    const support = "scripts/gates/docs/doc-scan-files.ts";
    const res = await runRunner(
      "--changed-since",
      "origin/main",
      "--only",
      "DS-ALLOWED-MATCH",
      "--list",
      { MUTATION_PROOF_CHANGED_FILES: support },
    );
    expect(res.status, res.out).toBe(0);
    expect(res.out).toContain(
      `測る: scripts/gates/docs/check-doc-refs.mutations.json（当たった変更: ${support}）`,
    );
  });

  // kaizen-schedule-report.test.ts は、親のディレクトリの kaizen-config-env.ts を `../` で import する。
  test("test_file が親のディレクトリから import するファイルが変わったら、その宣言を測る", async () => {
    const support = "scripts/skills/kaizen/kaizen-config-env.ts";
    const res = await runRunner(
      "--changed-since",
      "origin/main",
      "--only",
      "SR-DEFAULT-ON-BASH",
      "--list",
      { MUTATION_PROOF_CHANGED_FILES: support },
    );
    expect(res.status, res.out).toBe(0);
    expect(res.out).toContain(
      `測る: scripts/skills/kaizen/schedule/kaizen-schedule-report.mutations.json（当たった変更: ${support}）`,
    );
  });

  // stop-marker.ts は SM-SESSION-UNCHECKED の変異の対象で、test_file からも import される。
  test("変異の対象を test_file も import するとき、当たった変更に 1 回だけ出す", async () => {
    const target = "scripts/hooks/stop-marker.ts";
    const res = await runRunner(
      "--changed-since",
      "origin/main",
      "--only",
      "SM-SESSION-UNCHECKED",
      "--list",
      { MUTATION_PROOF_CHANGED_FILES: target },
    );
    expect(res.status, res.out).toBe(0);
    expect(res.out).toContain(
      `測る: scripts/hooks/stop-marker.mutations.json（当たった変更: ${target}）`,
    );
  });

  // 共有のライブラリの変更で影響を受ける定義は、PR では選ばず、週次の全件の実行で確かめる（Issue #747）。
  // repo-file.ts は check-doc-refs-helpers.ts が import する共有のファイルで、どの定義のヘルパーでも変異の対象でもない。
  test("ヘルパーが import する共有のライブラリだけが変わっても、宣言を選ばない", async () => {
    const res = await runRunner("--changed-since", "origin/main", "--only", "DS-UNUSED", {
      MUTATION_PROOF_CHANGED_FILES: "scripts/lib/testing/repo-file.ts",
    });
    expect(res.status, res.out).toBe(0);
    expect(res.out).toContain("この差分に当たる宣言は無い");
    expect(res.out).toContain("飛ばす: scripts/gates/docs/check-doc-refs.mutations.json");
  });

  // 差分を取れないときは「変更なし」として扱わない（0 件と失敗が同じ空配列になる）。
  test("差分を取れなければ exit 2", async () => {
    const res = await runRunner("--changed-since", "no-such-ref-for-test");
    expect(res.status, res.out).toBe(2);
    expect(res.out).toContain("からの差分を取れない");
  });

  test("--changed-since と宣言ファイルの指定は併用できない", async () => {
    const fx = makeFixture();
    const spec = fx.spec([mutation({ file: relative(repoRoot, fx.target) })]);
    const res = await runRunner(spec, "--changed-since", "origin/main");
    expect(res.status, res.out).toBe(2);
    expect(res.out).toContain("併用しない");
  });

  test("--only でどの変異も選ばれなければ exit 2", async () => {
    const fx = makeFixture();
    const spec = fx.spec([mutation({ file: relative(repoRoot, fx.target) })]);
    const res = await runRunner(spec, "--only", "存在しない id");
    expect(res.status, res.out).toBe(2);
    expect(res.out).toContain("--only で 1 件も選ばれなかった");
  });

  // **`--only` は宣言をまたいで絞る。** 宣言ごとに「1 件も選ばれなかった」で落とすと、
  // 宣言が 2 件以上ある時点で `--only <id>` が常に exit 2 になる（実測で踏んだ）。
  test("--only は選ばれなかった宣言を飛ばす（宣言が複数あっても実行する）", async () => {
    const a = makeFixture();
    const b = makeFixture();
    const specA = a.spec([mutation({ id: "A", file: relative(repoRoot, a.target) })]);
    const specB = b.spec([mutation({ id: "B", file: relative(repoRoot, b.target) })]);
    const res = await runRunner(specA, specB, "--only", "B");
    expect(res.status, res.out).toBe(0);
    expect(res.out).toContain("PASS B");
    // 選ばれなかった宣言は実行せず、件数として出す（警告なしに消さない）。
    expect(res.out, "選ばれていない宣言まで実行した").not.toContain("PASS A");
    expect(res.out).toContain("1 skipped");
  });
});

// `--shard i/N` は CI の並列実行用（Issue #507）。**N 本を合わせてちょうど全件**でなければならない。
// 取りこぼしは「どのジョブも測らない変異」になり、全ジョブが緑のまま実証が抜ける。
// 全件の実行で次に縮める宣言を選べるよう、宣言ごとの所要時間を出す（Issue #588）。
// 集計の行は最後の行に保つ（バックグラウンドで実行したときの完了は、ログの最終行で判断する。`docs/tooling.md`）。
describe.concurrent("宣言ごとの時間", () => {
  const escapeRe = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  test("宣言ごとに時間を出し、最後に長い順の一覧を出してから集計の行で終わる", async () => {
    const a = makeFixture();
    // 後に渡す B を長くする。並べ替えなければ、渡した順（A が先）のままになって区別できる。
    // B は A より起動の回数が多い（3 回と 2 回）うえに、1 回ごとに待つ。起動が混んで遅くなっても、B が A より短くならない。
    const b = makeFixture({ sleepMs: 300 });
    const specA = a.spec([mutation({ id: "A1", file: relative(repoRoot, a.target) })]);
    const specB = b.spec([
      mutation({ id: "B1", file: relative(repoRoot, b.target) }),
      mutation({
        id: "B2",
        why: "上限を変える",
        file: relative(repoRoot, b.target),
        find: "limit=100",
        replace: "limit=1",
        expect_failing: ["limit"],
      }),
    ]);
    const res = await runRunner(specA, specB);
    expect(res.status, res.out).toBe(0);
    expect(res.stdout).toMatch(/時間: \d+\.\d 秒（2 変異、基準 run を含む）/);
    expect(res.stdout).toMatch(/時間: \d+\.\d 秒（1 変異、基準 run を含む）/);
    const summary = res.stdout.split("宣言ごとの時間（長い順）:")[1] ?? "";
    const at = (spec: string) => summary.indexOf(relative(repoRoot, spec));
    expect(at(specB), res.stdout).toBeGreaterThanOrEqual(0);
    expect(at(specB), "長い順に並んでいない").toBeLessThan(at(specA));
    expect(summary, res.stdout).toMatch(
      new RegExp(`\\d+\\.\\d 秒  ${escapeRe(relative(repoRoot, specA))}（1 変異）`),
    );
    expect(summary, res.stdout).toMatch(
      new RegExp(`\\d+\\.\\d 秒  ${escapeRe(relative(repoRoot, specB))}（2 変異）`),
    );
    expect(res.stdout.trimEnd().split("\n").at(-1)).toBe("mutation-proof: 3 proven / 0 failed");
    // 見積もりは --shard の割り当てにだけ読むので、--shard の無い実行では比べない
    expect(res.stdout).not.toContain("見積もり");
  });
});

describe.concurrent("--shard", () => {
  /** 変異 G（guard を外す）と L（上限を変える）から、id を `<prefix>1`, `<prefix>2`, ... とした宣言を作る。 */
  function specOf(prefix: string, count: number) {
    const fx = makeFixture();
    const file = relative(repoRoot, fx.target);
    const kinds = [
      { find: GUARD, replace: "", expect_failing: ["guard"] },
      { find: "limit=100", replace: "limit=1", expect_failing: ["limit"] },
    ];
    return fx.spec(
      Array.from({ length: count }, (_, i) =>
        mutation({ id: `${prefix}${i + 1}`, file, ...kinds[i] }),
      ),
    );
  }

  /** 所要時間の見積もり（`MUTATION_PROOF_DURATIONS`）を書く。`seconds` のキーは宣言のパス。 */
  let durationsSeq = 0;
  function durations(seconds: Record<string, number> = {}, defaultSeconds: unknown = 1) {
    const path = join(lockDir, `durations-${++durationsSeq}.json`);
    const perRun = Object.fromEntries(
      Object.entries(seconds).map(([spec, value]) => [relative(repoRoot, spec), value]),
    );
    writeFileSync(
      path,
      JSON.stringify({ default_seconds: defaultSeconds, seconds_per_run: perRun }),
    );
    return { MUTATION_PROOF_DURATIONS: path };
  }

  /** 全シャードを実行し、シャードごとに測った宣言と PASS した変異を返す。 */
  async function runShards(specs: string[], total: number, env: Env) {
    const shards = [];
    for (let i = 1; i <= total; i++) {
      const res = await runRunner(...specs, "--shard", `${i}/${total}`, env);
      expect(res.status, res.out).toBe(0);
      shards.push({
        out: res.out,
        specs: specs.filter((spec) => res.stdout.includes(`=== ${relative(repoRoot, spec)} `)),
        passed: [...res.stdout.matchAll(/^PASS (\S+):/gm)].map((m) => m[1]),
      });
    }
    return shards;
  }

  // N 本を合わせてちょうど全件で、どの変異も 1 つのシャードでだけ測る。
  function expectPartition(shards: { passed: string[] }[], all: string[]) {
    const passed = shards.flatMap((s) => s.passed);
    expect(passed.toSorted(), "N 本を合わせて全件にならない").toEqual(all.toSorted());
  }

  test("1 回の実行の秒数が見積もりから大きくずれた宣言だけを、ずれとして出す", async () => {
    // A の見積もりは 1 回 100 秒で、実測（1 秒未満）との差が 2 回の合計で 30 秒を超える。
    // B の見積もりはデフォルトの 1 秒で、比は大きくても差の合計が 30 秒に満たないので出さない。
    const a = specOf("A", 1);
    const b = specOf("B", 1);
    const res = await runRunner(a, b, "--shard", "1/1", durations({ [a]: 100 }));
    expect(res.status, res.out).toBe(0);
    const drifts = [
      ...res.stdout.matchAll(/^見積もりとのずれ: (\S+) 1 回 \d+\.\d 秒（見積もり (\S+) 秒）/gm),
    ];
    expect(
      drifts.map((m) => [m[1], m[2]]),
      res.stdout,
    ).toEqual([[relative(repoRoot, a), "100"]]);
    // 週次の run の後に見積もりを更新するスクリプトが、この行から同じ宣言を読む（Issue #1077）
    expect(parseDrifts(res.stdout).map((d) => d.spec)).toEqual([relative(repoRoot, a)]);
    expect(res.stdout).toContain("見積もりからずれた宣言: 1 件");
    // 0 件でも出す（比べたことが出力で分かる）
    const none = await runRunner(b, "--shard", "1/1", durations());
    expect(none.status, none.out).toBe(0);
    expect(none.stdout).toContain("見積もりからずれた宣言: 0 件");
  });

  test("宣言を単位に割り当て、基準 run は宣言ごとに 1 つのシャードでだけ測る", async () => {
    const specs = [specOf("A", 2), specOf("B", 2)];
    const shards = await runShards(specs, 2, durations());
    expect(shards[0].out).toContain("テスト用の注入");
    expect(shards[0].out).toContain("シャード 1/2: 選んだ変異 4 件のうち 2 件を測る");
    expectPartition(shards, ["A1", "A2", "B1", "B2"]);
    // 変異を通し番号で配る（宣言を分ける）と、どちらのシャードも両方の宣言の基準 run を測る。
    for (const shard of shards) expect(shard.specs, shard.out).toHaveLength(1);
  });

  test("1 シャードの目安を超える宣言だけを、変異で分ける", async () => {
    // A は 1 回 10 秒で 2 変異（見積もり 30 秒）、B は 1 回 1 秒で 3 変異（4 秒）。目安は 34 ÷ 2 = 17 秒。
    // A を 2 つ（20 秒ずつ）に分け、A1 と A2 を別のシャードに、B を合計が小さい側（同じなら 1 番）に入れる。
    // 見積もりを使わず 1 回 1 秒とみなすと、A は 3 秒・B は 4 秒（目安 3.5 秒）になり、分けるのが B に変わる。
    const [a, b] = [specOf("A", 2), specOf("B", 3)];
    const shards = await runShards([a, b], 2, durations({ [a]: 10, [b]: 1 }));
    expect(shards[0].out).toContain(`分割: ${relative(repoRoot, a)}（2 変異）を 2 個に分ける`);
    expect(shards[0].out).not.toContain(`分割: ${relative(repoRoot, b)}`);
    expect(shards[0].passed).toEqual(["A1", "B1", "B2", "B3"]);
    expect(shards[1].passed).toEqual(["A2"]);
  });

  test("見積もりの大きい順に、合計が最も小さいシャードへ割り当てる", async () => {
    // A は 1 変異で 1 回 10 秒（見積もり 20 秒。1 変異なので分けない）、B と C は 2 変異で 1 回 1 秒（3 秒ずつ）。
    // 渡した順（B, C, A）のまま配ると B と A が同じシャードに入り、見積もりを使わなければ A が軽く見えて同じく並ぶ。
    const [a, b, c] = [specOf("A", 1), specOf("B", 2), specOf("C", 2)];
    const shards = await runShards([b, c, a], 2, durations({ [a]: 10, [b]: 1, [c]: 1 }));
    expectPartition(shards, ["A1", "B1", "B2", "C1", "C2"]);
    expect(shards[0].specs, shards[0].out).toEqual([a]);
    expect(shards[1].specs.toSorted(), shards[1].out).toEqual([b, c].toSorted());
  });

  test("--list は測る変異を出し、測らずに終わる", async () => {
    const [a, b] = [specOf("A", 2), specOf("B", 3)];
    const env = durations({ [a]: 10, [b]: 1 });
    const lines = async (shard: string) => {
      const res = await runRunner(a, b, "--list", "--shard", shard, env);
      expect(res.status, res.out).toBe(0);
      expect(res.out, "--list なのに測った").not.toMatch(/^(PASS|FAIL|baseline:)/m);
      expect(res.stderr, "ロックが無いのに知らせた").not.toContain(
        "割り当てを計算している可能性がある",
      );
      return [...res.stdout.matchAll(/^LIST (\S+) (\S+)$/gm)].map((m) => `${m[1]} ${m[2]}`);
    };
    const [rel, relB] = [relative(repoRoot, a), relative(repoRoot, b)];
    // 「1 シャードの目安を超える宣言だけを、変異で分ける」と同じ入力（A は 30 秒、B は 4 秒、目安 17 秒）。
    // A を 20 秒ずつに分け、1 番が A1 と B の 3 件、2 番が A2 を測る。見積もりの同じものが無いので、宣言のパスの順に依らない。
    expect(await lines("1/2")).toEqual([`${rel} A1`, `${relB} B1`, `${relB} B2`, `${relB} B3`]);
    expect(await lines("2/2")).toEqual([`${rel} A2`]);
  });

  test("分けた一部が、基準 run を含めて目安に収まる数に分ける", async () => {
    // A は 1 回 10 秒で 9 変異（100 秒）、B は 1 回 1 秒で 103 変異（104 秒）。目安は 204 ÷ 6 = 34 秒。
    // A の一部に入れられる変異は 34 ÷ 10 − 1 = 2 件なので 5 個に分ける（一部は 30 秒以下。シャードの数 6 より少ない）。
    // 基準 run を数えずに 100 ÷ 34 で 3 個に分けると、一部が 40 秒になり目安を超える。
    const [a, b] = [specOf("A", 9), specOf("B", 103)];
    const res = await runRunner(a, b, "--list", "--shard", "1/6", durations({ [a]: 10, [b]: 1 }));
    expect(res.status, res.out).toBe(0);
    expect(res.out).toContain(`分割: ${relative(repoRoot, a)}（9 変異）を 5 個に分ける`);
  });

  test("宣言が 1 件だけでも、シャードの数より多くは分けない", async () => {
    // A だけを選ぶ。1 回 10 秒で 13 変異（140 秒）、目安は 140 ÷ 4 = 35 秒で、一部に入れられる変異は 2 件。
    // 上限が無いと 7 個に分け、4 シャードのうち 3 つが一部を 2 つ持つ。基準 run は 1 回にまとまり、見積もりだけが重ねて数えて偏る。
    const a = specOf("A", 13);
    const res = await runRunner(a, "--list", "--shard", "1/4", durations({ [a]: 10 }));
    expect(res.status, res.out).toBe(0);
    expect(res.out).toContain(`分割: ${relative(repoRoot, a)}（13 変異）を 4 個に分ける`);
  });

  test.each([
    // 1 回 10 秒で 2 変異は 30 秒。1 シャードで目標（120 秒）に収まる。
    ["少数の変異は 1 シャード", { count: 2, seconds: 10 }, "[1]"],
    // 1 回 10 秒で 11 変異は 120 秒（目標ちょうど）、12 変異は 130 秒（目標を超える）。
    ["見積もりが目標ちょうどなら増やさない", { count: 11, seconds: 10 }, "[1]"],
    ["見積もりが目標を超えたら増やす", { count: 12, seconds: 10 }, "[1,2]"],
    // 1 変異は分けられない（400 秒）ので、増やしても速くならない。
    ["分けられない変異は、目標を超えても増やさない", { count: 1, seconds: 200 }, "[1]"],
    // 1 回 100 秒で 40 変異（4100 秒）は、上限まで増やしても目標に収まらない。
    ["上限を超えない", { count: 40, seconds: 100 }, "[1,2,3,4]"],
  ])("--plan-shards は %s", async (_label, { count, seconds }, expected) => {
    const a = specOf("A", count);
    const res = await runRunner(a, "--plan-shards", "4", durations({ [a]: seconds }));
    expect(res.status, res.out).toBe(0);
    expect(res.stdout.match(/^shards=.*$/gm), res.out).toEqual([`shards=${expected}`]);
    expect(res.out, "--plan-shards なのに測った").not.toMatch(/^(PASS|FAIL|baseline:)/m);
  });

  test("--plan-shards は、差分に当たる宣言が無ければ空の配列を出す", async () => {
    const res = await runRunner("--changed-since", "origin/main", "--plan-shards", "4", {
      MUTATION_PROOF_CHANGED_FILES: "docs/skill-development.md",
    });
    expect(res.status, res.out).toBe(0);
    expect(res.stdout).toMatch(/^shards=\[\]$/m);
  });

  test("--plan-shards は、差分を取れなければ shards を出さずに exit 2", async () => {
    const res = await runRunner("--changed-since", "no-such-ref-for-test", "--plan-shards", "4");
    expect(res.status, res.out).toBe(2);
    expect(res.stdout).not.toContain("shards=");
  });

  test.each([
    [["--plan-shards", "0"], "1〜256 の整数"],
    [["--plan-shards", "257"], "1〜256 の整数"],
    [["--plan-shards", "x"], "1〜256 の整数"],
    [["--plan-shards"], "1〜256 の整数"],
    [["--plan-shards", "4", "--shard", "1/2"], "併用しない"],
    [["--plan-shards", "4", "--list"], "併用しない"],
  ])("%j は exit 2", async (args, message) => {
    const res = await runRunner(...args);
    expect(res.status, res.out).toBe(2);
    expect(res.out).toContain(message);
  });

  test("--list はロックを取らない（測定の実行中でも割り当てを確かめられる）", async () => {
    // 生きているプロセス（このテストの親）が持つロックを置く。測る実行なら「別の実行」で止まる。
    const lock = join(lockDir, `held-${++durationsSeq}.lock`);
    writeFileSync(lock, `${process.pid}\n`);
    const res = await runRunner(specOf("A", 1), "--list", "--shard", "1/1", {
      ...durations(),
      MUTATION_PROOF_LOCK: lock,
    });
    expect(res.status, res.out).toBe(0);
    expect(res.stdout).toMatch(/^LIST \S+ A1$/m);
    // 変異が入ったままのファイルを読んでいる可能性を知らせる。
    expect(res.stderr).toContain("割り当てを計算している可能性がある");
    expect(readFileSync(lock, "utf8"), "--list が他の実行のロックを変えた").toBe(
      `${process.pid}\n`,
    );
  });

  test("--list は、前回の中断の復元情報が残っていれば知らせる", async () => {
    // ロックは無く、復元情報（`<ロック>.recovery.json`）だけが残った状態（SIGKILL の後など）。
    const lock = join(lockDir, `recovery-only-${++durationsSeq}.lock`);
    writeFileSync(`${lock}.recovery.json`, "{}");
    const res = await runRunner(specOf("A", 1), "--list", "--shard", "1/1", {
      ...durations(),
      MUTATION_PROOF_LOCK: lock,
    });
    expect(res.status, res.out).toBe(0);
    expect(res.stderr).toContain("割り当てを計算している可能性がある");
    // --list は復元情報に触れない（書き戻しも消去もしない）。
    expect(readFileSync(`${lock}.recovery.json`, "utf8")).toBe("{}");
  });

  test("--list は、持ち主の死んだ残骸のロックでは知らせない", async () => {
    const lock = join(lockDir, `stale-${++durationsSeq}.lock`);
    writeFileSync(lock, `${DEAD_PID}\n`);
    const res = await runRunner(specOf("A", 1), "--list", "--shard", "1/1", {
      ...durations(),
      MUTATION_PROOF_LOCK: lock,
    });
    expect(res.status, res.out).toBe(0);
    expect(res.stderr).not.toContain("割り当てを計算している可能性がある");
  });

  test("見積もりの無い宣言は default_seconds で見積もり、宣言を出力する", async () => {
    const [a, b] = [specOf("A", 1), specOf("B", 1)];
    const res = await runRunner(a, b, "--shard", "1/2", durations({ [a]: 1 }));
    expect(res.status, res.out).toBe(0);
    expect(res.out).toContain(
      `所要時間の見積もりが無い宣言 1 件は、1 回 1 秒と見積もる: ${relative(repoRoot, b)}`,
    );
  });

  test.each([
    ["JSON でない", "{"],
    ["配列", "[]"],
    ["null", "null"],
    ["default_seconds が無い", JSON.stringify({ seconds_per_run: {} })],
    ["default_seconds が 0", JSON.stringify({ default_seconds: 0, seconds_per_run: {} })],
    ["default_seconds が文字列", JSON.stringify({ default_seconds: "1", seconds_per_run: {} })],
    ["seconds_per_run が無い", JSON.stringify({ default_seconds: 1 })],
    ["seconds_per_run が配列", JSON.stringify({ default_seconds: 1, seconds_per_run: [] })],
    ["値が負", JSON.stringify({ default_seconds: 1, seconds_per_run: { x: -1 } })],
    ["値が null", JSON.stringify({ default_seconds: 1, seconds_per_run: { x: null } })],
  ])("所要時間の見積もりが不正（%s）なら exit 2", async (_label, content) => {
    const path = join(lockDir, `durations-${++durationsSeq}.json`);
    writeFileSync(path, content);
    const res = await runRunner(specOf("A", 1), "--shard", "1/2", {
      MUTATION_PROOF_DURATIONS: path,
    });
    expect(res.status, res.out).toBe(2);
    expect(res.out).toMatch(
      /所要時間の見積もり（.*）(を読めない|が JSON オブジェクトでない|の .* が)/,
    );
    expect(res.out).not.toContain("PASS A1");
  });

  test("所要時間の見積もりのファイルが無ければ exit 2", async () => {
    const res = await runRunner(specOf("A", 1), "--shard", "1/2", {
      MUTATION_PROOF_DURATIONS: join(lockDir, "no-such-durations.json"),
    });
    expect(res.status, res.out).toBe(2);
    expect(res.out).toContain("を読めない");
  });

  test("変異がシャード数より少なく割り当てが 0 件なら、理由を出して exit 0", async () => {
    const fx = makeFixture();
    const spec = fx.spec([mutation({ file: relative(repoRoot, fx.target) })]);
    const res = await runRunner(spec, "--shard", "2/2");
    expect(res.status, res.out).toBe(0);
    expect(res.out).toContain("このシャードに割り当てられた変異は無い（選んだ 1 件を 2 分割）");
    expect(res.out).not.toContain("PASS G");
  });

  test.each([
    ["0/2"],
    ["3/2"],
    ["1/0"],
    ["x"],
    ["1/2/3"],
    [""],
    ["9007199254740993/9007199254740992"],
  ])("--shard %s は exit 2（警告なしに 0 件のシャードにしない）", async (value) => {
    const fx = makeFixture();
    const spec = fx.spec([mutation({ file: relative(repoRoot, fx.target) })]);
    const res = await runRunner(spec, "--shard", value);
    expect(res.status, res.out).toBe(2);
    expect(res.out).toMatch(/--shard (は <i>\/<N>|の i が N を超えている|の値が大きすぎる)/);
    expect(res.out).not.toContain("PASS G");
  });
});

// 時間切れの上限を短くする env（`MUTATION_PROOF_IDLE_TIMEOUT_MS` などはテスト用の seam）。
// 包む側は 0.5 秒ごとに確かめるので、上限は 1.5 秒にする。
const FAST: Env = { MUTATION_PROOF_IDLE_TIMEOUT_MS: "1500", MUTATION_PROOF_KILL_GRACE_MS: "1000" };

/** pid のプロセスがいるか。EPERM は、いるが signal を送れない状態なので、いるとして扱う。 */
function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err instanceof Error && "code" in err && err.code === "EPERM";
  }
}

/** スタブが書いた pid の一覧（`hang.pidFile`）を読む。 */
function readPids(file: string): number[] {
  return readFileSync(file, "utf8").split("\n").filter(Boolean).map(Number);
}

/** `ms` の間、`check` が真になるのを待つ。真になれば true。 */
async function waitUntil(check: () => boolean, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return true;
}

/** スタブが終わらなくなったときに pid を書くファイル（テストごとに別の場所）。 */
const pidFiles = new Set<string>();
function pidFilePath(): string {
  const path = join(mkdtempSync(join(lockDir, "hang-")), "pids"); // tmpdir-ok: lockDir（makeSharedTempDir）の下・afterAll で消す
  pidFiles.add(path);
  return path;
}

// テストが途中で落ちても、スタブが書いた pid のうち生きているものを止める。
// スタブは親が替わると自分で終わるが、包む側が生きたまま止まらない誤り（変異）では残る。
afterAll(() => {
  for (const file of pidFiles) {
    if (!existsSync(file)) continue;
    for (const pid of readPids(file)) {
      if (isAlive(pid)) process.kill(pid, "SIGKILL");
    }
  }
});

/**
 * ランナーを自分のプロセスグループで起動する。端末の Ctrl-C のように、グループへ signal を送るテストで使う。
 * `stop` は、テストが途中で失敗しても、ランナーとその子が残らないようにグループごと SIGKILL する。
 */
function spawnRunnerGroup(spec: string, env: Env) {
  const child = spawn(process.execPath, [RUNNER, spec], {
    cwd: repoRoot,
    env: runnerEnv(env),
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
    timeout: CHILD_TIMEOUT_MS,
  });
  let out = "";
  child.stdout.on("data", (d: Buffer) => (out += d.toString()));
  child.stderr.on("data", (d: Buffer) => (out += d.toString()));
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) =>
    child.on("exit", (code, signal) => resolve({ code, signal })),
  );
  const pid = child.pid;
  if (pid === undefined) throw new Error("ランナーを起動できない");
  return {
    pid,
    exited,
    out: () => out,
    stop() {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        /* 終わっていれば送る相手がいない */
      }
    },
  };
}

/**
 * 変異した run で終わらなくなるスタブを、自分のグループで起動したランナーで測り始め、スタブが pid を書くまで待つ。
 * 時間切れより先に signal を送るテストで使うので、上限はデフォルトのままにする。
 */
async function startHungRunner() {
  const pidFile = pidFilePath();
  const fx = makeFixture({ stub: { hang: { unless: FIXTURE_TARGET, worker: true, pidFile } } });
  const spec = fx.spec([mutation({ file: relative(repoRoot, fx.target) })]);
  const runner = spawnRunnerGroup(spec, {});
  if (!(await waitUntil(() => existsSync(pidFile), 15_000))) {
    runner.stop();
    throw new Error(`スタブが終わらない状態にならなかった: ${runner.out()}`);
  }
  return { fx, runner, pids: readPids(pidFile) };
}

describe.concurrent("時間切れ（テストが進まない）", () => {
  test("変異でテストが終わらなくなったら、時間切れの FAIL にして、同じグループのワーカーごと止める", async () => {
    const pidFile = pidFilePath();
    const fx = makeFixture({ stub: { hang: { unless: FIXTURE_TARGET, worker: true, pidFile } } });
    const spec = fx.spec([mutation({ file: relative(repoRoot, fx.target) })]);
    const res = await runRunner(spec, FAST);
    expect(res.status, res.out).toBe(1);
    expect(res.out).toContain("FAIL G");
    expect(res.out).toContain(
      "時間切れ: テストが 2 秒進まなかった（テストの開始の知らせが 1 件も届いていない）",
    );
    expect(res.out).toContain("時間の上限: MUTATION_PROOF_IDLE_TIMEOUT_MS=1500（テスト用の注入）");
    expect(res.out, "包む側の知らせの行を理由に入れた").not.toContain("mutation-proof-wrapper[");
    expect(readFileSync(fx.target, "utf8")).toBe(FIXTURE_TARGET);
    const pids = readPids(pidFile);
    expect(pids, "ワーカーを起動していない").toHaveLength(2);
    expect(await waitUntil(() => !pids.some(isAlive), 3000), `残った: ${pids.join(", ")}`).toBe(
      true,
    );
  });

  test("テストが進んでいる間は、合計が上限を超えても止めない", async () => {
    const steps = [1, 2, 3].map((n) => ({ id: `step-${n}`, ms: 1000 }));
    const fx = makeFixture({ stub: { steps } });
    const spec = fx.spec([mutation({ file: relative(repoRoot, fx.target) })]);
    const res = await runRunner(spec, FAST);
    expect(res.status, res.out).toBe(0);
    expect(res.out).toContain("PASS G");
  });

  test("実行中のテストの上限が長ければ、上限を過ぎてもそのテストの上限まで待つ", async () => {
    const fx = makeFixture({ stub: { steps: [{ id: "slow", timeout: 1, ms: 2500 }] } });
    const spec = fx.spec([mutation({ file: relative(repoRoot, fx.target) })]);
    const res = await runRunner(spec, FAST);
    expect(res.status, res.out).toBe(0);
    expect(res.out).toContain("PASS G");
  });

  test("時間切れの理由に、最後に始まったテストの名前を出す", async () => {
    const pidFile = pidFilePath();
    const fx = makeFixture({
      stub: {
        steps: [{ id: "before-hang", ms: 0 }],
        hang: { unless: FIXTURE_TARGET, pidFile },
      },
    });
    const spec = fx.spec([mutation({ file: relative(repoRoot, fx.target) })]);
    const res = await runRunner(spec, FAST);
    expect(res.status, res.out).toBe(1);
    expect(res.out).toContain("最後に終わったテスト: before-hang");
  });

  test("テストが改行で終えていない出力の途中で止まっても、時間切れの知らせを読む", async () => {
    const pidFile = pidFilePath();
    const fx = makeFixture({ stub: { hang: { unless: FIXTURE_TARGET, partial: true, pidFile } } });
    const spec = fx.spec([mutation({ file: relative(repoRoot, fx.target) })]);
    const res = await runRunner(spec, FAST);
    expect(res.status, res.out).toBe(1);
    expect(res.out).toContain("時間切れ: テストが 2 秒進まなかった");
  });

  test("テストの出力に出た別の実行の知らせ（入れ子のランナーのもの）は、自分への知らせとして読まない", async () => {
    const fx = makeFixture({ stub: { foreignMark: true } });
    const spec = fx.spec([mutation({ file: relative(repoRoot, fx.target) })]);
    const res = await runRunner(spec, FAST);
    expect(res.status, res.out).toBe(0);
    expect(res.out).toContain("PASS G");
  });

  test("包む側の設定の誤りは、理由を知らせて exit 2 で終わる", async () => {
    const { status, out } = await runNode(["scripts/mutation/test-group-wrapper.ts", "true"], {
      cwd: repoRoot,
      env: {
        ...runnerEnv({}),
        MUTATION_PROOF_WRAPPER_RUN_ID: "probe",
        MUTATION_PROOF_PROGRESS_FILE: join(lockDir, "unused-progress"),
        MUTATION_PROOF_WRAPPER_IDLE_MS: "0",
        MUTATION_PROOF_WRAPPER_GRACE_MS: "1000",
      },
    });
    expect(status, out).toBe(2);
    expect(out).toContain(
      'mutation-proof-wrapper[probe]: {"event":"config-error","message":"MUTATION_PROOF_WRAPPER_IDLE_MS が正の整数でない: \\"0\\""}',
    );
  });

  test("基準 run が時間切れなら exit 2", async () => {
    const pidFile = pidFilePath();
    const fx = makeFixture({ stub: { hang: { always: true, pidFile } } });
    const spec = fx.spec([mutation({ file: relative(repoRoot, fx.target) })]);
    const res = await runRunner(spec, FAST);
    expect(res.status, res.out).toBe(2);
    expect(res.out).toContain("基準 run を実行できなかった: 時間切れ");
  });

  test("止めるときは SIGKILL の前に SIGTERM を送り、テストに後始末をさせる", async () => {
    const pidFile = pidFilePath();
    const fx = makeFixture({ stub: { hang: { unless: FIXTURE_TARGET, onTerm: "exit", pidFile } } });
    const spec = fx.spec([mutation({ file: relative(repoRoot, fx.target) })]);
    const res = await runRunner(spec, { ...FAST, MUTATION_PROOF_KILL_GRACE_MS: "5000" });
    expect(res.status, res.out).toBe(1);
    expect(res.out).toContain("時間切れ");
    expect(existsSync(`${pidFile}.term`), "SIGTERM を受けていない").toBe(true);
  });

  test("SIGTERM で終わらないテストは、猶予の後に SIGKILL で止める", async () => {
    const pidFile = pidFilePath();
    const fx = makeFixture({
      stub: { hang: { unless: FIXTURE_TARGET, onTerm: "ignore", pidFile } },
    });
    const spec = fx.spec([mutation({ file: relative(repoRoot, fx.target) })]);
    const res = await runRunner(spec, FAST);
    expect(res.status, res.out).toBe(1);
    expect(res.out).toContain("時間切れ");
    const pids = readPids(pidFile);
    expect(await waitUntil(() => !pids.some(isAlive), 3000), `残った: ${pids.join(", ")}`).toBe(
      true,
    );
  });

  test("端末の Ctrl-C（グループへの SIGINT）で、テストのプロセスを止め、変異を戻して 130 で終わる", async () => {
    const { fx, runner, pids } = await startHungRunner();
    try {
      process.kill(-runner.pid, "SIGINT");
      const { code } = await runner.exited;
      expect(code, runner.out()).toBe(130);
      expect(runner.out()).toContain("SIGINT を受けたので、変異を戻して終わる");
      expect(readFileSync(fx.target, "utf8")).toBe(FIXTURE_TARGET);
      expect(await waitUntil(() => !pids.some(isAlive), 3000), `残った: ${pids.join(", ")}`).toBe(
        true,
      );
    } finally {
      runner.stop();
    }
  });

  test("ランナーの PID だけに SIGTERM を送ると、実行中のテストが終わってから変異を戻して 143 で終わる", async () => {
    const fx = makeFixture({ sleepMs: 1500 });
    const spec = fx.spec([
      mutation({ file: relative(repoRoot, fx.target) }),
      mutation({ id: "G2", file: relative(repoRoot, fx.target) }),
    ]);
    const runner = spawnRunnerGroup(spec, {});
    try {
      expect(await waitUntil(() => runner.out().includes("baseline:"), 15_000), runner.out()).toBe(
        true,
      );
      process.kill(runner.pid, "SIGTERM");
      const { code } = await runner.exited;
      expect(code, runner.out()).toBe(143);
      expect(runner.out()).toContain("SIGTERM を受けたので、変異を戻して終わる");
      expect(runner.out(), "次の変異を測った").not.toContain("G2:");
      expect(readFileSync(fx.target, "utf8")).toBe(FIXTURE_TARGET);
    } finally {
      runner.stop();
    }
  });

  test("ランナーが SIGKILL で終わっても、包む側がテストのプロセスグループを止める", async () => {
    const { runner, pids } = await startHungRunner();
    try {
      process.kill(runner.pid, "SIGKILL");
      await runner.exited;
      // 包む側は 0.5 秒ごとに親を確かめ、猶予（デフォルト 10 秒）の前に SIGTERM で止める。
      expect(await waitUntil(() => !pids.some(isAlive), 5000), `残った: ${pids.join(", ")}`).toBe(
        true,
      );
    } finally {
      runner.stop();
    }
  });
});

/** 時間切れの後の作業ツリーを確かめるテスト用に、ランナー一式を git リポジトリにコピーする。 */
function makeGitCopy(hang: Record<string, unknown>) {
  const root = mkdtempSync(join(lockDir, "git-copy-")); // tmpdir-ok: lockDir（makeSharedTempDir）の下・afterAll で消す
  mkdirSync(join(root, "scripts", "mutation"), { recursive: true });
  for (const name of ["check-mutation-proof.ts", "test-group-wrapper.ts", "progress-reporter.ts"]) {
    copyFileSync(
      join(repoRoot, "scripts", "mutation", name),
      join(root, "scripts", "mutation", name),
    );
  }
  writeFileSync(join(root, "scripts", "target.sh"), FIXTURE_TARGET);
  writeFileSync(join(root, "scripts", "other.txt"), "original\n");
  writeFileSync(
    join(root, "scripts", "fixture.stub.json"),
    JSON.stringify({ target: "target.sh", tests: STUB_TESTS, hang }),
  );
  const spec = join(root, "scripts", "case.mutations.json");
  writeFileSync(
    spec,
    JSON.stringify({
      test_file: "scripts/fixture.stub.json",
      mutations: [mutation({ file: "scripts/target.sh" })],
    }),
  );
  gitInit(root);
  for (const args of [
    ["add", "-A"],
    ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "init"],
  ]) {
    const r = spawnSync("git", args, { cwd: root, encoding: "utf8", timeout: CHILD_TIMEOUT_MS });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")} に失敗した: ${r.stderr}`);
  }
  return { root, spec };
}

describe.concurrent("時間切れの後の作業ツリー", () => {
  test("時間切れの後に、追跡しているファイルが対象の外で変わっていれば exit 2", async () => {
    const pidFile = pidFilePath();
    const tmp = makeGitCopy({ unless: FIXTURE_TARGET, pidFile });
    const other = join(tmp.root, "scripts", "other.txt");
    writeFileSync(
      join(tmp.root, "scripts", "fixture.stub.json"),
      JSON.stringify({
        target: "target.sh",
        tests: STUB_TESTS,
        hang: { unless: FIXTURE_TARGET, pidFile, touch: { path: other, content: "mutated\n" } },
      }),
    );
    const { status, out } = await runNode([join(tmp.root, RUNNER), tmp.spec], {
      cwd: tmp.root,
      env: runnerEnv({ ...FAST, MUTATION_PROOF_LOCK: join(tmp.root, "lock") }),
    });
    expect(status, out).toBe(2);
    expect(out).toContain("追跡しているファイルが変わっている");
    // 自分の対象は戻してから比べるので、一覧は対象の外の 1 件だけになる。
    expect(out).toMatch(/変わっている（[^\n]*）: scripts\/other\.txt$/m);
    expect(readFileSync(join(tmp.root, "scripts", "target.sh"), "utf8")).toBe(FIXTURE_TARGET);
  });

  test("時間切れでも、対象の外が変わっていなければ FAIL（exit 1）で続ける", async () => {
    const pidFile = pidFilePath();
    const tmp = makeGitCopy({ unless: FIXTURE_TARGET, pidFile });
    const { status, out } = await runNode([join(tmp.root, RUNNER), tmp.spec], {
      cwd: tmp.root,
      env: runnerEnv({ ...FAST, MUTATION_PROOF_LOCK: join(tmp.root, "lock") }),
    });
    expect(status, out).toBe(1);
    expect(out).toContain("FAIL G");
    expect(out).toContain("時間切れ");
  });
});

// **本物の vitest を通す end-to-end は、fixture を使う他のテストが終わってから実行する。**
// 子の vitest の globalSetup は、`MUTATION_PROOF_CHILD` を受け取らないと `scripts/mutation-proof-fixture-*` を消す。
// それを止める行を外す変異で、並んで実行中の他のテストの fixture まで消え、どのテストが落ちるかが実行の順序で変わった（Issue #588）。
// `describe.concurrent` の suite は、隣の concurrent な suite とも並べて実行される（最後に置いても並んだ）。
// この suite は concurrent にせず、前の suite が終わってから始める。中の 2 本だけを `test.concurrent` で互いに並べる。
describe("本物の vitest を通す end-to-end", () => {
  // **使用中の fixture を消させない。** `scripts/lib/testing/vitest-setup/vitest-global-setup.ts` は、収集の前に
  // `scripts/mutation-proof-fixture-*` を消す。そこで runner が起動する子の vitest には
  // `MUTATION_PROOF_CHILD` を渡して、消す処理を止めている（渡さないと fixture ごと消えて、10 テストが落ちた）。
  // ここでは**ambient な marker を明示的に外して**測る（ハーネス自身が渡す値で成功しないように）。
  // 本物の vitest を通す end-to-end を兼ねる（fixture への変異 → vitest の JSON 結果 → 判定）。
  test.concurrent("本物の vitest でも PASS し、子の掃引で使用中の fixture が消えない", async () => {
    const fx = makeFixture({ real: true });
    const spec = fx.spec([mutation({ file: relative(repoRoot, fx.target) })]);
    const res = await runRunnerWithin(50_000, spec, { ...REAL, MUTATION_PROOF_CHILD: undefined });
    expect(res.status, res.out).toBe(0);
    expect(res.out).toContain("PASS G");
    expect(res.out, "スタブで測っている").not.toContain("テスト用の注入");
    // fixture が run の途中で消えていないこと（消えると上の run 自体が成立しない）。
    expect(existsSync(fx.target), "fixture が掃かれた").toBe(true);
    expect(readFileSync(fx.target, "utf8")).toBe(FIXTURE_TARGET);
  }, 60_000);

  // 選択から測定までを、本物の vitest で通す。測る変異は、対象をそのテストだけが読み、テストファイルが軽い宣言から選ぶ。
  // 集計スクリプトの宣言（STDEV）で測っていたときは、子の vitest の 2 回の実行で 5 秒かかった（Issue #588）。
  test.concurrent("対象ファイルが変わった宣言だけを選ぶ", async () => {
    const res = await runRunnerWithin(
      50_000,
      "--changed-since",
      "origin/main",
      "--only",
      "WORST-1",
      {
        ...REAL,
        MUTATION_PROOF_CHANGED_FILES: "scripts/tools/mutation-proof-shards.sh",
        // 手元のシャードの実行スクリプトの宣言だけが選ばれる差分。`--only` で 1 変異に抑える（有界化の理由は `--changed-since` のテストの前のコメント）。
        // 変異の対象（mutation-proof-shards.sh）を読むテストは、mutation-proof-shards.test.ts と、定義の形を確かめる mutations-declaration.test.ts だけである。
        // このテストファイルは vitest.config.ts の ISOLATED で単独に実行するので、変異の途中の内容をそれらに読ませない。
      },
    );
    expect(res.status, res.out).toBe(0);
    expect(res.out).toContain("測る: scripts/tools/mutation-proof-shards.mutations.json");
    expect(res.out).toContain("飛ばす: scripts/mutation/check-mutation-proof.mutations.json");
    expect(res.out).toContain("PASS WORST-1");
  }, 60_000);
});
