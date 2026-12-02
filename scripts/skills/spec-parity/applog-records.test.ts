// applog-records.mjs が、e2e の結果の JSON の appLog から操作中のエラーの記録を作ることのテスト（Issue #1207）。
// appLog の行の形は、@e2e-dev/web 0.16.1 と e2e 0.24.0 が書くものに合わせた（#1161 の検証で採った report.json）。

import { describe, expect, test } from "vitest";
import {
  APP_LOG_LIMIT,
  buildRecords,
  main,
  supportsAppLog,
} from "../../../skills/spec-parity/scripts/applog-records.mjs";
import { parseJsonAs } from "../../lib/parse-as.ts";
import { Fs } from "./verify-fixture.ts";

type Line = { source: string; level: string; text: string; step?: number };
type Result = {
  file: string;
  titlePath: string[];
  targetId: string;
  selected: boolean;
  status: string;
  serialGroupId: string | null;
  testId?: string;
  repeat?: number;
  attempts: unknown;
};

const ORIGIN = "http://127.0.0.1:8787";
const steps = (...locs: (string | null)[]) =>
  locs.map((l, index) => ({
    index,
    ...(l === null ? {} : { screen: { location: `${ORIGIN}${l}` } }),
  }));

const result = (title: string, attempts: unknown, over: Partial<Result> = {}): Result => ({
  file: "tests/r/a.e2e.ts",
  titlePath: [title],
  targetId: "current",
  selected: true,
  status: "passed",
  serialGroupId: null,
  attempts,
  ...over,
});

const reportOf = (results: Result[], run: Record<string, unknown> = {}) => ({
  schemaVersion: "report-1",
  run: { runner: { name: "e2e", version: "0.24.0" }, serialGroups: [], results, ...run },
});

const CTX = { side: "current" as const, slug: "r", target: null, run: 1, where: "report.json" };

type Doc = { test: string; status: string; retry: number; events: Record<string, unknown>[] };
type Built = {
  records: { test: string; doc: Doc }[];
  incomplete: { test: string; reason: string }[];
};
const build = (report: unknown) => parseJsonAs<Built>(JSON.stringify(buildRecords(report, CTX)));
const eventsOf = (lines: Line[], s: unknown[] = steps("/")) =>
  build(reportOf([result("t", [{ index: 0, steps: s, appLog: lines }])])).records[0].doc.events;

describe("appLog の行を記録のイベントにする", () => {
  test("console の error は出した場所を除き、warning と info は記録しない", () => {
    expect(
      eventsOf([
        { source: "console", level: "error", text: `失敗 42 (at ${ORIGIN}/a.js:3)`, step: 0 },
        { source: "console", level: "warning", text: "注意", step: 0 },
        { source: "console", level: "info", text: "情報", step: 0 },
      ]),
    ).toEqual([{ page: `${ORIGIN}/`, kind: "console-error", text: "失敗 42" }]);
  });

  test("切られた console の行は、閉じ括弧が無くても出した場所を除く", () => {
    const head = "x".repeat(250);
    const text = `${head} (at ${ORIGIN}/${"p".repeat(60)}`.slice(0, 298) + "…";
    expect(eventsOf([{ source: "console", level: "error", text, step: 0 }])[0].text).toBe(head);
  });

  test("捕まえていない例外は、スタックの 1 行を除いて pageerror にする", () => {
    expect(
      eventsOf([
        { source: "error", level: "error", text: `TypeError: x at load (${ORIGIN}/a.js:1:2)` },
        { source: "error", level: "error", text: `Error: y at ${ORIGIN}/b.js:4:5` },
        {
          source: "error",
          level: "error",
          text: `Error: failed at step (2) at run (${ORIGIN}/c.js:7:8)`,
        },
      ]).map((e) => [e.kind, e.text]),
    ).toEqual([
      ["pageerror", "TypeError: x"],
      ["pageerror", "Error: y"],
      ["pageerror", "Error: failed at step (2)"],
    ]);
  });

  test("network の行は、状態コードがあれば http-error、無ければ requestfailed にする", () => {
    expect(
      eventsOf([
        { source: "network", level: "warning", text: `GET ${ORIGIN}/x.json 404 Not Found` },
        { source: "network", level: "error", text: `POST ${ORIGIN}/api 500` },
        { source: "network", level: "error", text: `GET ${ORIGIN}/y net::ERR_CONNECTION_REFUSED` },
      ]),
    ).toEqual([
      {
        page: `${ORIGIN}/`,
        kind: "http-error",
        text: "Not Found",
        method: "GET",
        url: `${ORIGIN}/x.json`,
        status: 404,
      },
      {
        page: `${ORIGIN}/`,
        kind: "http-error",
        text: "",
        method: "POST",
        url: `${ORIGIN}/api`,
        status: 500,
      },
      {
        page: `${ORIGIN}/`,
        kind: "requestfailed",
        text: "net::ERR_CONNECTION_REFUSED",
        method: "GET",
        url: `${ORIGIN}/y`,
      },
    ]);
  });

  test("system の行は記録しない", () => {
    expect(eventsOf([{ source: "system", level: "error", text: "crash" }])).toEqual([]);
  });
});

describe("page をステップの画面から決める", () => {
  const at = (step: number | undefined, s: unknown[]) =>
    eventsOf(
      [{ source: "console", level: "error", text: "e", ...(step === undefined ? {} : { step }) }],
      s,
    )[0].page;

  test.each([
    { label: "画面のあるステップ", step: 1, s: steps("/a", "/b"), page: "/b" },
    {
      label: "画面の無いステップは、前で最も近い画面",
      step: 2,
      s: steps("/a", "/b", null),
      page: "/b",
    },
    { label: "前に画面が無ければ、後で最も近い画面", step: 0, s: steps(null, "/b"), page: "/b" },
    {
      label: "ステップの番号が無い行は、最初の画面",
      step: undefined,
      s: steps("/a", "/b"),
      page: "/a",
    },
  ])("$label", ({ step, s, page }) => {
    expect(at(step, s)).toBe(`${ORIGIN}${page}`);
  });

  test("どのステップにも画面が無ければ空にする", () => {
    expect(at(0, steps(null))).toBe("");
  });

  test("steps が番号の順に並んでいなくても、番号で決める", () => {
    expect(at(1, [...steps("/a", "/b")].reverse())).toBe(`${ORIGIN}/b`);
  });
});

describe("テストの記録", () => {
  test("appLog の無い試行（ページを開かないテストなど）は、空の記録を書く", () => {
    const { records, incomplete } = build(reportOf([result("API", [{ index: 0, steps: [] }])]));
    expect(incomplete).toEqual([]);
    expect(records[0].doc).toMatchObject({
      test: "tests/r/a.e2e.ts › API",
      status: "passed",
      events: [],
    });
  });

  test("リトライの試行の行も足し、retry に試行の回数から 1 を引いた値を書く", () => {
    const line = (t: string): Line => ({ source: "console", level: "error", text: t, step: 0 });
    const { records } = build(
      reportOf([
        result(
          "t",
          [
            { index: 0, steps: steps("/"), appLog: [line("1 回目")] },
            { index: 1, steps: steps("/"), appLog: [line("2 回目")] },
          ],
          { status: "flaky" },
        ),
      ]),
    );
    expect(records[0].doc.status).toBe("passed");
    expect(records[0].doc.retry).toBe(1);
    expect(records[0].doc.events.map((e) => e.text)).toEqual(["1 回目", "2 回目"]);
  });

  test("直列のグループのテストは、グループの試行からこのテストの分だけを読む", () => {
    const member = (testId: string, text: string) => ({
      testId,
      steps: steps("/"),
      appLog: [{ source: "console", level: "error", text, step: 0 }],
    });
    const { records } = build(
      reportOf([result("t", [], { serialGroupId: "g1", testId: "T1" })], {
        serialGroups: [
          { id: "g1", attempts: [{ members: [member("T1", "自分"), member("T2", "別")] }] },
        ],
      }),
    );
    expect(records[0].doc.events.map((e) => e.text)).toEqual(["自分"]);
  });

  test("e2e の状態を runtime-errors.mjs の語彙に読み替える", () => {
    const statuses = ["passed", "flaky", "failed", "timed-out", "skipped", "interrupted"];
    const { records } = build(
      reportOf(statuses.map((s) => result(s, [{ index: 0 }], { status: s }))),
    );
    expect(records.map((r) => r.doc.status)).toEqual([
      "passed",
      "passed",
      "failed",
      "timedOut",
      "skipped",
      "interrupted",
    ]);
  });
});

describe("判定できないテストは記録を書かない", () => {
  const loud = (n: number): Line[] =>
    Array.from({ length: n }, (_, i) => ({
      source: "console",
      level: i % 2 ? "warning" : "error",
      text: `e${i}`,
    }));

  test(`エラーと警告の行が ${APP_LOG_LIMIT} 行に達したテストは書かない`, () => {
    const { records, incomplete } = build(
      reportOf([
        result("多い", [{ index: 0, appLog: loud(APP_LOG_LIMIT) }]),
        result("少ない", [{ index: 0, appLog: loud(APP_LOG_LIMIT - 1) }]),
      ]),
    );
    expect(incomplete.map((i) => i.test)).toEqual(["tests/r/a.e2e.ts › 多い"]);
    expect(records.map((r) => r.test)).toEqual(["tests/r/a.e2e.ts › 少ない"]);
  });

  test("info の行は上限に数えない", () => {
    const info: Line[] = Array.from({ length: 100 }, () => ({
      source: "console",
      level: "info",
      text: "i",
    }));
    const { incomplete } = build(
      reportOf([result("t", [{ index: 0, appLog: [...loud(APP_LOG_LIMIT - 1), ...info] }])]),
    );
    expect(incomplete).toEqual([]);
  });

  test("試行が 1 つも無いテストは書かない（スキップしたテストは空の記録を書く）", () => {
    const { records, incomplete } = build(
      reportOf(
        [
          result("無い", []),
          result("スキップ", [], { status: "skipped" }),
          result("直列", [], { serialGroupId: "g1", testId: "T1" }),
        ],
        { serialGroups: [{ id: "g1", attempts: [{ members: [] }] }] },
      ),
    );
    expect(incomplete.map((i) => i.test)).toEqual([
      "tests/r/a.e2e.ts › 無い",
      "tests/r/a.e2e.ts › 直列",
    ]);
    expect(records.map((r) => r.test)).toEqual(["tests/r/a.e2e.ts › スキップ"]);
  });

  test("リトライのどれかの試行が上限に達したテストは書かない", () => {
    const { incomplete } = build(
      reportOf([
        result("t", [{ index: 0, appLog: loud(APP_LOG_LIMIT) }, { index: 1 }], { status: "flaky" }),
      ]),
    );
    expect(incomplete).toHaveLength(1);
  });

  test("切られて状態コードか URL を読めない network の行があるテストは書かない", () => {
    const longUrl = `GET ${ORIGIN}/${"a".repeat(400)}`.slice(0, 298) + "…";
    const cutStatus = `GET ${ORIGIN}/${"b".repeat(400)}`.slice(0, 296) + " 40…";
    for (const text of [longUrl, cutStatus]) {
      const { incomplete } = build(
        reportOf([
          result("t", [{ index: 0, appLog: [{ source: "network", level: "error", text }] }]),
        ]),
      );
      expect(incomplete).toHaveLength(1);
    }
  });

  test.each([
    ["4xx と 5xx でない状態コード", `GET ${ORIGIN}/x 200 OK`],
    ["メソッドと URL だけ", `GET ${ORIGIN}/x`],
  ])("network の行を読めない（%s）テストは書かない", (_label, text) => {
    const { incomplete } = build(
      reportOf([
        result("t", [{ index: 0, appLog: [{ source: "network", level: "error", text }] }]),
      ]),
    );
    expect(incomplete).toHaveLength(1);
  });

  test("切られた console の行に出した場所が無ければ、そのまま記録する", () => {
    const text = `${"y".repeat(400)}`.slice(0, 298) + "…";
    expect(eventsOf([{ source: "console", level: "error", text, step: 0 }])[0].text).toBe(text);
  });

  test("切られても状態コードまで読める行は書く", () => {
    const text = `GET ${ORIGIN}/x 404 ${"N".repeat(400)}`.slice(0, 298) + "…";
    const events = eventsOf([{ source: "network", level: "warning", text }]);
    expect(events[0]).toMatchObject({ kind: "http-error", status: 404 });
  });

  test("スキップしたテストは、読めない行があっても空の記録を書く（runtime-errors.mjs は数えない）", () => {
    const { records, incomplete } = build(
      reportOf([result("t", [{ index: 0, appLog: loud(APP_LOG_LIMIT) }], { status: "skipped" })]),
    );
    expect(incomplete).toEqual([]);
    expect(records[0].doc.events).toEqual([]);
  });
});

describe("e2e のバージョン", () => {
  test.each([
    ["0.24.0", true],
    ["0.24.1", true],
    ["0.25.0-beta.1", true],
    ["1.0.0", true],
    ["0.23.9", false],
    ["0.9.0", false],
    [undefined, false],
    ["latest", false],
  ])("%s は appLog を出す: %s", (v, ok) => {
    expect(supportsAppLog(v)).toBe(ok);
  });
});

describe("CLI", () => {
  const REPORT = ".e2e/report.json";
  const run = (fs: Fs, args: string[]) => {
    const { io, out } = fs.io();
    const dirs: string[] = [];
    const code = main(["--report", REPORT, ...args], {
      ...io,
      mkdir: (p: string) => void dirs.push(p),
    });
    return { code, out, dirs };
  };
  const withReport = (report: unknown) => {
    const fs = new Fs();
    fs.put(REPORT, report);
    return fs;
  };
  const okReport = () =>
    reportOf([
      result("a", [{ index: 0, appLog: [{ source: "console", level: "error", text: "e" }] }]),
      result("b", [{ index: 0 }], { targetId: "new" }),
    ]);

  test("現行の記録を run-<回>/ に、テストごとに 1 ファイル書く", () => {
    const fs = withReport(okReport());
    const r = run(fs, ["--side", "current", "--slug", "r", "--run", "2"]);
    expect(r.code).toBe(0);
    expect(r.dirs).toEqual(["/repo/.replace/parity/r/runtime-errors/run-2"]);
    const written = [...fs.files.keys()].filter((k) => k.startsWith(".replace/"));
    expect(written).toHaveLength(1);
    expect(fs.json<Doc & { side: string; target: null; run: number }>(written[0])).toMatchObject({
      version: "1",
      side: "current",
      slug: "r",
      target: null,
      run: 2,
      test: "tests/r/a.e2e.ts › a",
    });
  });

  test("新側の記録は new/<target>/ の下に書く", () => {
    const fs = withReport(okReport());
    const r = run(fs, ["--side", "new", "--target", "stg", "--slug", "r", "--run", "1"]);
    expect(r.code).toBe(0);
    expect(r.dirs).toEqual(["/repo/.replace/parity/r/new/stg/runtime-errors/run-1"]);
  });

  test("判定できないテストがあれば、ほかのテストの記録を書いて exit 1", () => {
    const loud: Line[] = Array.from({ length: APP_LOG_LIMIT }, () => ({
      source: "console",
      level: "error",
      text: "e",
    }));
    const fs = withReport(
      reportOf([result("多い", [{ index: 0, appLog: loud }]), result("少ない", [{ index: 0 }])]),
    );
    const r = run(fs, ["--side", "current", "--slug", "r", "--run", "1"]);
    expect(r.code).toBe(1);
    expect(r.out.stderr).toContain("tests/r/a.e2e.ts › 多い");
    expect(parseJsonAs<{ written: number }>(r.out.stdout).written).toBe(1);
  });

  test("出力先が既にあれば、何も書かずに exit 2", () => {
    const fs = withReport(okReport());
    const { io } = fs.io();
    const code = main(["--report", REPORT, "--side", "current", "--slug", "r", "--run", "1"], {
      ...io,
      exists: () => true,
      mkdir: () => {
        throw new Error("作らない");
      },
    });
    expect(code).toBe(2);
    expect([...fs.files.keys()]).toEqual([REPORT]);
  });

  test.each([
    ["current に --target", ["--side", "current", "--target", "stg", "--slug", "r", "--run", "1"]],
    ["new に --target が無い", ["--side", "new", "--slug", "r", "--run", "1"]],
    ["--side が無い", ["--slug", "r", "--run", "1"]],
    ["slug に ..", ["--side", "current", "--slug", "..", "--run", "1"]],
    ["slug に区切り文字", ["--side", "current", "--slug", "a/b", "--run", "1"]],
    ["run が 0", ["--side", "current", "--slug", "r", "--run", "0"]],
    ["run が無い", ["--side", "current", "--slug", "r"]],
  ])("引数の誤り（%s）は exit 2", (_label, args) => {
    expect(run(withReport(okReport()), args).code).toBe(2);
  });

  test.each([
    [
      "古い e2e の結果",
      reportOf([result("a", [])], { runner: { name: "e2e", version: "0.23.1" } }),
    ],
    ["runner の無い結果", { schemaVersion: "report-1", run: { results: [result("a", [])] } }],
    ["e2e の結果でない", { run: {} }],
    ["選ばれたテストが無い", reportOf([result("a", [], { targetId: "new" })])],
    ["語彙の外の状態", reportOf([result("a", [], { status: "timedOut" })])],
    [
      "同じテストの結果が 2 つ（--repeat-each）",
      reportOf([result("a", [], { repeat: 0 }), result("a", [], { repeat: 1 })]),
    ],
    [
      "source が e2e の語彙の外",
      reportOf([result("a", [{ index: 0, appLog: [{ source: "x", level: "error", text: "e" }] }])]),
    ],
    ["直列のグループが無い", reportOf([result("a", [], { serialGroupId: "g9" })])],
    ["steps に index が無い", reportOf([result("a", [{ index: 0, steps: [{}] }])])],
    ["steps が配列でない", reportOf([result("a", [{ index: 0, steps: {} }])])],
    ["appLog が配列でない", reportOf([result("a", [{ index: 0, appLog: {} }])])],
    [
      "appLog の step が整数でない",
      reportOf([
        result("a", [
          { index: 0, appLog: [{ source: "console", level: "error", text: "e", step: 0.5 }] },
        ]),
      ]),
    ],
    ["attempts が配列でない", reportOf([result("a", {})])],
    ["attempts の要素がオブジェクトでない", reportOf([result("a", [null])])],
  ])("読めない入力（%s）は、何も書かずに exit 2", (_label, report) => {
    const fs = withReport(report);
    const r = run(fs, ["--side", "current", "--slug", "r", "--run", "1"]);
    expect(r.code).toBe(2);
    expect(r.dirs).toEqual([]);
    expect([...fs.files.keys()]).toEqual([REPORT]);
  });
});
