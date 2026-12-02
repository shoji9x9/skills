// perf-records.mjs が、e2e で 1 回ずつ書いた性能の記録を perf-stats.mjs の採取にまとめることのテスト（Issue #1208）。
// 結果の JSON の形は e2e 0.24.0 の report-1 に、1 回分の記録の形は assets/perf.e2e.template.ts に合わせた。

import { describe, expect, test } from "vitest";
import { main as perfStats } from "../../../skills/spec-parity/scripts/perf-stats.mjs";
import { main } from "../../../skills/spec-parity/scripts/perf-records.mjs";
import { parseJsonAs } from "../../lib/parse-as.ts";
import { Fs } from "./verify-fixture.ts";

const BASE = ".replace/parity/orders";
const RUNS_CUR = `${BASE}/perf-runs`;
const RUNS_NEW = `${BASE}/new/stg/perf-runs`;
const TREE = "89abcdef0123456789abcdef0123456789abcdef";
const T0 = Date.parse("2026-12-02T00:00:00.000Z");
const UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/146.0.7680.4 Safari/537.36";

const metadata = () => ({
  slug: "orders",
  style_policy: "free",
  mode: "feature",
  capture_conditions: {
    pages: ["/orders", "/orders/new"],
    viewports: [{ width: 1280, height: 800 }],
  },
});

type Pair = { page: string; width: number; height: number };
const PAIRS: Pair[] = [
  { page: "/orders", width: 1280, height: 800 },
  { page: "/orders/new", width: 1280, height: 800 },
];
const titleOf = (p: Pair) => `性能の採取 ${p.page} ${p.width}x${p.height}`;

type Result = Record<string, unknown>;
type Opts = { side?: string; over?: Record<string, unknown> };
const resultOf = (p: Pair, repeat: number, { side = "current", over = {} }: Opts = {}): Result => ({
  file: "tests/orders/perf.e2e.ts",
  titlePath: [titleOf(p)],
  targetId: side,
  selected: true,
  status: "passed",
  repeat,
  attempts: [{ index: 0 }],
  ...over,
});

const reportOf = (results: Result[], side = "current", run: Result = {}) => ({
  schemaVersion: "report-1",
  run: {
    runner: { name: "e2e", version: "0.24.0" },
    startedAt: new Date(T0).toISOString(),
    finishedAt: new Date(T0 + 3_600_000).toISOString(),
    targets: [{ id: side, engine: { name: "web", version: "0.16.1" } }],
    results,
    ...run,
  },
});

/** 組ごとに repeat 0〜count-1 の結果を並べる（e2e は組ごとに repeat を続けて実行する）。 */
const allResults = (count: number, side = "current") =>
  PAIRS.flatMap((p) => Array.from({ length: count }, (_, r) => resultOf(p, r, { side })));

type Run = Record<string, unknown>;
/** 1 回分の記録。at は実行の始まりからの秒で、1 回 1 秒かかる。 */
const runOf = (p: Pair, at: number, { side = "current", over = {} }: Opts = {}): Run => ({
  version: "1",
  side,
  slug: "orders",
  target: side === "new" ? "stg" : null,
  page: p.page,
  viewport: { width: p.width, height: p.height },
  started_at_ms: T0 + at * 1000,
  finished_at_ms: T0 + at * 1000 + 900,
  settle_ms: 500,
  values: { lcp: 100 + at, cls: 0, tbt: 0, ttfb: 10 },
  context: { user_agent: UA, device_pixel_ratio: 1, language: "ja", timezone: "Asia/Tokyo" },
  target_placement: "loopback",
  runner: { platform: "linux", arch: "x64", cpu_model: "cpu", cpu_count: 8 },
  ...over,
});

/** 組ごとに count 回の記録を、組の順・時刻の順に置く。 */
function putRuns(fs: Fs, count: number, { side = "current", dir = RUNS_CUR } = {}) {
  let at = 1;
  for (const p of PAIRS) {
    for (let i = 0; i < count; i += 1) {
      fs.put(`${dir}/${p.page.replaceAll("/", "_")}-${i}.json`, runOf(p, at, { side }));
      at += 1;
    }
  }
}

function setup(count = 6) {
  const fs = new Fs();
  fs.put(`${BASE}/metadata.json`, metadata());
  fs.put(".e2e/perf/report.json", reportOf(allResults(count)));
  putRuns(fs, count);
  return fs;
}

/** Fs のファイルの一覧から、ディレクトリの直下の名前を返す。 */
const listDirOf = (fs: Fs) => (p: string) => {
  const dir = p.replace(/^\/repo\//, "");
  return [...fs.files.keys()]
    .filter((k) => k.startsWith(`${dir}/`) && !k.slice(dir.length + 1).includes("/"))
    .map((k) => k.slice(dir.length + 1));
};

function run(fs: Fs, argv: string[]) {
  const { io, out } = fs.io();
  const code = main(argv, { ...io, listDir: listDirOf(fs) });
  return { code, ...out };
}

const CUR_ARGS = ["--report", ".e2e/perf/report.json", "--side", "current", "--slug", "orders"];
const NEW_ARGS = [
  "--report",
  ".e2e/perf/report.json",
  "--side",
  "new",
  "--slug",
  "orders",
  "--target",
  "stg",
  "--tree",
  TREE,
];

type Samples = {
  tree?: string;
  settings: { runs: number; warmup: number; workers: number; settle_ms: number; cache: string };
  capture: unknown;
  environment: Record<string, unknown>;
  samples: { page: string; viewport: string; run: number; lcp: number }[];
};

describe("perf-records.mjs の採取", () => {
  test("現側: 最初の 1 回を捨てて組ごとに runs 回を並べ、perf-metadata.json に組の定義を書く", () => {
    const fs = setup(6);
    const r = run(fs, CUR_ARGS);
    expect(r.stderr).toBe("");
    expect(r.code).toBe(0);
    const doc = fs.json<Samples>(`${BASE}/perf-samples.json`);
    expect(doc.settings).toEqual({ runs: 5, warmup: 1, settle_ms: 500, cache: "cold", workers: 1 });
    expect(doc.samples.filter((s) => s.page === "/orders").map((s) => [s.run, s.lcp])).toEqual([
      [1, 102],
      [2, 103],
      [3, 104],
      [4, 105],
      [5, 106],
    ]);
    expect(doc.samples.every((s) => s.viewport === "1280x800")).toBe(true);
    expect(doc.environment).toMatchObject({
      browser_name: "chromium",
      browser_version: "146.0.7680.4",
      headless: true,
      channel: null,
      target_placement: "loopback",
      launch_options: { runner: "e2e", e2e_version: "0.24.0", engine: "web 0.16.1" },
    });
    expect(doc.tree).toBeUndefined();
    const meta = fs.json<Record<string, unknown>>(`${BASE}/perf-metadata.json`);
    expect(meta).toMatchObject({
      slug: "orders",
      mode: "feature",
      capture_conditions: {
        pages: [
          { name: "/orders", path: "/orders" },
          { name: "/orders/new", path: "/orders/new" },
        ],
        viewports: [{ label: "1280x800", width: 1280, height: 800 }],
      },
    });
  });

  test("現側: 前の perf-metadata.json の performance を残す", () => {
    const fs = setup(6);
    fs.put(`${BASE}/perf-metadata.json`, { slug: "orders", performance: { declared: true } });
    expect(run(fs, CUR_ARGS).code).toBe(0);
    expect(fs.json<Record<string, unknown>>(`${BASE}/perf-metadata.json`).performance).toEqual({
      declared: true,
    });
  });

  test("新側: --tree を採取に残し、perf-metadata.json を書かない", () => {
    const fs = new Fs();
    fs.put(`${BASE}/metadata.json`, metadata());
    fs.put(".e2e/perf/report.json", reportOf(allResults(6, "new"), "new"));
    putRuns(fs, 6, { side: "new", dir: RUNS_NEW });
    const r = run(fs, NEW_ARGS);
    expect(r.stderr).toBe("");
    expect(r.code).toBe(0);
    expect(fs.json<Samples>(`${BASE}/new/stg/perf-samples.json`).tree).toBe(TREE);
    expect(fs.files.has(`${BASE}/perf-metadata.json`)).toBe(false);
  });

  test("書いた採取を perf-stats.mjs の summarize と compare がそのまま読む", () => {
    const fs = setup(6);
    expect(run(fs, CUR_ARGS).code).toBe(0);
    const { io } = fs.io();
    const summarize = perfStats(
      [
        "summarize",
        "--metadata",
        `${BASE}/perf-metadata.json`,
        "--samples",
        `${BASE}/perf-samples.json`,
        "--write",
      ],
      { ...io, realpath: (p: string) => p },
    );
    expect(summarize).toBe(0);
    fs.put(".e2e/perf/report.json", reportOf(allResults(6, "new"), "new"));
    putRuns(fs, 6, { side: "new", dir: RUNS_NEW });
    expect(run(fs, NEW_ARGS).code).toBe(0);
    const out = fs.io();
    const compare = perfStats(
      [
        "compare",
        "--metadata",
        `${BASE}/perf-metadata.json`,
        "--samples",
        `${BASE}/new/stg/perf-samples.json`,
        "--target",
        "stg",
      ],
      { ...out.io, realpath: (p: string) => p },
    );
    expect(out.out.stderr).toBe("");
    expect(compare).toBe(0);
  });
});

describe("perf-records.mjs が採取を書かない場合", () => {
  const failsWith = (fs: Fs, pattern: RegExp, args = CUR_ARGS) => {
    const r = run(fs, args);
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(pattern);
    expect(fs.files.has(`${BASE}/perf-samples.json`)).toBe(false);
    expect(fs.files.has(`${BASE}/perf-metadata.json`)).toBe(false);
  };

  test("ウォームアップを除いた回数が 5 より少ない", () => {
    failsWith(setup(5), /--repeat-each を 6 以上にする/);
  });

  test("記録の数が通った回数と違う（1 件消えた）", () => {
    const fs = setup(6);
    fs.remove(`${RUNS_CUR}/_orders-3.json`);
    failsWith(fs, /記録の数 5 が通った回数 6 と違う: 性能の採取 \/orders 1280x800/);
  });

  test("前の実行の記録が残っている（結果の JSON の実行の外の時刻）", () => {
    const fs = setup(6);
    fs.put(`${RUNS_CUR}/old.json`, runOf(PAIRS[0], -100));
    failsWith(fs, /実行の外で書いた記録がある.*old\.json/);
  });

  test("読み込みの時刻が重なる（並列に実行した）", () => {
    const fs = setup(6);
    fs.put(
      `${RUNS_CUR}/_orders-3.json`,
      runOf(PAIRS[0], 3, { over: { started_at_ms: T0 + 2500, finished_at_ms: T0 + 2600 } }),
    );
    failsWith(fs, /読み込みの時刻が重なる/);
  });

  test("記録によって環境が違う", () => {
    const fs = setup(6);
    fs.put(`${RUNS_CUR}/_orders-3.json`, runOf(PAIRS[0], 4, { over: { settle_ms: 3000 } }));
    failsWith(fs, /環境.*が違う（2 通り）/);
  });

  test("User-Agent が Chromium 系でない", () => {
    const fs = setup(6);
    const ff = "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0";
    for (const k of [...fs.files.keys()].filter((f) => f.startsWith(RUNS_CUR))) {
      const doc = fs.json<Run & { context: Record<string, unknown> }>(k);
      fs.put(k, { ...doc, context: { ...doc.context, user_agent: ff } });
    }
    failsWith(fs, /Chromium 系でない/);
  });

  test("passed でない結果がある", () => {
    const fs = setup(6);
    const results = allResults(6);
    results[2] = resultOf(PAIRS[0], 2, { over: { status: "failed" } });
    fs.put(".e2e/perf/report.json", reportOf(results));
    failsWith(fs, /passed でない（failed）/);
  });

  test("再試行した結果がある", () => {
    const fs = setup(6);
    const results = allResults(6);
    results[2] = resultOf(PAIRS[0], 2, { over: { attempts: [{ index: 0 }, { index: 1 }] } });
    fs.put(".e2e/perf/report.json", reportOf(results));
    failsWith(fs, /試行が 1 回でない/);
  });

  test("組によって回数が違う", () => {
    const fs = setup(6);
    fs.put(".e2e/perf/report.json", reportOf([...allResults(6), resultOf(PAIRS[1], 6)]));
    failsWith(fs, /組によって回数が違う（6,7）/);
  });

  test("repeat が抜けている", () => {
    const fs = setup(6);
    fs.put(
      ".e2e/perf/report.json",
      reportOf(
        allResults(6).filter((r) => !(r.repeat === 1 && String(r.titlePath) === titleOf(PAIRS[0]))),
      ),
    );
    failsWith(fs, /repeat が 0 から 1 つずつ並ばない（0,2,3,4,5）/);
  });

  test("組のテストが結果の JSON に無い", () => {
    const fs = setup(6);
    fs.put(
      ".e2e/perf/report.json",
      reportOf(allResults(6).filter((r) => String(r.titlePath) !== titleOf(PAIRS[1]))),
    );
    failsWith(fs, /通った結果が無い: 性能の採取 \/orders\/new 1280x800/);
  });

  test("capture_conditions に無い組のテストがある", () => {
    const fs = setup(6);
    fs.put(
      ".e2e/perf/report.json",
      reportOf([...allResults(6), resultOf({ page: "/x", width: 1, height: 1 }, 0)]),
    );
    failsWith(fs, /capture_conditions に無い組のテストがある.*: 性能の採取 \/x 1x1/);
  });

  test("前の幅で採った記録が残っている（capture_conditions に無い組）", () => {
    const fs = setup(6);
    fs.put(`${RUNS_CUR}/old.json`, runOf({ page: "/orders", width: 375, height: 800 }, 50));
    failsWith(fs, /capture_conditions に無い組.*old\.json/);
  });

  test("新側の記録が現側の出力先に残っている（side が違う）", () => {
    const fs = setup(6);
    fs.put(`${RUNS_CUR}/old.json`, runOf(PAIRS[0], 50, { side: "new" }));
    failsWith(fs, /side・slug・target が違う.*old\.json/);
  });

  test("1 回分の記録が 1 件も無い", () => {
    const fs = setup(6);
    for (const k of [...fs.files.keys()].filter((f) => f.startsWith(RUNS_CUR))) fs.remove(k);
    failsWith(fs, /1 件も無い/);
  });
});

describe("perf-records.mjs の入力の誤り（exit 2）", () => {
  const usage = (fs: Fs, args: string[], pattern: RegExp) => {
    const r = run(fs, args);
    expect(r.code).toBe(2);
    expect(r.stderr).toMatch(pattern);
  };

  test("新側に --tree が無いか none", () => {
    const fs = setup(6);
    usage(fs, NEW_ARGS.slice(0, -2), /--tree/);
    usage(fs, [...NEW_ARGS.slice(0, -1), "none"], /none は受けない/);
  });

  test("現側に --target を付けた", () => {
    usage(setup(6), [...CUR_ARGS, "--target", "stg"], /--target と --tree を付けない/);
  });

  test("e2e が確かめたバージョンより古い", () => {
    const fs = setup(6);
    fs.put(
      ".e2e/perf/report.json",
      reportOf(allResults(6), "current", { runner: { version: "0.23.9" } }),
    );
    usage(fs, CUR_ARGS, /より古い/);
  });

  test("capture_conditions の path が | を含む", () => {
    const fs = setup(6);
    fs.put(`${BASE}/metadata.json`, {
      ...metadata(),
      capture_conditions: { pages: ["/a|b"], viewports: [{ width: 1280, height: 800 }] },
    });
    usage(fs, CUR_ARGS, /区切り（\|）を含む: \/a\|b/);
  });

  test("記録の値が負の数", () => {
    const fs = setup(6);
    fs.put(
      `${RUNS_CUR}/_orders-3.json`,
      runOf(PAIRS[0], 4, { over: { values: { lcp: 1, cls: -1, tbt: 0, ttfb: 0 } } }),
    );
    usage(fs, CUR_ARGS, /values\.cls/);
  });

  test("perf-metadata.json の slug が違う", () => {
    const fs = setup(6);
    fs.put(`${BASE}/perf-metadata.json`, { slug: "other" });
    usage(fs, CUR_ARGS, /perf-metadata\.json の slug/);
  });
});

test("stdout は JSON で、書いた採取のパスを持つ", () => {
  const fs = setup(6);
  const r = run(fs, CUR_ARGS);
  expect(parseJsonAs<{ written: string }>(r.stdout).written).toMatch(/perf-samples\.json$/);
});
