// spec-parity verify の収束の判定（convergence-check.mjs）の回帰テスト（Issue #565）。
//
// 収束の条件は、スイート・横のはみ出し・操作中のエラー・デザインの点検の承認・人による確認の承認・判断待ちの 6 つで、
// どれもツールの出力か承認の記録だけで決める。起こりうる不具合は、どれか 1 つが欠けた・古い・読めないのに収束とすることである。
// そこで、収束する一式（verify-fixture.ts）から 1 か所だけを変えて条件を満たさなくした入力を 1 件ずつ置き、通る入力と同じ数だけ落とす入力を置く。
// 理由の分類（send-back・remeasure・approval）は、差し戻すかやり直すか待つかを決めるので、分類まで確かめる。

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { main, suitePrefix } from "../../../skills/spec-parity/scripts/convergence-check.mjs";
import { parseJsonAs } from "../../lib/parse-as.ts";
import {
  COMMIT,
  TREE,
  EDIT,
  Fs,
  LIST,
  NEW_DIR,
  SLUG_DIR,
  VERIFY,
  approvalsLog,
  comparedOk,
  convergedFs,
  overflowRecords,
  report,
  strengthPlan,
  strengthReport,
  suiteMetadata,
  verifyMetadata,
} from "./verify-fixture.ts";

type Reason = { category: string; check: string; message: string };
type Out = {
  converged: boolean;
  send_back: boolean;
  reasons: Reason[];
  checks: Record<string, Record<string, unknown>>;
};

const ARGS = ["--slug-dir", SLUG_DIR, "--target", "stg"];

function run(fs: Fs, args: string[] = ARGS) {
  const { io, out } = fs.io();
  const code = main(args, io);
  return { code, ...out, result: code === 2 ? null : parseJsonAs<Out>(out.stdout) };
}

/** 理由を [category, check] の組にする。 */
const kinds = (r: ReturnType<typeof run>) =>
  (r.result?.reasons ?? []).map((x) => [x.category, x.check]);

const withVerify = (over: Record<string, unknown>) => {
  const fs = convergedFs();
  fs.put(VERIFY, verifyMetadata(over));
  return fs;
};

describe("収束する入力", () => {
  test("すべての記録がそろい、承認があれば exit 0 で、--write が converged: true を書く", () => {
    const fs = convergedFs();
    const r = run(fs, [...ARGS, "--write"]);
    expect(r.code).toBe(0);
    expect(r.result?.converged).toBe(true);
    const doc = fs.json<{ converged: boolean; design_review: unknown }>(VERIFY);
    expect(doc.converged).toBe(true);
    expect(doc.design_review).toBeTruthy();
  });

  test("--write が無ければ verify-metadata.json を書かない", () => {
    const fs = convergedFs();
    expect(run(fs).code).toBe(0);
    expect(fs.writes).toEqual([]);
  });

  test("デザインの指摘が 0 件でも、点検の記録があれば収束する", () => {
    const fs = withVerify({ design_review: { ...verifyMetadata().design_review, findings: [] } });
    expect(run(fs).code).toBe(0);
  });

  test("現行でスキップしたテストは、新側の結果に無くても比べない", () => {
    const fs = convergedFs();
    fs.put(
      `${SLUG_DIR}/suite-report.json`,
      report("current", [
        { file: "tests/orders/list.e2e.ts", title: "一覧を開く", status: "passed" },
        { file: "tests/orders/list.e2e.ts", title: "編集する", status: "passed" },
        { file: "tests/orders/list.e2e.ts", title: "未実装の機能", status: "skipped" },
      ]),
    );
    expect(run(fs).code).toBe(0);
  });

  test("承認済みの保留（settled）は収束を止めない", () => {
    const fs = withVerify({
      pending_decisions: [
        {
          id: "pd-1",
          blocks: ["design_review"],
          resolution: {
            answer: "受け入れる",
            answered_at: "2026-11-11T03:00:00Z",
            resumed: { at: "2026-11-11T04:00:00Z", evidence: ["verify-metadata.json"] },
          },
        },
      ],
    });
    expect(run(fs).code).toBe(0);
  });

  test("操作中のエラーを現側で記録しなかった機能は、未検証の一覧に理由があれば収束する", () => {
    const fs = convergedFs();
    fs.put(
      `${SLUG_DIR}/metadata.json`,
      suiteMetadata({ runtime_errors: { declared: false, reason: "init script を入れられない" } }),
    );
    fs.put(
      VERIFY,
      verifyMetadata({
        runtime_errors: undefined,
        unverified: [
          { item: "performance", reason: "確かめない" },
          { item: "runtime_errors", reason: "init script を入れられない" },
        ],
      }),
    );
    expect(run(fs).code).toBe(0);
  });
});

describe("スイート", () => {
  test.each([
    ["failed", "send-back"],
    ["timed-out", "send-back"],
    ["flaky", "send-back"],
    ["skipped", "send-back"],
  ])("新側の結果が %s なら %s", (status, category) => {
    const fs = convergedFs();
    fs.put(
      `${NEW_DIR}/suite-report.json`,
      report("new", [
        { file: "tests/orders/list.e2e.ts", title: "一覧を開く", status: "passed" },
        { file: "tests/orders/list.e2e.ts", title: "編集する", status },
      ]),
    );
    const r = run(fs);
    expect(r.code).toBe(1);
    expect(kinds(r)).toEqual([[category, "suite"]]);
    expect(r.result?.send_back).toBe(true);
  });

  test("現行の結果のテストがすべてスキップなら、比べるテストが 0 件なので exit 2", () => {
    const fs = convergedFs();
    fs.put(
      `${SLUG_DIR}/suite-report.json`,
      report("current", [
        { file: "tests/orders/list.e2e.ts", title: "一覧を開く", status: "skipped" },
        { file: "tests/orders/list.e2e.ts", title: "編集する", status: "skipped" },
      ]),
    );
    const r = run(fs);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("すべてスキップ");
  });

  test("新側の結果に無いテストは、やり直しとして exit 1", () => {
    const fs = convergedFs();
    fs.put(
      `${NEW_DIR}/suite-report.json`,
      report("new", [{ file: "tests/orders/list.e2e.ts", title: "一覧を開く", status: "passed" }]),
    );
    const r = run(fs);
    expect(r.code).toBe(1);
    expect(kinds(r)).toEqual([["remeasure", "suite"]]);
    expect(r.result?.reasons[0]?.message).toContain(EDIT);
  });

  test("新側の結果で選ばれなかったテストは、結果に無いものとして扱う", () => {
    const fs = convergedFs();
    fs.put(
      `${NEW_DIR}/suite-report.json`,
      report("new", [
        { file: "tests/orders/list.e2e.ts", title: "一覧を開く", status: "passed" },
        { file: "tests/orders/list.e2e.ts", title: "編集する", status: "skipped", selected: false },
      ]),
    );
    expect(kinds(run(fs))).toEqual([["remeasure", "suite"]]);
  });

  test("現行の結果に無いテストが新側にあれば、スイートが変わったのでやり直す", () => {
    const fs = convergedFs();
    fs.put(
      `${NEW_DIR}/suite-report.json`,
      report("new", [
        { file: "tests/orders/list.e2e.ts", title: "一覧を開く", status: "passed" },
        { file: "tests/orders/list.e2e.ts", title: "編集する", status: "passed" },
        { file: "tests/orders/list.e2e.ts", title: "追加した", status: "passed" },
      ]),
    );
    expect(kinds(run(fs))).toEqual([["remeasure", "suite"]]);
  });

  test("スイートを実行したバージョンが new.tree と違えば、古い記録としてやり直す", () => {
    const fs = withVerify({ suite: { tree: "old" } });
    expect(kinds(run(fs))).toEqual([["remeasure", "suite"]]);
  });

  test("スイートの記録に tree が無ければ（commit だけの古い記録）、commit が同じでももう一度測る", () => {
    const r = run(withVerify({ suite: { commit: COMMIT } }));
    expect(kinds(r)).toEqual([["remeasure", "suite"]]);
    expect(r.stdout).toContain("もう一度測る");
  });

  test.each([
    [
      "現行の結果が通っていない",
      "current",
      report("current", [{ file: "a.e2e.ts", title: "x", status: "failed" }]),
    ],
    ["現行の結果に選ばれたテストが 0 件", "current", report("current", [])],
    ["新側の結果に選ばれたテストが 0 件", "new", report("new", [])],
    ["schemaVersion が違う", "new", { schemaVersion: "report-2", run: { results: [] } }],
  ])("%s なら判定せずに exit 2", (_name, side, value) => {
    const fs = convergedFs();
    fs.put(
      side === "current" ? `${SLUG_DIR}/suite-report.json` : `${NEW_DIR}/suite-report.json`,
      value,
    );
    expect(run(fs).code).toBe(2);
  });
});

describe("横のはみ出し", () => {
  test("測定の記録ではみ出しがあれば、verify-metadata.json の ok を信じずに差し戻す", () => {
    const fs = convergedFs();
    const rec = overflowRecords();
    rec.records = rec.records.map((x, i) => (i === 0 ? { ...x, scroll_width: 500 } : x));
    fs.put(`${NEW_DIR}/overflow.json`, rec);
    fs.put(VERIFY, verifyMetadata({ overflow: { ok: true } }));
    const r = run(fs);
    expect(r.code).toBe(1);
    expect(kinds(r)).toEqual([["send-back", "overflow"]]);
  });

  test("測定の記録が無ければ、やり直しとして exit 1", () => {
    const fs = convergedFs();
    fs.remove(`${NEW_DIR}/overflow.json`);
    expect(kinds(run(fs))).toEqual([["remeasure", "overflow"]]);
  });

  test("宣言した幅の測定が欠ければ、やり直しとして exit 1", () => {
    const fs = convergedFs();
    const rec = overflowRecords();
    fs.put(`${NEW_DIR}/overflow.json`, { ...rec, records: rec.records.slice(0, 1) });
    expect(kinds(run(fs))).toEqual([["remeasure", "overflow"]]);
  });

  test("測ったバージョン（PARITY_COMMIT で渡した値）が new.tree と違えば、古い記録としてやり直す", () => {
    const fs = convergedFs();
    fs.put(`${NEW_DIR}/overflow.json`, overflowRecords({ commit: "old" }));
    expect(kinds(run(fs))).toEqual([["remeasure", "overflow"]]);
  });

  test("new.commit の値で測った記録（new.tree を渡す前の記録）は、古い記録としてやり直す", () => {
    const fs = convergedFs();
    fs.put(`${NEW_DIR}/overflow.json`, overflowRecords({ commit: COMMIT }));
    expect(kinds(run(fs))).toEqual([["remeasure", "overflow"]]);
  });
});

describe("操作中のエラー", () => {
  const sig = (over: Record<string, unknown>) => ({
    test: LIST,
    id: "x",
    kind: "console-error",
    text: "新側だけのエラー",
    ...over,
  });

  test.each([
    ["要対応", "send-back", { classification: "要対応" }],
    ["分類が無い", "approval", {}],
    ["許容で承認の日時が無い", "approval", { classification: "許容", reason: "既知" }],
    ["環境ノイズで根拠が無い", "approval", { classification: "環境ノイズ" }],
  ])("現行に無かったエラーが %s なら %s（保存された ok は信じない）", (_name, category, cls) => {
    const fs = withVerify({
      runtime_errors: { ...comparedOk(), ok: true, new_signatures: [sig(cls)] },
    });
    const r = run(fs);
    expect(r.code).toBe(1);
    expect(kinds(r)).toEqual([[category, "runtime_errors"]]);
  });

  test("承認した許容と、承認した環境ノイズは収束を止めない", () => {
    const fs = withVerify({
      runtime_errors: {
        ...comparedOk(),
        new_signatures: [
          sig({ classification: "許容", reason: "既知", approved_at: "2026-11-11T00:00:00Z" }),
          sig({ id: "y", classification: "環境ノイズ", evidence: "stg だけの CDN" }),
        ],
      },
      approvals: [...approvalsLog(), allowanceLog(), noiseLog({ id: "y" })],
    });
    expect(run(fs).code).toBe(0);
  });

  test.each([
    ["missing_tests", "remeasure"],
    ["failed_tests", "send-back"],
    ["extra_tests", "remeasure"],
    ["skipped_tests", "remeasure"],
  ])("compare の %s が空でなければ %s", (key, category) => {
    const fs = withVerify({ runtime_errors: { ...comparedOk(), [key]: [EDIT] } });
    expect(kinds(run(fs))).toEqual([[category, "runtime_errors"]]);
  });

  test("比較の結果が無ければ、やり直しとして exit 1", () => {
    const fs = withVerify({ runtime_errors: undefined });
    expect(kinds(run(fs))).toEqual([["remeasure", "runtime_errors"]]);
  });

  test("runtime-errors.mjs のバージョンが違う結果は、判定せずに exit 2", () => {
    const fs = withVerify({ runtime_errors: { ...comparedOk(), version: "0" } });
    expect(run(fs).code).toBe(2);
  });

  test("現側で記録しなかった機能で、未検証の一覧に runtime_errors が無ければ exit 1", () => {
    const fs = convergedFs();
    fs.put(
      `${SLUG_DIR}/metadata.json`,
      suiteMetadata({ runtime_errors: { declared: false, reason: "理由" } }),
    );
    expect(kinds(run(fs))).toEqual([["remeasure", "unverified"]]);
  });

  // 宣言は convergence-check.mjs の runtimeErrorsDeclaration で読む（理由が雛形の値のままの declared: false も不備）
  test.each([
    ["declared: false の理由が雛形の値のまま", { declared: false, reason: "<理由>" }],
    ["declared: false に理由が無い", { declared: false }],
    ["declared が雛形の値のまま", { declared: "<true | false>" }],
  ])("現側の metadata.json の runtime_errors が %s なら、判定できず exit 2", (_name, re) => {
    const fs = convergedFs();
    fs.put(`${SLUG_DIR}/metadata.json`, suiteMetadata({ runtime_errors: re }));
    expect(run(fs).code).toBe(2);
  });
});

describe("デザインの点検と人による確認", () => {
  const review = (over: Record<string, unknown>) => ({
    ...verifyMetadata().design_review,
    ...over,
  });
  const finding = (over: Record<string, unknown>) => ({ id: "dr-1", rule: "r", ...over });

  test.each([
    ["直す", "send-back", finding({ decision: "fix" })],
    ["受け入れるが承認が無い", "approval", finding({ decision: "accept" })],
    [
      "受け入れるが理由が無い",
      "approval",
      finding({ decision: "accept", approval: { approved_by: "o", approved_at: "t" } }),
    ],
    ["分けていない", "approval", finding({})],
    // 承認の欄が雛形のプレースホルダ（<...>）のままなら、書いていないものとして扱う（design-review.md「承認の記録」）
    [
      "受け入れるが承認した人が雛形の値のまま",
      "approval",
      finding({
        decision: "accept",
        approval: { approved_by: "<承認した人>", approved_at: "t", reason: "r" },
      }),
    ],
    [
      "受け入れるが理由が雛形の値のまま",
      "approval",
      finding({
        decision: "accept",
        approval: { approved_by: "o", approved_at: "t", reason: "<受け入れる理由>" },
      }),
    ],
  ])("指摘を %s なら %s", (_name, category, f) => {
    const fs = withVerify({ design_review: review({ findings: [f] }) });
    const r = run(fs);
    expect(kinds(r)).toEqual([[category, "design_review"]]);
    // 承認の欄そのものの判定で止まる（承認の記録 approvals との照合まで進まない）
    expect(r.result?.reasons.some((x) => x.message.includes("approvals"))).toBe(false);
  });

  test("点検の記録が無ければ、やり直しとして exit 1", () => {
    const fs = withVerify({ design_review: { findings: [] } });
    expect(kinds(run(fs))).toEqual([["remeasure", "design_review"]]);
  });

  test("点検したバージョンが new.tree と違えば、古い記録としてやり直す", () => {
    const fs = withVerify({ design_review: review({ tree: "old" }) });
    expect(kinds(run(fs))).toEqual([["remeasure", "design_review"]]);
  });

  test("点検の記録に tree が無ければ（commit だけの古い記録）、もう一度測る", () => {
    const old: Record<string, unknown> = review({ commit: COMMIT });
    delete old.tree;
    expect(kinds(run(withVerify({ design_review: old })))).toEqual([
      ["remeasure", "design_review"],
    ]);
  });

  test.each([
    ["source が語彙の外", review({ source: "model" })],
    ["点検したページが空", review({ pages_reviewed: [] })],
    [
      "指摘の id が重複",
      review({ findings: [finding({ decision: "fix" }), finding({ decision: "fix" })] }),
    ],
  ])("点検の記録の %s なら exit 2", (_name, dr) => {
    expect(run(withVerify({ design_review: dr })).code).toBe(2);
  });

  const human = (approval: unknown, over: Record<string, unknown> = {}) => ({
    tree: TREE,
    screens: [{ page: "/orders" }],
    approval,
    ...over,
  });

  test.each([
    [
      "却下",
      "send-back",
      { verdict: "rejected", approved_by: "o", approved_at: "t", notes: "表が詰まる" },
    ],
    ["承認の記録が無い", "approval", null],
    ["承認した人が無い", "approval", { verdict: "approved", approved_at: "t" }],
    [
      "承認の日時が雛形の値のまま",
      "approval",
      { verdict: "approved", approved_by: "o", approved_at: "<承認した日時>" },
    ],
  ])("人による確認が %s なら %s", (_name, category, approval) => {
    const fs = withVerify({ human_review: human(approval) });
    const r = run(fs);
    expect(kinds(r)).toEqual([[category, "human_review"]]);
    // 承認の欄そのものの判定で止まる（承認の記録 approvals との照合まで進まない）
    expect(r.result?.reasons.some((x) => x.message.includes("approvals"))).toBe(false);
  });

  test("人に見せた画面の記録が無ければ、やり直しとして exit 1", () => {
    const fs = withVerify({
      human_review: human(
        { verdict: "approved", approved_by: "o", approved_at: "t" },
        { screens: [] },
      ),
    });
    expect(kinds(run(fs))).toEqual([["remeasure", "human_review"]]);
  });

  test("承認した画面のバージョンが new.tree と違えば、古い記録としてやり直す", () => {
    const fs = withVerify({
      human_review: human(
        { verdict: "approved", approved_by: "o", approved_at: "t" },
        { tree: "old" },
      ),
    });
    expect(kinds(run(fs))).toEqual([["remeasure", "human_review"]]);
  });

  test("承認した画面の記録に tree が無ければ（commit だけの古い記録）、もう一度測る", () => {
    const { tree: _t, ...old } = human(
      { verdict: "approved", approved_by: "o", approved_at: "t" },
      { commit: COMMIT },
    );
    expect(kinds(run(withVerify({ human_review: old })))).toEqual([["remeasure", "human_review"]]);
  });
});

describe("未検証の一覧と判断待ち", () => {
  test("未検証の一覧に performance が無ければ exit 1", () => {
    const fs = withVerify({ unverified: [] });
    expect(kinds(run(fs))).toEqual([["remeasure", "unverified"]]);
  });

  test("未検証の項目に理由が無ければ exit 2", () => {
    expect(run(withVerify({ unverified: [{ item: "performance" }] })).code).toBe(2);
  });

  test.each([
    ["回答が無い（open）", { id: "pd-1", blocks: ["x"], resolution: null }],
    [
      "回答はあるが工程を終えていない（decided）",
      { id: "pd-1", blocks: ["x"], resolution: { answer: "a", answered_at: "t" } },
    ],
    [
      "実施の記録の証拠が空の文字列だけ（decided）",
      {
        id: "pd-1",
        blocks: ["x"],
        resolution: { answer: "a", answered_at: "t", resumed: { at: "t", evidence: [""] } },
      },
    ],
  ])("保留が %s なら承認待ちとして exit 1", (_name, p) => {
    const fs = withVerify({ pending_decisions: [p] });
    expect(kinds(run(fs))).toEqual([["approval", "pending_decisions"]]);
  });

  test("回答があり blocks が空の保留は settled として扱う", () => {
    const fs = withVerify({
      pending_decisions: [
        { id: "pd-1", blocks: [], resolution: { answer: "a", answered_at: "t" } },
      ],
    });
    expect(run(fs).code).toBe(0);
  });

  test("pending_decisions が無ければ exit 2（保留が無いことと記録が無いことを区別する）", () => {
    expect(run(withVerify({ pending_decisions: undefined })).code).toBe(2);
  });
  // 数え方は replace-strategy の pending-decisions-check.mjs と同じ（Issue #995 の項目 5）
  test.each([
    ["answer", { answer: "<回答>", answered_at: "2026-11-11T00:00:00Z" }],
    ["answered_at", { answer: "a", answered_at: "<ISO 8601>" }],
  ])("保留の %s が雛形の値のままなら、回答として数えず承認待ちにする", (_name, resolution) => {
    const fs = withVerify({ pending_decisions: [{ id: "pd-1", blocks: [], resolution }] });
    expect(kinds(run(fs))).toEqual([["approval", "pending_decisions"]]);
  });
});

/** 操作中のエラーの許容の承認を積んだ approvals の要素。操作中のエラーの describe の sig の既定値と同じテスト × 署名を指す。 */
const allowanceLog = (over: Record<string, unknown> = {}) => ({
  kind: "runtime_errors",
  test: LIST,
  id: "x",
  tree: TREE,
  approved_by: "owner",
  approved_at: "2026-11-11T00:00:00Z",
  reason: "既知",
  ...over,
});

/** 操作中のエラーを環境ノイズとした承認を積んだ approvals の要素。allowanceLog と同じテスト × 署名を指す。 */
const noiseLog = (over: Record<string, unknown> = {}) => ({
  kind: "runtime_errors",
  test: LIST,
  id: "x",
  tree: TREE,
  classification: "環境ノイズ",
  evidence: "stg だけの CDN",
  approved_by: "owner",
  approved_at: "2026-11-11T00:00:00Z",
  ...over,
});

// Issue #1003 の項目 1: 操作中のエラーの許容も、追記専用の承認の記録（approvals）に同じ値が積まれていなければ承認として数えない。
// approvals の要素は新側のバージョン（tree）を持つので、compare が前のバージョンの分類を持ち越しても、承認し直すまで承認待ちになる
describe("操作中のエラーの許容と承認の記録（approvals）", () => {
  const allowed = (over: Record<string, unknown> = {}) => ({
    test: LIST,
    id: "x",
    kind: "console-error",
    text: "新側だけのエラー",
    classification: "許容",
    reason: "既知",
    approved_at: "2026-11-11T00:00:00Z",
    ...over,
  });
  const verify = (sigs: Record<string, unknown>[], approvals: unknown[]) =>
    withVerify({
      runtime_errors: { ...comparedOk(), new_signatures: sigs },
      approvals: [...approvalsLog(), ...approvals],
    });

  test("同じテスト × 署名・同じバージョン・同じ値の承認が積まれていれば収束する", () => {
    const r = run(verify([allowed()], [allowanceLog()]));
    expect(r.code).toBe(0);
    // runtime_errors の要素は、語彙の外として捨てずに承認として数える
    expect(r.result?.checks.approvals).toEqual({ entries: 3, ignored: 0 });
  });

  test.each([
    ["承認の記録に無い", {}, null],
    [
      "前のバージョン（tree）で積んだ承認しか無い（compare が分類を持ち越した）",
      {},
      { tree: "1".repeat(40) },
    ],
    ["承認の後に理由を書き換えた", { reason: "書き換えた理由" }, {}],
    ["承認の後に日時を書き換えた", { approved_at: "2026-11-12T00:00:00Z" }, {}],
    ["別の署名の承認しか無い", {}, { id: "y" }],
    ["別のテストの承認しか無い", {}, { test: EDIT }],
    ["承認した人（approved_by）の無い承認しか無い", {}, { approved_by: undefined }],
    ["承認した人が雛形の値のままの承認しか無い", {}, { approved_by: "<承認した人>" }],
    ["kind だけが違う（design_review の）要素しか無い", {}, { kind: "design_review" }],
  ])("許容が %s なら承認待ちにする", (_name, sigOver, logOver) => {
    const logs = logOver === null ? [] : [allowanceLog(logOver)];
    const r = run(verify([allowed(sigOver)], logs));
    expect(r.code).toBe(1);
    expect(kinds(r)).toEqual([["approval", "runtime_errors"]]);
    expect(r.result?.reasons[0]?.message).toContain("approvals");
  });

  test.each([
    ["id", { id: undefined }, { id: undefined }],
    ["test", { test: undefined }, { test: undefined }],
  ])("署名に %s が無ければ、同じ欄の無い承認とも一致させない", (_key, sigOver, logOver) => {
    const r = run(verify([allowed(sigOver)], [allowanceLog(logOver)]));
    expect(kinds(r)).toEqual([["approval", "runtime_errors"]]);
  });

  test.each([
    ["承認の日時（approved_at）", { approved_at: "<承認した日時>" }],
    ["理由（reason）", { reason: "<許容する理由>" }],
  ])(
    "許容の %s が雛形のプレースホルダのままなら、承認の記録に同じ値があっても承認待ちにする",
    (_name, placeholder) => {
      const r = run(verify([allowed(placeholder)], [allowanceLog(placeholder)]));
      expect(kinds(r)).toEqual([["approval", "runtime_errors"]]);
      // 承認の記録の照合まで進まず、分類か承認が無いエラーとして挙げる（approvals に足させない）
      expect(r.result?.reasons[0]?.message).not.toContain("approvals");
    },
  );

  test("環境ノイズの根拠（evidence）が雛形のプレースホルダのままなら、承認待ちにする", () => {
    const evidence = "<出る条件と出ない条件>";
    const noise = allowed({ classification: "環境ノイズ", evidence });
    const r = run(verify([noise], [noiseLog({ evidence })]));
    expect(kinds(r)).toEqual([["approval", "runtime_errors"]]);
    // 承認の記録に同じ値があっても、照合まで進まず、分類か承認が無いエラーとして挙げる
    expect(r.result?.reasons[0]?.message).not.toContain("approvals");
  });

  test("前のバージョンの承認が残っていても、いまのバージョンの承認が積まれていれば収束する", () => {
    const r = run(verify([allowed()], [allowanceLog({ tree: "1".repeat(40) }), allowanceLog()]));
    expect(r.code).toBe(0);
  });

  // Issue #1007: 許容を環境ノイズに書き換えて、承認を経ずに収束させない。環境ノイズも承認の記録と照合する
  const noise = (over: Record<string, unknown> = {}) =>
    allowed({
      classification: "環境ノイズ",
      reason: undefined,
      approved_at: undefined,
      evidence: "stg だけの CDN",
      ...over,
    });

  test("環境ノイズは、同じテスト × 署名・同じバージョン・同じ根拠の承認が積まれていれば収束する", () => {
    expect(run(verify([noise()], [noiseLog()])).code).toBe(0);
  });

  test.each([
    ["承認の記録に無い（承認の記録を持たない前の記録を含む）", {}, null],
    ["許容の承認しか無い（許容を環境ノイズに書き換えた）", {}, { classification: "許容" }],
    ["前のバージョン（tree）で積んだ承認しか無い", {}, { tree: "1".repeat(40) }],
    ["承認の後に根拠を書き換えた", { evidence: "書き換えた根拠" }, {}],
    ["別の署名の承認しか無い", {}, { id: "y" }],
    ["別のテストの承認しか無い", {}, { test: EDIT }],
    ["承認した人（approved_by）の無い承認しか無い", {}, { approved_by: undefined }],
    ["承認の日時（approved_at）の無い承認しか無い", {}, { approved_at: undefined }],
    ["承認の日時が雛形の値のままの承認しか無い", {}, { approved_at: "<承認した日時>" }],
    ["kind だけが違う（design_review の）要素しか無い", {}, { kind: "design_review" }],
    ["classification の無い要素しか無い", {}, { classification: undefined }],
  ])("環境ノイズが %s なら承認待ちにする", (_name, sigOver, logOver) => {
    const logs = logOver === null ? [] : [noiseLog(logOver)];
    const r = run(verify([noise(sigOver)], logs));
    expect(r.code).toBe(1);
    expect(kinds(r)).toEqual([["approval", "runtime_errors"]]);
    expect(r.result?.reasons[0]?.message).toContain("approvals");
  });

  test("環境ノイズの承認を、許容の承認として数えない（環境ノイズを許容に書き換えた）", () => {
    // 環境ノイズの承認の要素に、許容の欄と同じ値の reason を書いても、classification が違うので一致させない
    const r = run(verify([allowed()], [noiseLog({ reason: "既知" })]));
    expect(kinds(r)).toEqual([["approval", "runtime_errors"]]);
  });

  test("classification: 許容 を書いた要素も、許容の承認として数える", () => {
    expect(run(verify([allowed()], [allowanceLog({ classification: "許容" })])).code).toBe(0);
  });

  test("承認の記録が無い許容は、承認の欄（approved_at・reason）が無いときと同じく承認待ちの 1 件にする", () => {
    const r = run(verify([allowed({ approved_at: undefined })], []));
    expect(kinds(r)).toEqual([["approval", "runtime_errors"]]);
    expect(r.result?.reasons[0]?.message).not.toContain("approvals");
  });
});

// 項目 1（Issue #995）: 承認を後から書き換えたことを、追記専用の承認の記録（approvals）との食い違いで検出する
describe("承認の記録（approvals）", () => {
  const [designLog, humanLog] = approvalsLog();
  const base = verifyMetadata();

  test("承認の記録から、受け入れたデザインの指摘の承認が消えていれば、承認待ちにする", () => {
    const fs = withVerify({ approvals: [humanLog] });
    expect(kinds(run(fs))).toEqual([["approval", "design_review"]]);
  });

  test("承認の記録から、人による確認の承認が消えていれば、承認待ちにする", () => {
    const fs = withVerify({ approvals: [designLog] });
    expect(kinds(run(fs))).toEqual([["approval", "human_review"]]);
  });

  test("受け入れたデザインの指摘の理由を、承認の後に書き換えたら承認待ちにする", () => {
    const dr = structuredClone(base.design_review);
    dr.findings[0].approval.reason = "書き換えた理由";
    expect(kinds(run(withVerify({ design_review: dr })))).toEqual([["approval", "design_review"]]);
  });

  test("却下（rejected）を承認（approved）に書き換えたら、承認の記録と食い違うので承認待ちにする", () => {
    const fs = withVerify({
      human_review: { ...base.human_review, approval: { ...base.human_review.approval } },
      approvals: [designLog, { ...humanLog, verdict: "rejected", notes: "表が詰まる" }],
    });
    expect(kinds(run(fs))).toEqual([["approval", "human_review"]]);
  });

  test("別のバージョンで積んだ承認は、いまの new.tree の承認として数えない", () => {
    const fs = withVerify({
      approvals: [{ ...designLog, tree: "1".repeat(40) }, humanLog],
    });
    expect(kinds(run(fs))).toEqual([["approval", "design_review"]]);
  });

  test("前のバージョンの承認が残っていても、いまのバージョンの承認が積まれていれば収束する", () => {
    const old = "1".repeat(40);
    const fs = withVerify({
      approvals: [{ ...designLog, tree: old }, { ...humanLog, tree: old }, designLog, humanLog],
    });
    expect(run(fs).code).toBe(0);
  });

  test("approvals をキーごと持たない記録（承認の記録の導入前）は、承認し直すまで承認待ちにする", () => {
    const fs = withVerify({ approvals: undefined });
    expect(kinds(run(fs))).toEqual([
      ["approval", "design_review"],
      ["approval", "human_review"],
    ]);
  });

  test("approvals が配列でなければ exit 2", () => {
    expect(run(withVerify({ approvals: { kind: "human_review" } })).code).toBe(2);
  });

  // approvals は追記専用で要素を消せないので、語彙の外の要素で判定を止めない。承認として数えず、件数を残す
  test.each([
    ["kind が語彙の外", { ...humanLog, kind: "other" }],
    ["オブジェクトでない", "approved"],
  ])("approvals に %s の要素があっても、承認として数えずに判定を続ける", (_name, extra) => {
    const ok = run(withVerify({ approvals: [designLog, humanLog, extra] }));
    expect(ok.code).toBe(0);
    expect(ok.result?.checks.approvals).toEqual({ entries: 2, ignored: 1 });
    // 語彙の外の要素だけでは、人による確認の承認にならない
    const onlyExtra = run(withVerify({ approvals: [designLog, extra] }));
    expect(kinds(onlyExtra)).toEqual([["approval", "human_review"]]);
  });
});

// コメントの項目（Issue #995）: スイートのパス（metadata.json の suite.dir）の外のテストを含む結果は、この機能の結果として読まない
describe("スイートの範囲（suite.dir）", () => {
  const OTHER = { file: "tests/invoices/list.e2e.ts", title: "請求を開く", status: "failed" };
  const ours = [
    { file: "tests/orders/list.e2e.ts", title: "一覧を開く", status: "passed" },
    { file: "tests/orders/list.e2e.ts", title: "編集する", status: "passed" },
  ];

  test("新側の結果にほかの機能のテストがあれば、絞って採り直す（通らないほかの機能のテストで差し戻さない）", () => {
    const fs = convergedFs();
    fs.put(`${NEW_DIR}/suite-report.json`, report("new", [...ours, OTHER]));
    const r = run(fs);
    expect(r.result?.reasons).toEqual([
      {
        category: "remeasure",
        check: "suite",
        message: expect.stringContaining(
          "suite.dir の tests/orders/ の外のテストがある: tests/invoices/list.e2e.ts › 請求を開く",
        ),
      },
    ]);
    // 新側の結果では、現行の結果が suite.dir に一致した後なので、suite.dir の綴りを見直し先に挙げない
    expect(r.result?.reasons[0].message).not.toContain("suite.dir の綴り");
  });

  test("現行の結果にほかの機能のテストがあれば、suite をやり直すので exit 2", () => {
    const fs = convergedFs();
    fs.put(
      `${SLUG_DIR}/suite-report.json`,
      report("current", [...ours, { ...OTHER, status: "passed" }]),
    );
    const r = run(fs);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("suite.dir の tests/orders/ の外のテストがある");
  });

  test("名前が前方で重なるディレクトリ（tests/orders-archive/）は、スイートの外として数える", () => {
    const fs = convergedFs();
    fs.put(
      `${NEW_DIR}/suite-report.json`,
      report("new", [
        ...ours,
        { file: "tests/orders-archive/a.e2e.ts", title: "x", status: "passed" },
      ]),
    );
    expect(run(fs).result?.reasons).toEqual([
      {
        category: "remeasure",
        check: "suite",
        message: expect.stringContaining(
          "suite.dir の tests/orders/ の外のテストがある: tests/orders-archive/",
        ),
      },
    ]);
  });

  test("新側の結果の file が suite.dir と違う書き方（./）なら、スイートの中のテストとして読まず、0 件として exit 2（書き方の揺れを吸収しない）", () => {
    const fs = convergedFs();
    fs.put(
      `${NEW_DIR}/suite-report.json`,
      report(
        "new",
        ours.map((r) => ({ ...r, file: `./${r.file}` })),
      ),
    );
    const r = run(fs);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("tests/orders/ の下のテストが 0 件");
  });

  test.each([["tests/orders"], ["tests/orders/"]])(
    "suite.dir が %s の形なら、同じスイートとして読む",
    (dir) => {
      const fs = convergedFs();
      fs.put(
        `${SLUG_DIR}/metadata.json`,
        suiteMetadata({ suite: { ...suiteMetadata().suite, dir } }),
      );
      expect(run(fs).code).toBe(0);
    },
  );

  test.each([
    ["無い", undefined],
    ["雛形の値のまま", "<スイートのディレクトリ（例: tests/<slug>/）>"],
    ["絶対パス", "/tests/orders/"],
    ["リポジトリのルート（.）", "."],
    ["リポジトリのルート（./）", "./"],
    ["途中の . の区間", "tests/./orders/"],
    ["末尾の . の区間", "tests/orders/."],
    ["ドライブ文字付きのパス（\\）", "C:\\repo\\tests\\orders"],
    ["ドライブ文字付きのパス（/）", "C:/repo/tests/orders"],
    ["ドライブ相対のパス", "C:tests/orders"],
    [".. を含む", "tests/../orders/"],
    ["先頭の ./", "./tests/orders/"],
    ["区切りが \\", "tests\\orders"],
    ["続いた /", "tests//orders"],
    ["前後の空白", " tests/orders/ "],
  ])("suite.dir が %s なら exit 2", (_name, dir) => {
    const fs = convergedFs();
    fs.put(
      `${SLUG_DIR}/metadata.json`,
      suiteMetadata({ suite: { ...suiteMetadata().suite, dir } }),
    );
    const r = run(fs);
    expect(r.code).toBe(2);
    // 形の検査で止まる（結果の file と一致せずに 0 件になって止まるのと区別する）
    expect(r.stderr).toMatch(/suite\.dir が(無い|、結果の file と同じ形の相対パス)/);
  });

  test.each([
    ["tests/受注", "tests/受注/"],
    ["tests/@admin/orders/", "tests/@admin/orders/"],
  ])("suite.dir の区間の文字は限らない（%s）", (dir, prefix) => {
    expect(suitePrefix(dir)).toBe(prefix);
  });

  test("スイートの中のテストが 0 件なら、0 件を合格にせず exit 2", () => {
    const fs = convergedFs();
    fs.put(`${NEW_DIR}/suite-report.json`, report("new", [OTHER]));
    const r = run(fs);
    expect(r.code).toBe(2);
    // 前方一致しなかった file を示し、書き方の違いの場合の見直し先を案内する
    expect(r.stderr).toContain("前方一致しなかったテスト: tests/invoices/list.e2e.ts › 請求を開く");
    // 新側の結果では、現行の結果が suite.dir に一致した後なので、suite.dir の綴りを見直し先に挙げない
    expect(r.stderr).not.toContain("suite.dir の綴り");
  });

  test("target new で選ばれたテストが 1 件も無い結果は、0 件として exit 2", () => {
    const fs = convergedFs();
    fs.put(
      `${NEW_DIR}/suite-report.json`,
      report(
        "new",
        ours.map((r) => ({ ...r, selected: false })),
      ),
    );
    const r = run(fs);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("target new で選ばれたテストが 1 件も無い");
  });

  test("suite.dir が › を含んでも、テストの名前（titlePath）の側では前方一致させない", () => {
    const fs = convergedFs();
    fs.put(
      `${SLUG_DIR}/metadata.json`,
      suiteMetadata({ suite: { ...suiteMetadata().suite, dir: "tests/orders › x" } }),
    );
    // 鍵（file › titlePath）は "tests/orders › x/a" で、suite.dir の "tests/orders › x/" に前方一致してしまう形
    const odd = (targetId: string) =>
      report(targetId, [{ file: "tests/orders", title: "x/a", status: "passed" }]);
    fs.put(`${SLUG_DIR}/suite-report.json`, odd("current"));
    fs.put(`${NEW_DIR}/suite-report.json`, odd("new"));
    const r = run(fs);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("の下のテストが 0 件");
  });

  // 項目 5（Issue #995）: 強度の確認と同じく、同じテストの結果が 2 つある結果は読まない
  test("同じテストの結果が 2 つある結果（--repeat-each・複数の agent）は、どちらかを採らずに exit 2", () => {
    const fs = convergedFs();
    fs.put(`${NEW_DIR}/suite-report.json`, report("new", [...ours, ours[0]]));
    const r = run(fs);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("同じテストの結果が 2 つある");
  });
});

// 項目 4（Issue #995）: 操作中のエラーの比較の結果を、記録を採った新側のバージョン（compare --tree）と突き合わせる
describe("操作中のエラーの比較のバージョン", () => {
  test.each([
    ["new.tree と違う", { ...comparedOk(), tree: "1".repeat(40) }],
    ["無い（compare --tree を渡す前の記録）", { ...comparedOk(), tree: undefined }],
  ])("比較の結果の tree が %s なら、古い記録として採り直す", (_name, runtimeErrors) => {
    const fs = withVerify({ runtime_errors: runtimeErrors });
    expect(kinds(run(fs))).toEqual([["remeasure", "runtime_errors"]]);
  });

  test("古いバージョンの比較に要対応の署名があっても、差し戻さずに採り直しだけを挙げる", () => {
    const stale = {
      ...comparedOk(),
      tree: "1".repeat(40),
      new_signatures: [{ test: LIST, kind: "pageerror", text: "x", classification: "要対応" }],
    };
    expect(kinds(run(withVerify({ runtime_errors: stale })))).toEqual([
      ["remeasure", "runtime_errors"],
    ]);
  });
});

const withUnmeasured = (unmeasured: unknown) => {
  const fs = convergedFs();
  fs.put(`${SLUG_DIR}/metadata.json`, suiteMetadata({ unmeasured }));
  return fs;
};

const entry = (over: Record<string, unknown> = {}) => ({
  item: "PATCH /api/orders/:id の要求単位",
  reason: "失敗時に巻き戻す範囲を観測できなかった",
  endpoint: "PATCH /api/orders/:id",
  disposition: "blocking",
  approved_by: null,
  approved_at: null,
  ...over,
});

const accepted = (over: Record<string, unknown> = {}) =>
  entry({
    disposition: "accepted",
    approved_by: "owner",
    approved_at: "2026-11-11T03:00:00Z",
    ...over,
  });

const declared = (...entries: unknown[]) => ({ declared: true, entries, reason: null });

describe("未測定の宣言（metadata.json の unmeasured）", () => {
  test.each([
    ["キーごと無い（宣言の導入前の成果物）", undefined],
    ["declared: false と理由", { declared: false, entries: [], reason: "API を持たない機能" }],
    ["declared: true で entries が空", declared()],
    [
      "declared: false なら entries の blocking を読まない",
      { declared: false, entries: [entry()], reason: "API を持たない機能" },
    ],
    ["承認の記録がある accepted だけ", declared(accepted())],
  ])("%s なら収束する", (_name, unmeasured) => {
    const fs = unmeasured === undefined ? convergedFs() : withUnmeasured(unmeasured);
    const r = run(fs);
    expect(r.code).toBe(0);
    expect(r.result?.converged).toBe(true);
  });

  test("キーごと無いときは、判定しなかったことと理由を checks に残す", () => {
    const r = run(convergedFs());
    const checks = r.result?.checks ?? {};
    expect(checks.unmeasured?.judged).toBe(false);
    expect(String(checks.unmeasured?.reason)).toContain("キーごと持たない");
  });

  test("blocking が 1 件でも残れば、やり直しとして exit 1 になり、1 件目と件数を checks に残す", () => {
    const r = run(withUnmeasured(declared(accepted({ item: "別の口" }), entry())));
    expect(r.code).toBe(1);
    expect(kinds(r)).toEqual([["remeasure", "unmeasured"]]);
    const checks = r.result?.checks ?? {};
    expect(checks.unmeasured).toMatchObject({ judged: true, entries: 2, blocking: 1 });
  });

  test("--write は、blocking があるとき converged: false を書く", () => {
    const fs = withUnmeasured(declared(entry()));
    expect(run(fs, [...ARGS, "--write"]).code).toBe(1);
    expect(fs.json<{ converged: boolean }>(VERIFY).converged).toBe(false);
  });

  test.each([
    ["disposition が語彙の外", entry({ disposition: "later" })],
    ["disposition が無い", entry({ disposition: undefined })],
    ["disposition が文字列でない", entry({ disposition: true })],
    ["item が空", accepted({ item: "  " })],
    ["item が文字列でない", accepted({ item: 3 })],
    ["reason が空", accepted({ reason: "" })],
  ])("%s の宣言は blocking として数え、やり直しにする", (_name, e) => {
    const r = run(withUnmeasured(declared(e)));
    expect(r.code).toBe(1);
    expect(kinds(r)).toEqual([["remeasure", "unmeasured"]]);
  });

  test("item が重複した宣言は、先勝ちにせず blocking として数える", () => {
    const r = run(withUnmeasured(declared(accepted(), accepted())));
    expect(r.code).toBe(1);
    expect(kinds(r)).toEqual([["remeasure", "unmeasured"]]);
  });

  test.each([
    ["approved_by が null", accepted({ approved_by: null })],
    ["approved_at が空", accepted({ approved_at: "" })],
    ["承認の日時が雛形の値のまま", accepted({ approved_at: "<承認日時（ISO 8601）>" })],
  ])("accepted でも %s なら、承認待ちとして exit 1", (_name, e) => {
    const r = run(withUnmeasured(declared(e)));
    expect(r.code).toBe(1);
    expect(kinds(r)).toEqual([["approval", "unmeasured"]]);
  });

  test.each([
    ["unmeasured が配列", []],
    ["unmeasured が文字列", "none"],
    ["unmeasured が null", null],
    ["declared が無い", { entries: [] }],
    ["declared が文字列", { declared: "true", entries: [] }],
    ["declared: false に reason が無い", { declared: false, entries: [] }],
    ["declared: false の reason が空白", { declared: false, reason: "  " }],
    ["entries が無い", { declared: true }],
    ["entries が配列でない", { declared: true, entries: {} }],
    ["entries の要素がオブジェクトでない", declared("x")],
    ["entries の要素が null", declared(null)],
  ])("%s なら判定できず exit 2", (_name, unmeasured) => {
    const r = run(withUnmeasured(unmeasured));
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("unmeasured");
  });

  test("同梱の雛形の unmeasured をそのまま使っても収束を止めない（宣言する未測定が無い状態）", () => {
    const template = parseJsonAs<{ unmeasured: unknown }>(readFileSync(METADATA_TEMPLATE, "utf8"));
    const r = run(withUnmeasured(template.unmeasured));
    expect(r.code).toBe(0);
  });
});

/** 画面を持たない機能の記録。横のはみ出しの宣言・測定、デザインの点検、人による確認、性能の未検証を持たない。 */
function noScreenFs(mode: "api-resource" | "batch") {
  const fs = convergedFs();
  fs.put(`${SLUG_DIR}/metadata.json`, suiteMetadata({ mode, capture_conditions: undefined }));
  fs.remove(`${NEW_DIR}/overflow.json`);
  fs.put(
    VERIFY,
    verifyMetadata({
      design_review: undefined,
      human_review: undefined,
      unverified: [],
      approvals: [],
    }),
  );
  return fs;
}

describe("画面を持たない機能（api-resource・batch）", () => {
  test.each(["api-resource", "batch"] as const)(
    "%s は、横のはみ出し・デザインの点検・人による確認・性能が無くても収束し、applicable: false を出す",
    (mode) => {
      const r = run(noScreenFs(mode));
      expect(r.code).toBe(0);
      for (const key of ["overflow", "design_review", "human_review", "performance"])
        expect(r.result?.checks[key]).toEqual({ judged: false, applicable: false });
    },
  );

  test("api-resource でも、新側でスイートのテストが失敗すれば差し戻す（応答の照合はスイートの中で行う）", () => {
    const fs = noScreenFs("api-resource");
    fs.put(
      `${NEW_DIR}/suite-report.json`,
      report("new", [
        { file: "tests/orders/list.e2e.ts", title: "一覧を開く", status: "failed" },
        { file: "tests/orders/list.e2e.ts", title: "編集する", status: "passed" },
      ]),
    );
    const r = run(fs);
    expect(r.code).toBe(1);
    expect(kinds(r)).toContainEqual(["send-back", "suite"]);
  });

  test("api-resource でも、操作中のエラーの記録が無ければ未検証の一覧に求める", () => {
    const fs = noScreenFs("api-resource");
    fs.put(
      `${SLUG_DIR}/metadata.json`,
      suiteMetadata({
        mode: "api-resource",
        capture_conditions: undefined,
        runtime_errors: { declared: false, reason: "記録しない" },
      }),
    );
    fs.put(
      VERIFY,
      verifyMetadata({
        runtime_errors: undefined,
        design_review: undefined,
        human_review: undefined,
        unverified: [],
        approvals: [],
      }),
    );
    const r = run(fs);
    expect(r.code).toBe(1);
    expect(kinds(r)).toContainEqual(["remeasure", "unverified"]);
  });

  test("feature では、capture_conditions が無ければ判定しない（exit 2）", () => {
    const fs = convergedFs();
    fs.put(`${SLUG_DIR}/metadata.json`, suiteMetadata({ capture_conditions: undefined }));
    expect(run(fs).code).toBe(2);
  });
});

describe("前提の欠落（exit 2）", () => {
  test.each([
    ["style_policy が reproduce", { style_policy: "reproduce" }],
    ["mode が語彙の外", { mode: "page" }],
    ["mode が無い", { mode: undefined }],
    [
      "api-resource で style_policy が reproduce",
      { mode: "api-resource", style_policy: "reproduce" },
    ],
    ["batch で slug がディレクトリと違う", { mode: "batch", slug: "other" }],
    ["api-resource で slug が無い", { mode: "api-resource", slug: undefined }],
    ["runner が playwright", { suite: { runner: "playwright", current_green: true } }],
    ["現行が green でない", { suite: { runner: "e2e", current_green: false } }],
    ["強度を確かめていない", { strength: { validated: false } }],
    ["slug がディレクトリと違う", { slug: "other" }],
    ["runtime_errors が無い", { runtime_errors: undefined }],
    ["declared: false に理由が無い", { runtime_errors: { declared: false } }],
  ])("metadata.json の %s", (_name, over) => {
    const fs = convergedFs();
    fs.put(`${SLUG_DIR}/metadata.json`, suiteMetadata(over));
    expect(run(fs).code).toBe(2);
  });

  test.each([
    ["metadata.json", `${SLUG_DIR}/metadata.json`],
    ["strength-plan.json", `${SLUG_DIR}/strength-plan.json`],
    ["strength-report.json", `${SLUG_DIR}/strength-report.json`],
    ["replace-metadata.json", `${NEW_DIR}/replace-metadata.json`],
    ["verify-metadata.json", VERIFY],
    ["現行の結果", `${SLUG_DIR}/suite-report.json`],
    ["新側の結果", `${NEW_DIR}/suite-report.json`],
  ])("%s が無い", (_name, path) => {
    const fs = convergedFs();
    fs.remove(path);
    expect(run(fs).code).toBe(2);
  });

  test("strength.validated が true でも、強度の結果で故障が緑のままなら、判定し直して exit 2", () => {
    const fs = convergedFs();
    fs.put(`${SLUG_DIR}/strength-report.json`, strengthReport("passed"));
    const r = run(fs);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("強度の確認が通らない");
  });

  test("強度の計画の slug が機能と違えば exit 2", () => {
    const fs = convergedFs();
    fs.put(`${SLUG_DIR}/strength-plan.json`, { ...strengthPlan(), slug: "other" });
    expect(run(fs).code).toBe(2);
  });

  // 記録を識別する鍵ごとに、別の値・欠落・型の誤りを置く。どれも一致しないものとして止まる
  const green = () => ({
    slug: "orders",
    suite: { new_green: true },
    new: { target: "stg", commit: COMMIT, tree: TREE, dirty: false },
  });
  test.each([
    [
      "slug が別の値",
      (g: ReturnType<typeof green>) => ({ ...g, slug: "invoices" }),
      "replace-metadata.json の slug（",
    ],
    [
      "slug が無い",
      ({ slug: _s, ...g }: ReturnType<typeof green>) => g,
      "replace-metadata.json の slug（",
    ],
    [
      "slug が文字列でない",
      (g: ReturnType<typeof green>) => ({ ...g, slug: 1 }),
      "replace-metadata.json の slug（",
    ],
    [
      "new.target が別の値",
      (g: ReturnType<typeof green>) => ({ ...g, new: { ...g.new, target: "prod" } }),
      "replace-metadata.json の new.target（",
    ],
    [
      "new.target が無い",
      (g: ReturnType<typeof green>) => ({
        ...g,
        new: { commit: COMMIT, tree: TREE, dirty: false },
      }),
      "replace-metadata.json の new.target（",
    ],
    [
      "new.target が文字列でない",
      (g: ReturnType<typeof green>) => ({ ...g, new: { ...g.new, target: null } }),
      "replace-metadata.json の new.target（",
    ],
    [
      "new.tree が別の値",
      (g: ReturnType<typeof green>) => ({ ...g, new: { ...g.new, tree: "old" } }),
      "replace-metadata.json の new.tree（",
    ],
    [
      "new.tree が無い（new.commit は同じ古い記録）",
      (g: ReturnType<typeof green>) => ({
        ...g,
        new: { target: "stg", commit: COMMIT, dirty: false },
      }),
      "もう一度 parity-replace で green を記録し直す",
    ],
    [
      "new.tree が文字列でない",
      (g: ReturnType<typeof green>) => ({ ...g, new: { ...g.new, tree: 1 } }),
      "replace-metadata.json の new.tree（",
    ],
    [
      "new.dirty が true",
      (g: ReturnType<typeof green>) => ({ ...g, new: { ...g.new, dirty: true } }),
      "new.dirty が false でない",
    ],
    [
      "new.dirty が無い",
      (g: ReturnType<typeof green>) => ({
        ...g,
        new: { target: "stg", commit: COMMIT, tree: TREE },
      }),
      "new.dirty が false でない",
    ],
    [
      "new.dirty が真偽値でない",
      (g: ReturnType<typeof green>) => ({ ...g, new: { ...g.new, dirty: "false" } }),
      "new.dirty が false でない",
    ],
  ])(
    "parity-replace が green にした記録の %s なら、前提の欠落として exit 2",
    (_name, edit, message) => {
      const fs = convergedFs();
      fs.put(`${NEW_DIR}/replace-metadata.json`, edit(green()));
      const r = run(fs);
      expect(r.code).toBe(2);
      expect(r.stderr).toContain(message);
    },
  );

  test("別の機能の記録が dirty: true でも、dirty より先に鍵の違いを示す", () => {
    const fs = convergedFs();
    fs.put(`${NEW_DIR}/replace-metadata.json`, {
      ...green(),
      slug: "invoices",
      new: { ...green().new, dirty: true },
    });
    const r = run(fs);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("replace-metadata.json の slug（");
    expect(r.stderr).not.toContain("new.dirty");
  });

  test("すべての記録の tree が none でも、verify-metadata.json の new.tree が none なら前提の欠落として exit 2", () => {
    // none どうしの比較は常に一致するので、この検査が無いと、どの記録も同じバージョンとして通って収束する
    const fs = withVerify({
      new: { commit: "none", tree: "none", dirty: false },
      suite: { tree: "none", report: `${NEW_DIR}/suite-report.json` },
      design_review: { ...verifyMetadata().design_review, tree: "none" },
      human_review: { ...verifyMetadata().human_review, tree: "none" },
    });
    fs.put(`${NEW_DIR}/overflow.json`, overflowRecords({ commit: "none" }));
    fs.put(`${NEW_DIR}/replace-metadata.json`, {
      ...green(),
      new: { target: "stg", commit: "none", tree: "none", dirty: false },
    });
    const r = run(fs);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("new.tree が none");
  });

  test("記録を commit して new.commit が進んでも、new.tree が同じなら収束する", () => {
    // 記録と新側を同じリポジトリに置く構成。記録の commit で HEAD は進むが、.replace/ を除いたツリーは変わらない
    const fs = withVerify({ new: { commit: "f".repeat(40), tree: TREE, dirty: false } });
    const r = run(fs);
    expect(r.code).toBe(0);
  });

  test("new.commit が同じでも、new.tree が green の記録と違えば前提の欠落として exit 2", () => {
    const fs = withVerify({ new: { commit: COMMIT, tree: "f".repeat(40), dirty: false } });
    const r = run(fs);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("replace-metadata.json の new.tree（");
  });

  test("parity-replace の新側の green が無ければ exit 2", () => {
    const fs = convergedFs();
    fs.put(`${NEW_DIR}/replace-metadata.json`, { suite: { new_green: false } });
    expect(run(fs).code).toBe(2);
  });

  test("verify-metadata.json の target が違えば exit 2", () => {
    expect(run(withVerify({ target: "prod" })).code).toBe(2);
  });

  test("new.tree が無ければ exit 2", () => {
    expect(run(withVerify({ new: {} })).code).toBe(2);
  });

  test("verify-metadata.json に new.commit だけがあり new.tree が無い古い記録は、もう一度測るとして exit 2", () => {
    const r = run(withVerify({ new: { commit: COMMIT, dirty: false } }));
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("verify-metadata.json の new.tree が無い");
    expect(r.stderr).toContain("もう一度測る");
  });

  // verify の側の作業ツリーの状態。replace-metadata.json の new.dirty と同じく、false のときだけ通す
  test.each([
    ["true", { commit: COMMIT, tree: TREE, dirty: true }],
    ["無い", { commit: COMMIT, tree: TREE }],
    ["文字列", { commit: COMMIT, tree: TREE, dirty: "false" }],
    ["null", { commit: COMMIT, tree: TREE, dirty: null }],
  ])("verify-metadata.json の new.dirty が %s なら、前提の欠落として exit 2", (_name, head) => {
    const r = run(withVerify({ new: head }));
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("verify-metadata.json の new.dirty が false でない");
  });

  test("verify-metadata.json の new.dirty が true でも、green の記録の鍵の違いを先に示す", () => {
    // 鍵の違いは commit しても直らないので、commit を促す dirty の理由より先に示す
    const fs = withVerify({ new: { commit: COMMIT, tree: TREE, dirty: true } });
    fs.put(`${NEW_DIR}/replace-metadata.json`, { ...green(), slug: "invoices" });
    const r = run(fs);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("replace-metadata.json の slug（");
    expect(r.stderr).not.toContain("verify-metadata.json の new.dirty");
  });

  test("verify-metadata.json の new.dirty の理由は、commit してやり直すだけでは止まることを示す", () => {
    const r = run(withVerify({ new: { commit: COMMIT, tree: TREE, dirty: true } }));
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("pathspec");
    expect(r.stderr).toContain("parity-replace で green を記録し直して");
  });

  test("verify-metadata.json の new.dirty が false なら、dirty では止まらず収束する", () => {
    const r = run(withVerify({ new: { commit: COMMIT, tree: TREE, dirty: false } }));
    expect(r.code).toBe(0);
    expect(r.stderr).not.toContain("new.dirty");
  });

  test("--target の形が誤っていれば exit 2", () => {
    expect(run(convergedFs(), ["--slug-dir", SLUG_DIR, "--target", "../x"]).code).toBe(2);
  });

  test("判定できないとき --write は、前の converged: true を false に書き換える", () => {
    const fs = convergedFs();
    fs.put(VERIFY, verifyMetadata({ converged: true }));
    fs.remove(`${NEW_DIR}/suite-report.json`);
    expect(run(fs, [...ARGS, "--write"]).code).toBe(2);
    expect(fs.json<{ converged: boolean }>(VERIFY).converged).toBe(false);
  });
});

const METADATA_TEMPLATE = join(
  import.meta.dirname,
  "../../../skills/spec-parity/assets/metadata-template.json",
);

const TEMPLATE = join(
  import.meta.dirname,
  "../../../skills/spec-parity/assets/verify-metadata-template.json",
);

describe("同梱の雛形をそのまま使った記録", () => {
  test("verify-metadata の雛形の値のままでは収束しない（new.tree が雛形の値なので exit 2）", () => {
    const fs = convergedFs();
    fs.put(VERIFY, readFileSync(TEMPLATE, "utf8"));
    expect(run(fs).code).toBe(2);
  });

  test("new.tree を埋めても、new.dirty が雛形の値のままなら exit 2", () => {
    const fs = convergedFs();
    const doc = parseJsonAs<{ new: Record<string, unknown> }>(readFileSync(TEMPLATE, "utf8"));
    fs.put(VERIFY, {
      ...doc,
      slug: "orders",
      target: "stg",
      new: { ...doc.new, commit: COMMIT, tree: TREE },
    });
    const r = run(fs);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("verify-metadata.json の new.dirty が false でない");
  });

  test("new.tree と new.dirty だけを埋め、ほかを雛形の値のまま残すと、承認とやり直しを理由に exit 1", () => {
    const fs = convergedFs();
    const doc = parseJsonAs<Record<string, unknown>>(readFileSync(TEMPLATE, "utf8"));
    fs.put(VERIFY, {
      ...doc,
      slug: "orders",
      target: "stg",
      new: { commit: COMMIT, tree: TREE, dirty: false },
      suite: { tree: TREE },
    });
    const r = run(fs);
    expect(r.code).toBe(1);
    const checks = new Set(kinds(r).map(([, check]) => check));
    // 雛形の unverified の理由（<...>）は書いていないものとして扱い、性能の基準が無いので performance を求める
    expect(checks).toEqual(
      new Set(["runtime_errors", "design_review", "human_review", "unverified"]),
    );
  });
});
