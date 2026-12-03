// replace-strategy の旧手順で閉じた機能の検査（procedure-staleness-check.mjs）の回帰テスト（Issue #505）。
//
// 手順に確かめる軸を足しても、既に閉じた機能へ当て直す工程が無いと、前の機能は古い手順のまま収束扱いで残る。
// 検査は「変更より前に作られた成果物を持つ機能」ごとに当て直しの判断の記録を要求する。
//
// 最新の改訂で作った成果物・追加日より後に作った成果物・判断済みの組み合わせが exit 0 になることも確かめる。
// これが無いと「常に落とす」実装と区別できない。

import { chmodSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, test, expect } from "vitest";
import {
  countRowLikeLines,
  pathState,
  readProcedureLedger,
  readRevisions,
} from "../../../skills/replace-strategy/scripts/procedure-staleness-check.mjs";
import { parseJsonAs } from "../../lib/parse-as.ts";
import { makeTempDir } from "../../lib/testing/test-tmpdir.ts";
import {
  failedOf,
  ledgerOf,
  ledger,
  workspace,
  meta,
  run,
  CHANGE_HEADER,
  RECORD_HEADER,
  REVISIONS,
  runFinishedAt,
} from "./procedure-staleness-check-helpers.ts";

test("改訂番号を持たない成果物は、スキルのすべての改訂について未判断として落とす", () => {
  const work = workspace({ artifacts: { order: meta({}) } });
  const r = run(work);
  expect(r.code).toBe(1);
  assert.exists(r.json);
  expect(r.json.ledger_exists).toBe(false);
  expect(r.json.unresolved.map((u) => [u.change, u.slug, u.state])).toEqual([
    ["parity-suite#1", "order", "未判断"],
    ["parity-suite#2", "order", "未判断"],
  ]);
});

test("誤検知しないことの確認: metadata.json の無い特性化中の slug は、中身があっても判定不能にしない", () => {
  // parity-suite は metadata.json を終盤で書くので、対応表・スペックだけがある形は特性化中の正常な状態。
  const work = workspace({
    artifacts: { order: meta({ procedure_revision: 2 }), draft: null },
  });
  writeFileSync(join(work, ".replace", "parity", "draft", "gaps.md"), "# gaps\n");
  const r = run(work);
  expect(r.code).toBe(0);
  assert.exists(r.json);
  expect(r.json.artifacts.map((a) => a.slug)).toEqual(["order"]);
});

// spec-parity の成果物（style_policy: free）は run.procedure_revision を持たない。改訂番号 0 として読むと、全改訂の未判断になる。
const SPEC_PARITY_META = {
  style_policy: "free",
  mode: "feature",
  suite: { runner: "e2e", current_green: true },
  strength: { validated: true },
};

test("style_policy: free の成果物は、スキルの改訂も台帳の観点も当てずに skipped に出す", () => {
  const work = workspace({
    ledger: ledger(["| PC-001 | 2026-09-20 | 軸 | 由来 | feature | #1 |"], []),
    artifacts: {
      order: meta({ procedure_revision: 1, finished_at: "2026-09-25T00:00:00Z" }),
      search: SPEC_PARITY_META,
    },
  });
  const r = run(work);
  expect(r.code).toBe(1);
  assert.exists(r.json);
  expect(r.json.unresolved.map((u) => [u.change, u.slug])).toEqual([["parity-suite#2", "order"]]);
  expect(r.json.skipped.map((u) => u.slug)).toEqual(["search"]);
  expect(r.json.undeterminable).toEqual([]);
  expect(r.json.artifacts.map((a) => a.slug)).toEqual(["order"]);
});

test("style_policy: free の成果物だけなら、数えた成果物が無いので exit 4 にする", () => {
  const r = run(workspace({ artifacts: { search: SPEC_PARITY_META } }));
  expect(r.code).toBe(4);
  assert.exists(r.json);
  expect(r.json.skipped.map((u) => u.slug)).toEqual(["search"]);
});

test("誤検知しないことの確認: style_policy: reproduce の成果物は、キーが無い成果物と同じく改訂を当てる", () => {
  const r = run(workspace({ artifacts: { order: { style_policy: "reproduce", ...meta({}) } } }));
  expect(r.code).toBe(1);
  assert.exists(r.json);
  expect(r.json.skipped).toEqual([]);
  expect(r.json.unresolved.map((u) => u.change)).toEqual(["parity-suite#1", "parity-suite#2"]);
});

test("語彙の外の style_policy と、置き場の slug と一致しない free の成果物は、外さずに判定不能に積む", () => {
  // 外さないので、改訂番号の無い成果物として未判断（exit 1）にもなる。exit 1 は exit 3 より先に決まる。
  const unknown = run(
    workspace({ artifacts: { search: { ...SPEC_PARITY_META, style_policy: "loose" } } }),
  );
  expect(unknown.code).toBe(1);
  assert.exists(unknown.json);
  expect(unknown.json.skipped).toEqual([]);
  expect(unknown.json.undeterminable.map((u) => u.reason).join("\n")).toContain("style_policy");
  const moved = run(workspace({ artifacts: { search: { ...SPEC_PARITY_META, slug: "order" } } }));
  expect(moved.code).toBe(1);
  assert.exists(moved.json);
  expect(moved.json.skipped).toEqual([]);
  expect(moved.json.undeterminable.map((u) => u.slug)).toContain("search");
});

test.each(["api-resource", "batch"])(
  "mode が %s の free の成果物も、spec-parity の成果物として skipped に出す",
  (mode) => {
    const r = run(workspace({ artifacts: { users: { ...SPEC_PARITY_META, mode } } }));
    assert.exists(r.json);
    expect(r.json.skipped.map((u) => u.slug)).toEqual(["users"]);
    expect(r.json.undeterminable).toEqual([]);
  },
);

test("mode が語彙の外の free の成果物は、外さずに判定不能に積む", () => {
  const r = run(workspace({ artifacts: { users: { ...SPEC_PARITY_META, mode: "page" } } }));
  assert.exists(r.json);
  expect(r.json.skipped).toEqual([]);
  expect(
    r.json.undeterminable
      .filter((u) => u.slug === "users")
      .map((u) => u.reason)
      .join("\n"),
  ).toContain("どれでもない");
});

test("成果物の改訂より新しい改訂だけが対象になり、affects に無い mode は対象にしない", () => {
  const work = workspace({
    artifacts: {
      order: meta({ procedure_revision: 1 }),
      export: meta({ procedure_revision: 1 }, "batch"),
    },
  });
  const r = run(work);
  expect(r.code).toBe(1);
  assert.exists(r.json);
  expect(r.json.unresolved.map((u) => [u.change, u.slug])).toEqual([["parity-suite#2", "order"]]);
});

test("誤検知しないことの確認: 最新の改訂で作った成果物と、特性化前の slug は対象にしない", () => {
  const work = workspace({
    artifacts: { order: meta({ procedure_revision: 2 }), draft: null },
  });
  const r = run(work);
  expect(r.code).toBe(0);
  assert.exists(r.json);
  expect(r.json.unresolved).toEqual([]);
  expect(r.json.artifacts.map((a) => a.slug)).toEqual(["order"]);
});

test("プロジェクト側で足した軸は、追加日以前（同じ日を含む）に作った成果物を対象にし、後のものは対象にしない", () => {
  const work = workspace({
    ledger: ledger(
      [
        "| PC-001 | 2026-09-10 | 入力の重複 | project-rule: docs/axes.md | feature | この変更の完了条件 |",
      ],
      [],
    ),
    artifacts: {
      before: meta({ procedure_revision: 2, finished_at: "2026-09-09T23:00:00Z" }),
      same: meta({ procedure_revision: 2, finished_at: "2026-09-10T12:00:00Z" }),
      after: meta({ procedure_revision: 2, finished_at: "2026-09-11T00:00:00Z" }),
    },
  });
  const r = run(work);
  expect(r.code).toBe(1);
  assert.exists(r.json);
  expect(r.json.unresolved.map((u) => [u.change, u.slug, u.placement])).toEqual([
    ["PC-001", "before", "この変更の完了条件"],
    ["PC-001", "same", "この変更の完了条件"],
  ]);
});

test("当て直し済み・当てないの記録で解決し、見直し中は未解決のまま残す", () => {
  const work = workspace({
    ledger: ledger(
      ["| PC-001 | 2026-09-20 | 入力の重複 | kaizen: .kaizen/a.md | * | #12 |"],
      [
        "| R-001 | PC-001 | order | 当て直し済み | 2026-09-21 | PR #13 |",
        "| R-002 | PC-001 | export | 当てない | 2026-09-21 | 入力欄を持たない |",
        "| R-003 | PC-001 | user | 見直し中 | 2026-09-21 | #14 |",
      ],
    ),
    artifacts: {
      order: meta({ procedure_revision: 2 }),
      export: meta({ procedure_revision: 2 }, "batch"),
      user: meta({ procedure_revision: 2 }),
    },
  });
  const r = run(work);
  expect(r.code).toBe(1);
  assert.exists(r.json);
  expect(r.json.unresolved.map((u) => [u.slug, u.state, u.record])).toEqual([
    ["user", "見直し中", "R-003"],
  ]);
  expect(r.json.resolved.map((u) => [u.slug, u.state])).toEqual([
    ["export", "当てない"],
    ["order", "当て直し済み"],
  ]);
});

test("同じ組み合わせの記録は後の行を現在の判断として読む", () => {
  const rows = [
    "| R-001 | parity-suite#2 | order | 見直し中 | 2026-09-21 | #14 |",
    "| R-002 | parity-suite#2 | order | 当て直し済み | 2026-09-22 | PR #15 |",
  ];
  const settled = run(
    workspace({ ledger: ledger([], rows), artifacts: { order: meta({ procedure_revision: 1 }) } }),
  );
  expect(settled.code).toBe(0);
  const reopened = run(
    workspace({
      ledger: ledger([], [...rows].reverse()),
      artifacts: { order: meta({ procedure_revision: 1 }) },
    }),
  );
  expect(reopened.code).toBe(1);
  assert.exists(reopened.json);
  expect(reopened.json.unresolved[0].state).toBe("見直し中");
});

test("対象でない組み合わせへの記録は落とさず stray として見せる", () => {
  const work = workspace({
    ledger: ledger([], ["| R-001 | parity-suite#2 | ordre | 当てない | 2026-09-21 | 綴り違い |"]),
    artifacts: { order: meta({ procedure_revision: 2 }) },
  });
  const r = run(work);
  expect(r.code).toBe(0);
  assert.exists(r.json);
  expect(r.json.stray).toEqual([{ record: "R-001", change: "parity-suite#2", slug: "ordre" }]);
});

// 台帳の本文と、エラーに含まれるはずの文言の組。
const BROKEN_LEDGERS = [
  ["# 台帳\n\n" + CHANGE_HEADER, "表が無い"],
  [ledger(["| PC-001 | 2026-09-20 | 軸 | 由来 | feature |  |"], []), "見直しの置き場"],
  [ledger(["| PC-001 | 2026-02-30 | 軸 | 由来 | feature | #1 |"], []), "追加日"],
  [ledger(["| PC-001 | 2026-09-20 | 軸 | 由来 | screen | #1 |"], []), "対象の種類"],
  [ledger(["| PC#1 | 2026-09-20 | 軸 | 由来 | feature | #1 |"], []), "# を使わない"],
  [
    ledger(
      [
        "| PC-001 | 2026-09-20 | 軸 | 由来 | feature | #1 |",
        "| PC-001 | 2026-09-21 | 軸 | 由来 | feature | #1 |",
      ],
      [],
    ),
    "ID が重複",
  ],
  [
    ledger([], ["| R-001 | PC-009 | order | 当てない | 2026-09-21 | 理由 |"]),
    "変更 ID が台帳にも改訂一覧にも無い",
  ],
  [ledger([], ["| R-001 | parity-suite#2 | order | 済み | 2026-09-21 | 理由 |"]), "判断が"],
  [
    ledger([], ["| R-001 | parity-suite#2 | order | 当てない | 2026-09-21 | - |"]),
    "根拠・理由が空",
  ],
  [
    ledger([], ["| R-001 | parity-suite#2 | order | 見直し中 | 2026-09-21 | 後で |"]),
    "#<Issue 番号> で始まらない",
  ],
  [
    ledger([], []).replace(
      "|---|---|---|---|---|---|\n\n## 既に",
      "|---|---|---|---|---|---|\n\n| PC-001 | 2026-09-20 | 軸 | 由来 | feature | #1 |\n\n## 既に",
    ),
    "表の外に表の行",
  ],
  // 外側の `|` を省いた表の行は `|` で始まらない。件数で差し引くと表の外の行を打ち消して通してしまう。
  [
    "# 台帳\n\n" +
      "ID | 追加日 | 足した軸 | 由来 | 対象の種類 | 見直しの置き場\n---|---|---|---|---|---\n" +
      "PC-001 | 2026-09-20 | 軸 | 由来 | feature | #1\n\n" +
      "| PC-002 | 2026-09-20 | 軸 | 由来 | feature | #1 |\n\n" +
      RECORD_HEADER,
    "表の外に表の行",
  ],
  // 列が 1 つ欠けた行（5 セル）が表の外として扱われても数える。
  [
    ledger([], []).replace(
      "|---|---|---|---|---|---|\n\n## 既に",
      "|---|---|---|---|---|---|\n\n| PC-001 | 2026-09-20 | 軸 | 由来 | feature |\n\n## 既に",
    ),
    "表の外に表の行",
  ],
  // 表の外として扱われた行自身が外側の `|` を省いた形でも数える。
  [
    ledger([], []).replace(
      "|---|---|---|---|---|---|\n\n## 既に",
      "|---|---|---|---|---|---|\n\nPC-001 | 2026-09-20 | 軸 | 由来 | feature | #1\n\n## 既に",
    ),
    "表の外に表の行",
  ],
];

test("台帳の表の欠落・語彙外の値・実在しない変更 ID・空の根拠・重複 ID は exit 2 で落とす", () => {
  for (const [text, message] of BROKEN_LEDGERS) {
    const r = run(
      workspace({ ledger: text, artifacts: { order: meta({ procedure_revision: 2 }) } }),
    );
    expect(r.code, message).toBe(2);
    assert.exists(r.json);
    expect(r.json.errors.join("\n"), message).toContain(message);
  }
});

// order の置き場に置く成果物と、判定不能の理由に含まれるはずの文言の組。
const UNREADABLE_ARTIFACTS: [string | object, string][] = [
  [meta({ procedure_revision: "1" }), "procedure_revision"],
  [meta({ procedure_revision: 3 }), "改訂一覧が古い"],
  [{ mode: "screen", run: { procedure_revision: 2 } }, "mode"],
  // 別の機能の成果物が置き場を取り違えて置かれている。
  [
    { slug: "order-edit", ...meta({ procedure_revision: 2 }) },
    "置き場の slug (order) と一致しない",
  ],
  [{ slug: null, ...meta({ procedure_revision: 2 }) }, "置き場の slug (order) と一致しない"],
  ["{", "読めない"],
];

test("成果物を読めず対象かを決められない機能は合格として扱わず exit 3 にする", () => {
  for (const [artifact, message] of UNREADABLE_ARTIFACTS) {
    const r = run(workspace({ artifacts: { order: artifact } }));
    expect(r.code, message).toBe(3);
    assert.exists(r.json);
    expect(r.json.undeterminable.map((u) => u.reason).join("\n"), message).toContain(message);
  }
  const placeholder = runFinishedAt("2026-09-20", "<ISO 8601 の終了日時>");
  expect(placeholder.code).toBe(3);
  assert.exists(placeholder.json);
  expect(placeholder.json.undeterminable[0]).toMatchObject({ slug: "order", change: "PC-001" });
  // Date.parse が 03-02 へ繰り上げて受理する実在しない日付も、日時として読まない。
  const impossible = runFinishedAt("2026-09-20", "2026-02-30T00:00:00Z");
  expect(impossible.code).toBe(3);
  // UTC より遅れたオフセットの終了日時を換算して翌日として扱わない（同じ日の追加の対象に残す）。
  const behindUtc = runFinishedAt("2026-09-28", "2026-09-28T20:00:00-05:00");
  expect(behindUtc.code).toBe(1);
  assert.exists(behindUtc.json);
  expect(behindUtc.json.unresolved.map((u) => u.change)).toEqual(["PC-001"]);
  const broken = workspace({ artifacts: { order: meta({ procedure_revision: 2 }) } });
  symlinkSync(join(broken, "nowhere"), join(broken, ".replace", "parity", "dangling"));
  const dangling = run(broken);
  expect(dangling.code).toBe(3);
  assert.exists(dangling.json);
  expect(dangling.json.undeterminable[0].slug).toBe("dangling");
  // metadata.json 自体がリンク切れのシンボリックリンクなら、特性化前として警告なしに外さず、判定不能に残す。
  const brokenMeta = workspace({
    artifacts: { order: meta({ procedure_revision: 2 }), edit: null },
  });
  symlinkSync(
    join(brokenMeta, "gone.json"),
    join(brokenMeta, ".replace", "parity", "edit", "metadata.json"),
  );
  const brokenRun = run(brokenMeta);
  expect(brokenRun.code).toBe(3);
  assert.exists(brokenRun.json);
  expect(brokenRun.json.undeterminable.map((u) => u.slug)).toEqual(["edit"]);
  // slug の置き場がファイルに置き換わっていれば判定不能。ドットファイルは置き場の外の正当なファイルとして許す。
  const fileEntry = workspace({ artifacts: { order: meta({ procedure_revision: 2 }) } });
  writeFileSync(join(fileEntry, ".replace", "parity", "edit"), "{}");
  writeFileSync(join(fileEntry, ".replace", "parity", ".gitkeep"), "");
  const fileRun = run(fileEntry);
  expect(fileRun.code).toBe(3);
  assert.exists(fileRun.json);
  expect(fileRun.json.undeterminable.map((u) => u.slug)).toEqual(["edit"]);
});

test("成果物の置き場・台帳を読めないときは合格としても未判断としても扱わず exit 2 にする", () => {
  const missing = workspace({ artifacts: {} });
  expect(run(missing, ["--parity-dir", "nope"]).code).toBe(2);
  writeFileSync(join(missing, "file"), "");
  expect(run(missing, ["--parity-dir", "file"]).code).toBe(2);
  mkdirSync(join(missing, "ledger-dir"));
  expect(run(missing, ["--ledger", "ledger-dir"]).code).toBe(2);
  // 台帳自体がリンク切れのシンボリックリンクなら「台帳なし」として扱わない（成果物が最新でも exit 0 にしない）。
  const lostLedger = workspace({ artifacts: { order: meta({ procedure_revision: 2 }) } });
  symlinkSync(join(lostLedger, "gone.md"), join(lostLedger, ".replace", "procedure-changes.md"));
  expect(run(lostLedger).code).toBe(2);
  // 空の置き場（特性化前・別プロジェクトでの実行）は合格にせず対象外（exit 4）で区別する。
  const empty = run(missing);
  expect(empty.code).toBe(4);
  assert.exists(empty.json);
  expect(empty.json.artifacts).toEqual([]);
});

test("明示した --ledger が無いときは「台帳なし」として扱わず exit 2 にする", () => {
  const work = workspace({ artifacts: { order: meta({ procedure_revision: 2 }) } });
  const typo = run(work, ["--ledger", ".replace/procedure-change.md"]);
  expect(typo.code).toBe(2);
  expect(typo.stderr).toContain("--ledger に渡した");
  // 誤検知しないことの確認: デフォルトの置き場に台帳が無いのは「プロジェクト側で軸を足していない」なので通す。
  const absent = run(work);
  expect(absent.code).toBe(0);
  assert.exists(absent.json);
  expect(absent.json.ledger_exists).toBe(false);
});

test("セル内の \\| は区切りにせず、値では | として読む", () => {
  const work = workspace({
    ledger: ledger(
      ["| PC-001 | 2026-09-20 | 0 件 \\| 1 件の表示 | issue: #12 | feature | この変更の完了条件 |"],
      ["| R-001 | PC-001 | order | 当てない | 2026-09-21 | 一覧 \\| 詳細のどちらも持たない |"],
    ),
    artifacts: { order: meta({ procedure_revision: 2 }), user: meta({ procedure_revision: 2 }) },
  });
  const r = run(work);
  expect(r.code).toBe(1);
  assert.exists(r.json);
  expect(r.json.unresolved.map((u) => [u.change, u.slug, u.axis])).toEqual([
    ["PC-001", "user", "0 件 | 1 件の表示"],
  ]);
  expect(r.json.resolved.map((u) => [u.slug, u.basis])).toEqual([
    ["order", "一覧 | 詳細のどちらも持たない"],
  ]);
});

test("--change は名指した変更だけで判定し、実在しない変更 ID は exit 2 で落とす", () => {
  const work = workspace({
    ledger: ledger(
      ["| PC-001 | 2026-09-20 | 軸 | 由来 | feature | #1 |"],
      ["| R-001 | PC-001 | order | 当て直し済み | 2026-09-21 | PR #2 |"],
    ),
    artifacts: { order: meta({}) },
  });
  expect(run(work).code).toBe(1);
  const scoped = run(work, ["--change", "PC-001"]);
  expect(scoped.code).toBe(0);
  assert.exists(scoped.json);
  expect(scoped.json.resolved.map((r) => r.change)).toEqual(["PC-001"]);
  expect(run(work, ["--change", "parity-suite#2"]).code).toBe(1);
  expect(run(work, ["--change", "PC-404"]).code).toBe(2);
});

test("--change では置き場の別 Issue へ回した見直し中を受け渡し済みとし、置き場と違う番号・未判断は残す", () => {
  const work = workspace({
    ledger: ledger(
      ["| PC-001 | 2026-09-20 | 軸 | issue: #10 | feature | #131 |"],
      [
        "| R-001 | PC-001 | order | 見直し中 | 2026-09-21 | #131 で当て直す |",
        "| R-002 | PC-001 | user | 見直し中 | 2026-09-21 | #1310 で当て直す |",
      ],
    ),
    artifacts: {
      order: meta({ procedure_revision: 2 }),
      user: meta({ procedure_revision: 2 }),
      export: meta({ procedure_revision: 2 }),
    },
  });
  const scoped = run(work, ["--change", "PC-001"]);
  expect(scoped.code).toBe(1);
  assert.exists(scoped.json);
  expect(scoped.json.handed_off.map((u) => u.slug)).toEqual(["order"]);
  expect(scoped.json.unresolved.map((u) => [u.slug, u.state])).toEqual([
    ["export", "未判断"],
    ["user", "見直し中"],
  ]);
  // 誤検知しないことの確認: 全ての対象を置き場の番号で受け渡せば、この変更の工程は閉じられる。
  const done = workspace({
    ledger: ledger(
      ["| PC-001 | 2026-09-20 | 軸 | issue: #10 | feature | #131 |"],
      ["| R-001 | PC-001 | order | 見直し中 | 2026-09-21 | #131 |"],
    ),
    artifacts: { order: meta({ procedure_revision: 2 }) },
  });
  expect(run(done, ["--change", "PC-001"]).code).toBe(0);
  // --change なしの判定（status）は見直し中を未解決として数え続ける。
  const whole = run(done);
  expect(whole.code).toBe(1);
  assert.exists(whole.json);
  expect(whole.json.handed_off).toEqual([]);
  // 置き場がこの変更の完了条件なら、見直し中は受け渡しにならない。
  const inChange = workspace({
    ledger: ledger(
      ["| PC-001 | 2026-09-20 | 軸 | issue: #10 | feature | この変更の完了条件 |"],
      ["| R-001 | PC-001 | order | 見直し中 | 2026-09-21 | #131 |"],
    ),
    artifacts: { order: meta({ procedure_revision: 2 }) },
  });
  expect(run(inChange, ["--change", "PC-001"]).code).toBe(1);
});

test("改訂一覧の revision に対応する改訂が無い・affects が語彙外なら exit 2 で落とす", () => {
  expect(
    readRevisions({ skill: "parity-suite", revision: 2, changes: [REVISIONS.changes[0]] }).ok,
  ).toBe(false);
  // 最新の番号はあっても途中の番号が抜けている一覧（1 と 3 だけ）を受理しない。
  const gap = readRevisions({
    skill: "parity-suite",
    revision: 3,
    changes: [REVISIONS.changes[0], { revision: 3, axis: "c", affects: ["feature"] }],
  });
  expect(gap.ok).toBe(false);
  expect(failedOf(gap).errors.join("\n")).toContain("revision 2 に対応する");
  const bad = run(
    workspace({
      revisions: {
        skill: "parity-suite",
        revision: 1,
        changes: [{ revision: 1, axis: "a", affects: ["screen"] }],
      },
    }),
  );
  expect(bad.code).toBe(2);
  assert.exists(bad.json);
  expect(bad.json.errors.join("\n")).toContain("語彙外の mode");
});

test("parity-suite 以外のスキルの改訂一覧は、番号が合っても exit 2 で落とす", () => {
  const other = { ...REVISIONS, skill: "parity-replace" };
  const bad = run(
    workspace({ revisions: other, artifacts: { order: meta({ procedure_revision: 2 }) } }),
  );
  expect(bad.code).toBe(2);
  assert.exists(bad.json);
  expect(bad.json.errors.join("\n")).toContain("skill が parity-suite でない");
});

test("誤検知しないことの確認: 複数行の HTML コメントの中の `|` を含む行は表の外の行に数えない", () => {
  const text = ledger(["| PC-001 | 2026-09-20 | 軸 | 由来 | feature | #1 |"], []).replace(
    "## 観点の追加",
    "<!--\n記入例: | PC-009 | 2026-09-01 | 軸 | 由来 | feature | #9 |\n-->\n\n## 観点の追加",
  );
  const r = readProcedureLedger(text, new Set());
  expect(r.ok).toBe(true);
});

test("HTML コメントの中の表は台帳として読まない（生きた表の代わりにも、重複にもならない）", () => {
  const retired = `<!--\n退役した表:\n${CHANGE_HEADER}| PC-900 | 2026-01-01 | 軸 | 由来 | * | #9 |\n-->\n\n`;
  const withLive = readProcedureLedger(
    retired + ledger(["| PC-001 | 2026-09-20 | 軸 | 由来 | feature | #1 |"], []),
    new Set(),
  );
  expect(withLive.ok).toBe(true);
  expect(ledgerOf(withLive).changes.map((c) => c.id)).toEqual(["PC-001"]);
  const onlyRetired = readProcedureLedger(`# 台帳\n\n${retired}${RECORD_HEADER}`, new Set());
  expect(onlyRetired.ok).toBe(false);
  expect(failedOf(onlyRetired).errors.join("\n")).toContain("「観点の追加」表が無い");
});

const LIVE = ledger(["| PC-001 | 2026-09-20 | 軸 | 由来 | feature | #1 |"], []);

test("散文の後ろの `<!--` は行の中のコメントで、表は段落を中断するので、中の表を生きた表として読む（GFM と同じ）", () => {
  const prefix = `退役した表 <!--\n${CHANGE_HEADER}| PC-900 | 2026-01-01 | 軸 | 由来 | * | #9 |\n-->\n\n`;
  const r = readProcedureLedger(prefix + LIVE, new Set());
  expect(r.ok).toBe(false);
  expect(failedOf(r).errors.join("\n")).toContain("「観点の追加」表が 2 つ以上ある");
});

test("閉じない HTML コメントは末尾まで続くので、後ろの表が無いとして落とす", () => {
  const r = readProcedureLedger(`<!--\n説明\n\n${LIVE}`, new Set());
  expect(r.ok).toBe(false);
  expect(failedOf(r).errors.join("\n")).toContain("「観点の追加」表が無い");
});

test.each([
  ["1 行のコメント", "<!-- 説明 | a | b | -->\n\n"],
  ["開始行と終了行に分けたコメント", "<!--\n記入例: | a | b | c |\n-->\n\n"],
  ["字下げした終了行", "<!--\n  説明\n  -->\n\n"],
  ["コードフェンスの中の記号", "```text\n退役 <!-- 例 --> 続き\n```\n\n"],
  ["コメントの中のフェンス記号", "<!--\n```\n-->\n\n"],
  ["行の途中で閉じたコメント", "<!-- 説明 --> 後ろの散文\n\n"],
  ["1 行に 2 つのコメント", "<!-- a --> <!-- b -->\n\n"],
  ["終了行の後ろの散文", "<!--\n説明\n--> 続き\n\n"],
  ["コメントの中で開き直したコメント", "<!--\n説明 <!-- 入れ子\n-->\n\n"],
])("誤検知しないことの確認: GFM でコメントになる HTML コメントは通す: %s", (_name, prefix) => {
  const r = readProcedureLedger(prefix + LIVE, new Set());
  expect(r.ok).toBe(true);
  expect(ledgerOf(r).changes.map((c) => c.id)).toEqual(["PC-001"]);
});

test("同梱の改訂一覧と台帳テンプレートは検査がそのまま読める", () => {
  const shipped = parseJsonAs<{ revision: number }>(
    readFileSync("skills/parity-suite/assets/procedure-revisions.json", "utf8"),
  );
  // 最新の改訂で作った成果物を、テンプレートのどの記入例の追加日よりも前に置く。
  // テンプレートが変更や記録の行を持っていれば、未判断（exit 1）か stray として出る。
  const work = workspace({
    revisions: shipped,
    ledger: readFileSync("skills/replace-strategy/assets/procedure-changes-template.md", "utf8"),
    artifacts: {
      order: meta({ procedure_revision: shipped.revision, finished_at: "2000-01-01T00:00:00Z" }),
    },
  });
  const r = run(work);
  expect(r.stderr).toBe("");
  expect(r.code).toBe(0);
  assert.exists(r.json);
  expect(r.json.ledger_exists).toBe(true);
  expect(r.json.unresolved).toEqual([]);
  expect(r.json.stray).toEqual([]);
  // 成果物のテンプレートが改訂番号の置き場を持つ（無いと parity-suite が書かず、全成果物が導入前として出続ける）。
  const metadata = parseJsonAs<{ run: Record<string, unknown> }>(
    readFileSync("skills/parity-suite/assets/metadata-template.json", "utf8"),
  );
  expect(Object.hasOwn(metadata.run, "procedure_revision")).toBe(true);
});

test("4 文字以上字下げした行はコードなので、`|` を含んでも表の外の行に数えない", () => {
  expect(countRowLikeLines("    <!-- | 4 | 5 | 6 | -->\n")).toBe(0);
});

test("閉じない HTML コメントは、以降の表を読まずに合格させない", () => {
  const r = readProcedureLedger(`${LIVE}\n<!--\n説明\n`, new Set());
  expect(r.ok).toBe(false);
  expect(failedOf(r).errors.join("\n")).toContain("HTML コメント（<!--）が末尾まで閉じていない");
});

test("表の途中で開いて閉じない HTML コメントは、後ろの行を判定から外さずに失敗にする", () => {
  const r = readProcedureLedger(`${LIVE}<!-- 記入例\n| x | y | z | w |\n`, new Set());
  expect(r.ok).toBe(false);
  expect(failedOf(r).errors.join("\n")).toContain("HTML コメント（<!--）が末尾まで閉じていない");
});

test("4 文字以上字下げした `<!--` はコードなので、後ろの表の行の形の行を表の外の行に数える", () => {
  expect(countRowLikeLines("    <!-- 退役\n\n| 4 | 5 | 6 |\n-->\n")).toBe(1);
});

test("情報文字列の付いた行でフェンスを閉じず、フェンスの中の表の行を数えない", () => {
  expect(countRowLikeLines("```\n```bash\n| 1 | 2 | 3 |\n```\n")).toBe(0);
});

test("pathState: ファイル・リンク先のあるリンクを present、リンク先の無いリンクを dangling-link、無いパスを missing にする", () => {
  const dir = makeTempDir("dangling-link-");
  writeFileSync(join(dir, "target.md"), "");
  symlinkSync(join(dir, "target.md"), join(dir, "linked.md"));
  symlinkSync(join(dir, "gone.md"), join(dir, "dangling.md"));
  expect(pathState(join(dir, "dangling.md"))).toBe("dangling-link");
  expect(pathState(join(dir, "linked.md"))).toBe("present");
  expect(pathState(join(dir, "target.md"))).toBe("present");
  expect(pathState(join(dir, "missing.md"))).toBe("missing");
});

test("pathState: 循環したシンボリックリンクを、権限の問題（unreadable）ではなく dangling-link にする", () => {
  const dir = makeTempDir("loop-link-");
  const a = join(dir, "a.json");
  const b = join(dir, "b.json");
  symlinkSync(a, b);
  symlinkSync(b, a);
  expect(pathState(a)).toBe("dangling-link");
  expect(pathState(b)).toBe("dangling-link");
  // 循環が途中のディレクトリにあり、パス自身をリンクと確かめられないときは、無いとも言えないので unreadable にする。
  expect(pathState(join(a, "metadata.json"))).toBe("unreadable");
});

test("metadata.json が循環したシンボリックリンクなら、リンク先の無いシンボリックリンクとして判定不能に残す", () => {
  const work = workspace({ artifacts: { order: meta({ procedure_revision: 2 }), edit: null } });
  const loop = join(work, ".replace", "parity", "edit", "loop.json");
  const metadata = join(work, ".replace", "parity", "edit", "metadata.json");
  symlinkSync(loop, metadata);
  symlinkSync(metadata, loop);
  const r = run(work);
  expect(r.code).toBe(3);
  assert.exists(r.json);
  expect(r.json.undeterminable.map((u) => [u.slug, u.reason])).toEqual([
    ["edit", "metadata.json がリンク先の無いシンボリックリンク"],
  ]);
});

// root は権限を無視して stat できるので、権限の無い状態を作れない。
test.skipIf(process.getuid?.() === 0)(
  "pathState: 権限が無くて調べられないパスを、無い（missing）ではなく unreadable にする",
  () => {
    const dir = makeTempDir("unreadable-");
    const locked = join(dir, "locked");
    mkdirSync(locked);
    writeFileSync(join(locked, "metadata.json"), "{}");
    chmodSync(locked, 0o000);
    try {
      expect(pathState(join(locked, "metadata.json"))).toBe("unreadable");
    } finally {
      chmodSync(locked, 0o755);
    }
  },
);
