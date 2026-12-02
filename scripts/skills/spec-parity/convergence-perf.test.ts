// spec-parity verify の収束の判定（convergence-check.mjs）が、性能をどう扱うかの回帰テスト（Issue #1208）。
//
// 現側の基準（perf-metadata.json の performance.declared: true）があるときだけ、新側の比較が通ることを求める。
// 基準を同梱の perf-stats.mjs summarize で、新側の比較を compare --write で作り、収束する一式（verify-fixture.ts）に足す。
// そこから 1 か所だけを変えた入力を 1 件ずつ置き、理由の分類（send-back・remeasure）まで確かめる。

import { describe, expect, test } from "vitest";
import { main } from "../../../skills/spec-parity/scripts/convergence-check.mjs";
import { capturePairs } from "../../../skills/spec-parity/scripts/perf-records.mjs";
import {
  main as perfStats,
  samplesFingerprint,
} from "../../../skills/spec-parity/scripts/perf-stats.mjs";
import { parseJsonAs } from "../../lib/parse-as.ts";
import {
  Fs,
  NEW_DIR,
  SLUG_DIR,
  TREE,
  VERIFY,
  convergedFs,
  suiteMetadata,
  verifyMetadata,
} from "./verify-fixture.ts";

type Reason = { category: string; check: string; message: string };
type Out = {
  converged: boolean;
  reasons: Reason[];
  checks: Record<string, Record<string, unknown>>;
};

const PERF_META = `${SLUG_DIR}/perf-metadata.json`;
const CUR_SAMPLES = `${SLUG_DIR}/perf-samples.json`;
const NEW_SAMPLES = `${NEW_DIR}/perf-samples.json`;

// 収束する一式（verify-fixture.ts）の metadata.json の capture_conditions から、perf-records.mjs と同じ形で作る
const capture = capturePairs(suiteMetadata()).capture;

const environment = (over: Record<string, unknown> = {}) => ({
  browser_name: "chromium",
  browser_version: "146.0.7680.4",
  channel: null,
  headless: true,
  target_placement: "loopback",
  context_options: { user_agent: "HeadlessChrome/146.0.7680.4", device_pixel_ratio: 1 },
  launch_options: { runner: "e2e", e2e_version: "0.24.0", engine: "web 0.16.1" },
  runner: { platform: "linux", arch: "x64", cpu_model: "cpu", cpu_count: 8 },
  ...over,
});

/** perf-records.mjs が書く形の採取。lcp は回ごとに base + 回。 */
const samplesDoc = (
  side: "current" | "new",
  lcpBase: number,
  over: Record<string, unknown> = {},
) => ({
  version: "1",
  side,
  slug: "orders",
  target: side === "new" ? "stg" : null,
  ...(side === "new" ? { tree: TREE } : {}),
  measured_at: "2026-12-02T00:00:00.000Z",
  capture,
  environment: environment(),
  settings: { runs: 5, warmup: 1, settle_ms: 500, cache: "cold", workers: 1 },
  samples: capture.viewports.flatMap((v) =>
    [1, 2, 3, 4, 5].map((run) => ({
      page: "/orders",
      viewport: v.label,
      run,
      lcp: lcpBase + run,
      cls: 0,
      tbt: 0,
      ttfb: 10,
    })),
  ),
  ...over,
});

function perfRun(fs: Fs, argv: string[]) {
  const { io, out } = fs.io();
  const code = perfStats(argv, { ...io, realpath: (p: string) => p });
  return { code, ...out };
}

/** 基準を summarize で作り、新側の採取を compare --write で verify-metadata.json に書く。 */
function withPerf(newLcp = 100, newOver: Record<string, unknown> = {}) {
  const fs = convergedFs();
  fs.put(VERIFY, verifyMetadata({ unverified: [] }));
  fs.put(PERF_META, { slug: "orders", mode: "feature", capture_conditions: capture });
  fs.put(CUR_SAMPLES, samplesDoc("current", 100));
  const sum = perfRun(fs, [
    "summarize",
    "--metadata",
    PERF_META,
    "--samples",
    CUR_SAMPLES,
    "--write",
  ]);
  expect(sum.stderr).toBe("");
  fs.put(NEW_SAMPLES, samplesDoc("new", newLcp, newOver));
  perfRun(fs, [
    "compare",
    "--metadata",
    PERF_META,
    "--samples",
    NEW_SAMPLES,
    "--target",
    "stg",
    "--write",
    VERIFY,
  ]);
  return fs;
}

function run(fs: Fs) {
  const { io, out } = fs.io();
  const code = main(["--slug-dir", SLUG_DIR, "--target", "stg"], io);
  return { code, ...out, result: code === 2 ? null : parseJsonAs<Out>(out.stdout) };
}

const kinds = (r: ReturnType<typeof run>) =>
  (r.result?.reasons ?? []).map((x) => [x.category, x.check]);

describe("現側の性能の基準があるとき", () => {
  test("新側の比較が通れば、未検証の一覧に performance が無くても収束する", () => {
    const r = run(withPerf());
    expect(r.stderr).toBe("");
    expect(kinds(r)).toEqual([]);
    expect(r.code).toBe(0);
    expect(r.result?.checks.performance).toMatchObject({ baseline: true, judged: true, ok: true });
  });

  test("新側の比較の結果が無ければ、未検証の一覧にあっても採り直す", () => {
    const fs = withPerf();
    const v = fs.json<Record<string, unknown>>(VERIFY);
    fs.put(VERIFY, {
      ...v,
      performance: null,
      unverified: [{ item: "performance", reason: "採っていない" }],
    });
    expect(kinds(run(fs))).toEqual([["remeasure", "performance"]]);
  });

  test("許容幅を超えた悪化は差し戻す", () => {
    const r = run(withPerf(1000));
    // 2 つの幅の lcp が悪化する
    expect(kinds(r)).toEqual([
      ["send-back", "performance"],
      ["send-back", "performance"],
    ]);
    expect(r.result?.reasons[0].message).toMatch(/\/orders 375x800 lcp/);
  });

  test("保存した ok を書き換えても、比べ直して差し戻す", () => {
    const fs = withPerf(1000);
    const v = fs.json<Record<string, unknown> & { performance: Record<string, unknown> }>(VERIFY);
    fs.put(VERIFY, { ...v, performance: { ...v.performance, ok: true, regressed: [] } });
    expect(kinds(run(fs)).every(([c, check]) => c === "send-back" && check === "performance")).toBe(
      true,
    );
    expect(kinds(run(fs))).toHaveLength(2);
  });

  test("比べた後に新側の採取が変わったら採り直す", () => {
    const fs = withPerf();
    fs.put(NEW_SAMPLES, samplesDoc("new", 101));
    expect(kinds(run(fs))).toEqual([["remeasure", "performance"]]);
  });

  test("新側の採取の tree が new.tree と違えば採り直す", () => {
    const r = run(withPerf(100, { tree: "0".repeat(40) }));
    expect(kinds(r)).toEqual([["remeasure", "performance"]]);
    expect(r.result?.reasons[0].message).toMatch(/new\.tree/);
  });

  test("新側の採取が tree を持たなければ採り直す", () => {
    const r = run(withPerf(100, { tree: undefined }));
    expect(kinds(r)).toEqual([["remeasure", "performance"]]);
    expect(r.result?.reasons[0].message).toMatch(/tree）が無い/);
  });

  test("環境の指紋が違う記録は比べず、採り直す", () => {
    const r = run(withPerf(100, { environment: environment({ browser_version: "147.0.0.0" }) }));
    expect(kinds(r)).toEqual([["remeasure", "performance"]]);
    expect(r.result?.reasons[0].message).toMatch(/browser_version/);
  });

  test("metadata.json の capture_conditions が基準を採った組と違えば採り直す", () => {
    const fs = withPerf();
    fs.put(
      `${SLUG_DIR}/metadata.json`,
      suiteMetadata({
        capture_conditions: { pages: ["/orders"], viewports: [{ width: 375, height: 800 }] },
      }),
    );
    const r = run(fs);
    expect(kinds(r).filter(([, c]) => c === "performance")).toEqual([["remeasure", "performance"]]);
    expect(r.result?.reasons.map((x) => x.message).join("\n")).toMatch(/capture_conditions/);
  });

  test("新側の採取を読めなければ採り直す", () => {
    const fs = withPerf();
    fs.remove(NEW_SAMPLES);
    expect(kinds(run(fs))).toEqual([["remeasure", "performance"]]);
  });

  test("新側の採取の形が誤っていれば採り直す（exit 2 にしない）", () => {
    const fs = withPerf();
    const v = fs.json<Record<string, unknown> & { performance: Record<string, unknown> }>(VERIFY);
    const broken = { ...samplesDoc("new", 100), settings: {} };
    fs.put(NEW_SAMPLES, broken);
    fs.put(VERIFY, { ...v, performance: { ...v.performance, new_samples_sha256: sha(broken) } });
    const r = run(fs);
    expect(kinds(r)).toEqual([["remeasure", "performance"]]);
    expect(r.result?.reasons[0].message).toMatch(/比べられない/);
  });
});

describe("現側の性能の基準が無いとき", () => {
  test("perf-metadata.json が無ければ、未検証の一覧に performance を求める", () => {
    const fs = convergedFs();
    expect(run(fs).code).toBe(0);
    fs.put(VERIFY, verifyMetadata({ unverified: [] }));
    expect(kinds(run(fs))).toEqual([["remeasure", "unverified"]]);
  });

  test("performance.declared が true でなければ、基準が無いものとして扱う", () => {
    const fs = withPerf();
    const meta = fs.json<Record<string, unknown> & { performance: Record<string, unknown> }>(
      PERF_META,
    );
    fs.put(PERF_META, { ...meta, performance: { ...meta.performance, declared: false } });
    const r = run(fs);
    expect(kinds(r)).toEqual([["remeasure", "unverified"]]);
    expect(r.result?.checks.performance).toEqual({ baseline: false, judged: false });
  });
});

function sha(doc: unknown): string {
  return samplesFingerprint(JSON.stringify(doc));
}
