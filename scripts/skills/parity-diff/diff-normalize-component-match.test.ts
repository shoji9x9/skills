// parity-diff の component_diffs T が要素（component）で照合されることの回帰テスト（Issue #273）。
//
// 照合が property ＋ 値だけで行われていたため、ある要素のために宣言した T が
// 値の偶然一致する別要素の差分にも当たっていた。結果は 2 つの誤分類で、前者が重大:
//   - 偽陰性: 別要素の本物の回帰を absorbed_T として吸収し、exit 0 で収束条件を満たしてしまう
//   - 偽陽性: 別要素の差分を unexplained から deviates_T（未修正回帰）へ格上げする
//
// 照合キーの欠落は「どの要素にも合う」ではなく不一致として扱う。警告なしに無効化せず、
// stderr の警告として出すところまでを固定する（警告が無いと、吸収されたのか
// 掛からなかったのかが宣言側から見えない）。
//
// 分岐ごとの入力は、照合の純関数を同じプロセスで呼んで確かめる。戻り値は CLI の出力の一部と同じ意味を持つ。
// 対応は次のとおりである。
//   - matchComponentT の status と rule: classification と matched_rule
//   - matchException の戻り値: absorbed_exception の matched_rule
//   - matchNoise の trait_diffs: noise_candidate の matched_rule の数
//   - validateComponentDiffs・validateNoiseBaseline の各行: stderr の warning 行
//   - matchesComponentPattern: その宣言が matched_rule に入るか
// 終了コードと stderr は、CLI を子プロセスで起動して数件だけ確かめる。

import { test, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseJsonAs } from "../../lib/parse-as.ts";
import { invalidInput } from "../../lib/testing/test-input.ts";
import { makeTempDir } from "../../lib/testing/test-tmpdir.ts";
import {
  matchComponentT,
  matchException,
  matchNoise,
  matchesComponentPattern,
  validateComponentDiffs,
  validateExceptions,
  validateNoiseBaseline,
} from "../../../skills/parity-diff/scripts/diff-normalize.mjs";
import type { ComponentDiff } from "../../../skills/parity-diff/scripts/diff-normalize.mjs";
import { CHILD_TIMEOUT_MS } from "../../lib/testing/child-timeout.ts";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const script = join(repoRoot, "skills/parity-diff/scripts/diff-normalize.mjs");

/** margin-top: 0px → 2px を 1 要素（filter-popup）にだけ宣言した T。 */
const popupT = {
  component: "filter-popup",
  property: "margin-top",
  current: "0px",
  new: "2px",
  reason: "popup only",
};

const diff = (name: string, actual: string) => ({
  name,
  prop: "margin-top",
  expected: "0px",
  actual,
});

type Classified = { classification: string; matched_rule: unknown };

const CTX_ARGS = ["--page", "main", "--viewport", "1280x800"];

/**
 * registries.json と Diff の配列を書いて CLI を 1 回実行する。分類・終了コード・stderr は
 * 同じ実行の観測でしか結び付かない（関数単体では exit code も警告も出ない）。
 */
function runRaw(registries: unknown, diffs: unknown, args: string[] = CTX_ARGS) {
  const dir = makeTempDir("diff-normalize-");
  const registriesPath = join(dir, "registries.json");
  const input = join(dir, "diffs.json");
  writeFileSync(registriesPath, JSON.stringify(registries));
  writeFileSync(input, JSON.stringify(diffs));
  const r = spawnSync(
    process.execPath,
    [script, input, "--registries", registriesPath, "--slug", "demo", ...args],
    { encoding: "utf8", timeout: CHILD_TIMEOUT_MS },
  );
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

/** component_diffs だけを持つ registries.json で実行し、分類を読む。 */
function runCli(componentDiffs: unknown, diffs: unknown[]) {
  const r = runRaw(
    {
      intentional_diffs: { keep: [], may_change: [], pending: [] },
      component_diffs: componentDiffs,
      component_diff_exceptions: [],
      component_diff_exception_causes: [],
    },
    diffs,
  );
  return { status: r.status, stderr: r.stderr, classified: parseJsonAs<Classified[]>(r.stdout) };
}

const emptyRegistries = {
  intentional_diffs: { keep: [], may_change: [], pending: [] },
  component_diffs: [],
  component_diff_exceptions: [],
  component_diff_exception_causes: [],
};

test.each([
  // --slug を 2 回書くと、後の値を警告なしに採っていた（#773）。
  ["--slug の 2 回目", ["--slug", "b"], "--slug が重複している"],
  // 名前は値より先に確かめ、値は 2 回目かどうかより先に確かめる。
  ["2 回目の --slug に値が無い", ["--slug", "--page", "main"], "--slug に値が無い"],
  ["値の無い --page", ["--page"], "--page に値が無い"],
  ["次の名前を値に取る --page", ["--page", "--viewport", "1280x800"], "--page に値が無い"],
  ["知らない名前", ["--bogus", "x"], "不明な引数: --bogus"],
  ["2 つ目の位置引数", ["extra.json"], "不明な引数: extra.json"],
])("CLI: %s は使い方の誤りとして exit 2", (_name, args, reason) => {
  const r = runRaw(emptyRegistries, [], args);
  expect(r.status).toBe(2);
  expect(r.stderr).toContain(`error: ${reason}`);
  expect(r.stdout).toBe("");
});

test("CLI: 値を書き忘れた --slug が次の名前（--page）を値として取り込まない（#773）", () => {
  const dir = makeTempDir("diff-normalize-");
  const registriesPath = join(dir, "registries.json");
  const input = join(dir, "diffs.json");
  writeFileSync(registriesPath, JSON.stringify(emptyRegistries));
  writeFileSync(input, "[]");
  const r = spawnSync(
    process.execPath,
    [script, input, "--registries", registriesPath, "--slug", "--page"],
    {
      encoding: "utf8",
      timeout: CHILD_TIMEOUT_MS,
    },
  );
  expect(r.status).toBe(2);
  expect(r.stderr).toContain("error: --slug に値が無い");
});

test("宣言した要素が T から逸脱していれば deviates_T として浮かせる", () => {
  expect(matchComponentT(diff("filter-popup", "5.2969px"), [popupT])).toEqual({
    status: "deviates_T",
    rule: popupT,
  });
});

test("別要素の逸脱値を deviates_T へ格上げしない（偽陽性: 無関係な宣言で回帰扱いになる）", () => {
  expect(matchComponentT(diff("clear-button", "5.2969px"), [popupT])).toBeNull();
});

test("glob は前方一致の複数インスタンスに当たり、範囲外の要素には当たらない", () => {
  const globT = { ...popupT, component: "filter-popup-*" };
  expect(matchComponentT(diff("filter-popup-clear", "2px"), [globT])).not.toBeNull();
  expect(matchComponentT(diff("filter-popup-body", "2px"), [globT])).not.toBeNull();
  expect(matchComponentT(diff("clear-button", "2px"), [globT])).toBeNull();
  // glob 無しは完全一致。前方一致で広がらない。
  expect(matchesComponentPattern("filter-popup", "filter-popup-clear")).toBe(false);
});

test("glob 以外の正規表現メタ文字はリテラルとして扱う", () => {
  expect(matchesComponentPattern("a.b", "axb")).toBe(false);
  expect(matchesComponentPattern("a.b", "a.b")).toBe(true);
  expect(matchesComponentPattern("btn(1)", "btn(1)")).toBe(true);
  expect(matchesComponentPattern("a*c", "a.b.c")).toBe(true);
});

test('幾何差分の name（"A | B" の対）は両側を照合候補にする', () => {
  expect(matchesComponentPattern("filter-popup", "filter-popup | clear-button")).toBe(true);
  expect(matchesComponentPattern("clear-button", "filter-popup | clear-button")).toBe(true);
  expect(matchesComponentPattern("submit-button", "filter-popup | clear-button")).toBe(false);
});

test("component の欠落・空は wildcard ではなく不一致（欠けたら一致しないとして扱う）", () => {
  for (const component of [undefined, "", "   "]) {
    const t = invalidInput<ComponentDiff>({ ...popupT, component });
    expect(matchComponentT(diff("filter-popup", "2px"), [t])).toBeNull();
    expect(matchComponentT(diff("clear-button", "2px"), [t])).toBeNull();
  }
});

test("論理名を持たない Diff には掛からない", () => {
  expect(matchComponentT({ ...diff("filter-popup", "2px"), name: undefined }, [popupT])).toBeNull();
});

test("照合に使えない宣言は理由付きで列挙する（0 件・非オブジェクトも含む）", () => {
  expect(validateComponentDiffs([popupT])).toEqual([]);
  expect(validateComponentDiffs([])).toEqual([]);
  expect(validateComponentDiffs(invalidInput(undefined))).toEqual([]);
  expect(validateComponentDiffs([{ ...popupT, component: undefined }])).toEqual([
    expect.stringContaining("component_diffs[0]: missing component — not used for matching"),
  ]);
  expect(validateComponentDiffs([popupT, invalidInput<object>(null)])).toEqual([
    "component_diffs[1]: not an object",
  ]);
});

test("CLI: 別要素の回帰は unexplained として残り exit 1 になる（収束条件を満たさない）", () => {
  const r = runCli([popupT], [diff("clear-button", "2px")]);
  expect(r.classified[0].classification).toBe("unexplained");
  expect(r.classified[0].matched_rule).toBeNull();
  expect(r.status).toBe(1);
});

test("CLI: 宣言した要素の差分は absorbed_T で exit 0（誤検知しないことの確認）", () => {
  const r = runCli([popupT], [diff("filter-popup", "2px")]);
  expect(r.classified[0].classification).toBe("absorbed_T");
  expect(r.classified[0].matched_rule).toEqual(popupT);
  expect(r.status).toBe(0);
});

test("CLI: component を欠いた宣言は警告なしに無効化せず stderr へ警告を出す", () => {
  const r = runCli([{ ...popupT, component: undefined }], [diff("filter-popup", "2px")]);
  expect(r.stderr).toContain(
    "warning: component_diffs[0]: missing component — not used for matching",
  );
  expect(r.classified[0].classification).toBe("unexplained");
  expect(r.status).toBe(1);
});

test("CLI: 宣言が健全なら component_diffs の警告は出ない", () => {
  const r = runCli([popupT], [diff("filter-popup", "2px")]);
  expect(r.stderr).not.toContain("component_diffs[");
});

test("インスタンス例外の object でない要素は照合に使わず、後ろの例外で照合を続ける", () => {
  const ex = {
    slug: "demo",
    page: "main",
    viewport: "1280x800",
    element: "filter-popup",
    property: "margin-top",
    current: "0px",
    new: "2px",
    cause: "c1",
  };
  const causes = [{ id: "c1", reason: "popup only", evidence: "ticket-1" }];
  const ctx = { slug: "demo", page: "main", viewport: "1280x800" };
  expect(
    matchException(diff("filter-popup", "2px"), { exceptions: [null, "x", ex], causes }, ctx),
  ).toEqual({
    ...ex,
    cause_reason: "popup only",
    cause_evidence: "ticket-1",
  });
});

// 原因を解決できない例外と、根拠（evidence）が空の原因を指す例外は、照合に使わない（根拠の無い吸収をしない）。
test.each([
  ["cause が無い", { cause: undefined }, [{ id: "c1", reason: "r", evidence: "e" }]],
  ["cause が空文字", { cause: "" }, [{ id: "", reason: "r", evidence: "e" }]],
  ["cause が文字列でない", { cause: 1 }, [{ id: 1, reason: "r", evidence: "e" }]],
  ["causes に同じ id が無い", { cause: "c1" }, [{ id: "c2", reason: "r", evidence: "e" }]],
  ["evidence が空白だけ", { cause: "c1" }, [{ id: "c1", reason: "r", evidence: "  " }]],
  ["evidence が文字列でない", { cause: "c1" }, [{ id: "c1", reason: "r", evidence: 1 }]],
  ["causes が配列でない", { cause: "c1" }, { c1: { reason: "r", evidence: "e" } }],
])("インスタンス例外の原因を解決できない（%s）なら、照合に使わない", (_case, cause, causes) => {
  const ex = {
    slug: "demo",
    page: "main",
    viewport: "1280x800",
    element: "filter-popup",
    property: "margin-top",
    current: "0px",
    new: "2px",
    ...cause,
  };
  const ctx = { slug: "demo", page: "main", viewport: "1280x800" };
  expect(matchException(diff("filter-popup", "2px"), { exceptions: [ex], causes }, ctx)).toBeNull();
});

test("インスタンス例外の原因の reason が文字列でなければ、空の reason で照合する（根拠があれば使う）", () => {
  const ex = {
    slug: "demo",
    page: "main",
    viewport: "1280x800",
    element: "filter-popup",
    property: "margin-top",
    current: "0px",
    new: "2px",
    cause: "c1",
  };
  const causes = [{ id: "c1", reason: 1, evidence: " ticket-1 " }];
  const ctx = { slug: "demo", page: "main", viewport: "1280x800" };
  expect(matchException(diff("filter-popup", "2px"), { exceptions: [ex], causes }, ctx)).toEqual({
    ...ex,
    cause_reason: "",
    cause_evidence: "ticket-1",
  });
});

test.each([
  ["null", null],
  ["文字列", "x"],
  ["配列", []],
])("ノイズ基準値の object でない行（%s）は照合に使わず、後ろの行で照合を続ける", (_name, bad) => {
  expect(matchNoise([bad, { page: "main", trait_diffs: 3 }], { page: "main" })).toEqual({
    trait_diffs: 3,
  });
  // 軸を指定しない実行でも、object でない行を最初の行として当てない（後ろの正しい行を隠さない）。
  expect(matchNoise([bad, { trait_diffs: 3 }], {})).toEqual({ trait_diffs: 3 });
  expect(validateNoiseBaseline([{ trait_diffs: 3 }, bad])).toEqual([
    "noise_baseline[1]: not an object — not used for matching",
  ]);
});

test("CLI: object でない要素を含む Diff の配列は入力エラー（exit 2）にする", () => {
  const r = runRaw({ component_diffs: [popupT] }, [diff("filter-popup", "2px"), null], []);
  expect(r.stderr).toContain("<trait-diffs.json> must be a JSON array of trait diffs");
  expect(r.status).toBe(2);
});

/** --noise に渡す metadata.json（JSON の文字列）を書いて CLI を実行する。 */
function runWithNoise(meta: string) {
  const dir = makeTempDir("diff-normalize-noise-");
  const path = join(dir, "metadata.json");
  writeFileSync(path, meta);
  return runRaw(
    { component_diffs: [popupT] },
    [diff("filter-popup", "2px")],
    [...CTX_ARGS, "--noise", path],
  );
}

test.each([
  ["null", "null", "null"],
  ["配列", "[]", "array"],
  ["数値", "42", "number"],
  ["文字列", '"x"', "string"],
  ["真偽値", "true", "boolean"],
])(
  "CLI: --noise の metadata.json がオブジェクトでない（%s）なら入力エラー（exit 2）にする",
  (_label, meta, kind) => {
    const r = runWithNoise(meta);
    expect(r.stderr).toContain(`--noise must be a JSON object (got ${kind})`);
    expect(r.status).toBe(2);
  },
);

test("CLI: --noise の metadata.json に noise_baseline が無ければ、基準値 0 件として続ける", () => {
  // --noise を渡さない実行と、終了コード・分類が同じになることで確かめる（クラッシュや時間切れを合格にしない）。
  const withoutNoise = runRaw({ component_diffs: [popupT] }, [diff("filter-popup", "2px")]);
  expect([0, 1]).toContain(withoutNoise.status);
  const r = runWithNoise('{"dataset_version": 3}');
  expect(r.status).toBe(withoutNoise.status);
  expect(parseJsonAs<Classified[]>(r.stdout)).toEqual(
    parseJsonAs<Classified[]>(withoutNoise.stdout),
  );
});

test("CLI: noise_baseline の行が撮影時刻を持っても持たなくても、同じように読んで基準値を当てる（Issue #1282）", () => {
  // 撮影時刻（captured_at・capture_interval_seconds）は記録するだけで、判定には使わない。
  // 時刻を記録する前に測った行（欄を持たない）も、エラーや警告にせずに読む。
  const legacyRow = {
    page: "main",
    state: "default",
    viewport: "1280x800",
    pixel_diff: 0,
    trait_diffs: 1,
  };
  const timedRow = {
    ...legacyRow,
    captured_at: { pass1: "2026-12-11T09:00:00.000Z", pass2: "2026-12-11T09:12:30.500Z" },
    capture_interval_seconds: 750.5,
  };
  const runRow = (row: unknown) => {
    const dir = makeTempDir("diff-normalize-noise-");
    const path = join(dir, "metadata.json");
    writeFileSync(path, JSON.stringify({ noise_baseline: [row] }));
    return runRaw(emptyRegistries, [diff("unrelated", "2px")], [...CTX_ARGS, "--noise", path]);
  };
  const legacy = runRow(legacyRow);
  const timed = runRow(timedRow);
  for (const r of [legacy, timed]) {
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).not.toContain("noise_baseline");
    expect(parseJsonAs<Classified[]>(r.stdout).map((d) => d.classification)).toEqual([
      "noise_candidate",
    ]);
  }
  expect(timed.stdout).toBe(legacy.stdout);
});

test.each([
  ["オブジェクト", '{"noise_baseline": {"x": 1}}', "object"],
  ["文字列", '{"noise_baseline": "x"}', "string"],
])(
  "CLI: --noise の noise_baseline が配列でない（%s）なら入力エラー（exit 2）にする",
  (_label, meta, kind) => {
    const r = runWithNoise(meta);
    expect(r.stderr).toContain(`--noise noise_baseline must be a JSON array (got ${kind})`);
    expect(r.status).toBe(2);
  },
);

test.each([
  ["配列", [], "array"],
  ["null", null, "null"],
])(
  "CLI: --registries がオブジェクトでない（%s）なら入力エラー（exit 2）にする",
  (_label, registries, kind) => {
    const r = runRaw(registries, [diff("filter-popup", "2px")]);
    expect(r.stderr).toContain(`--registries must be a JSON object (got ${kind})`);
    expect(r.status).toBe(2);
  },
);

test("CLI: 配列の要素を含む Diff の配列は入力エラー（exit 2）にする", () => {
  const r = runRaw({ component_diffs: [popupT] }, [diff("filter-popup", "2px"), []], []);
  expect(r.stderr).toContain("<trait-diffs.json> must be a JSON array of trait diffs");
  expect(r.status).toBe(2);
});

// インスタンス例外のうち照合に使わないものは、理由を 1 件ずつ返す（CLI が stderr の警告に出す）。
const validException = {
  slug: "demo",
  page: "main",
  viewport: "1280x800",
  element: "filter-popup",
  property: "margin-top",
  current: "0px",
  new: "2px",
  cause: "c1",
};
const validCauses = [{ id: "c1", reason: "popup only", evidence: "ticket-1" }];

test.each<[string, { ex: unknown; slug: string | undefined; expected: string[] }]>([
  ["照合に使える", { ex: validException, slug: "demo", expected: [] }],
  [
    "slug を渡さなければ、slug を比べない",
    { ex: { ...validException, slug: "other" }, slug: undefined, expected: [] },
  ],
  [
    "object でない",
    { ex: "x", slug: "demo", expected: ["component_diff_exceptions[0]: not an object"] },
  ],
  [
    "slug が無い",
    {
      ex: { ...validException, slug: "" },
      slug: "demo",
      expected: ["component_diff_exceptions[0]: missing slug — not used for matching"],
    },
  ],
  [
    "slug が対象と違う",
    {
      ex: { ...validException, slug: "other" },
      slug: "demo",
      expected: [
        'component_diff_exceptions[0]: slug "other" does not match the target slug "demo" — not used for matching',
      ],
    },
  ],
  [
    "照合キーが無い",
    {
      ex: { ...validException, page: "", element: undefined },
      slug: "demo",
      expected: [
        "component_diff_exceptions[0]: missing matching key(s) page, element — not used for matching " +
          "(an omitted key is not a wildcard; write one instance per occurrence)",
      ],
    },
  ],
  [
    "cause が無い",
    {
      ex: { ...validException, cause: "" },
      slug: "demo",
      expected: [
        "component_diff_exceptions[0]: missing cause (required; the reason text lives in the cause entry)",
      ],
    },
  ],
  [
    "cause を解決できない",
    {
      ex: { ...validException, cause: "c2" },
      slug: "demo",
      expected: [
        'component_diff_exceptions[0]: cause "c2" is unresolved or its evidence is empty — not used for matching',
      ],
    },
  ],
])("validateExceptions: %s", (_case, { ex, slug, expected }) => {
  expect(validateExceptions([ex], validCauses, slug)).toEqual(expected);
});

test("validateExceptions: 要素ごとに理由を返し、配列でない一覧は空として扱う", () => {
  expect(validateExceptions([validException, null], validCauses, "demo")).toEqual([
    "component_diff_exceptions[1]: not an object",
  ]);
  expect(validateExceptions({ 0: validException }, validCauses, "demo")).toEqual([]);
});
