// issue-start の受け入れ条件の突き合わせ表の検査（acceptance-check.mjs）の回帰テスト（Issue #464）。
//
// テスト・スイートの緑は成果物の形の検査で、Issue にだけ書かれた条件はどの工程にも数えられないまま完了になる。
// 表が Issue と 1 対 1 に対応し、各行に根拠があるまで完了にしない。
//
// Issue と対応し根拠の揃った表が exit 0 になることも確かめる。これが無いと「常に落とす」実装と区別できない。

import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, test, expect } from "vitest";
import {
  main,
  checklistItems,
  fingerprintOf,
  RESULT_MARKER,
  SPLIT_PLAN_MARKER,
} from "../../../skills/issue-start/scripts/acceptance-check.mjs";
import { RENDERED } from "./acceptance-check-rendered-fixture.ts";
import { makeTempDir } from "../../lib/testing/test-tmpdir.ts";
import { parseJsonAs } from "../../lib/parse-as.ts";

/** main が出す JSON の、テストで確かめる欄（成功時と exit 2 の時で欄が違うので、すべて省略可にする）。 */
type CheckOutput = {
  ok?: boolean;
  closable?: boolean;
  error?: string;
  counts?: { checklist: number };
  checklist_items?: string[];
  structural?: boolean;
  findings?: { code: string }[];
  warnings?: { code: string; row: number | null }[];
};

const HEAD = "a".repeat(40);

// 本文の Markdown と、GitHub がそれを描画した HTML の組（HTML は手で書かず描画から採る）。
const BODY = RENDERED.body.markdown;

/**
 * 本文に対応する描画後の HTML（GraphQL の issue { body bodyHTML } の形）。
 * @param {string} body
 */
function htmlOf(body: string) {
  const found = Object.values(RENDERED).find((r) => r.markdown === body);
  if (!found) throw new Error(`描画の fixture に無い本文: ${JSON.stringify(body)}`);
  return { body, bodyHTML: found.html };
}

/** issueHtml を渡さないときの、Issue の本文に対応する描画後の HTML。 */
function htmlOfIssue(issueData: Record<string, unknown>) {
  const { body } = issueData;
  assert(
    typeof body === "string",
    "issueHtml を渡さないときは、Issue の JSON に本文の文字列が要る",
  );
  return htmlOf(body);
}

/**
 * Issue の JSON（`gh issue view --json number,url,title,body,comments` の形）。
 * @param {{ body?: string, comments?: string[] }} [override]
 */
function issue(override: { body?: string; comments?: string[] } = {}) {
  return {
    number: 464,
    url: "https://github.com/o/r/issues/464",
    body: override.body ?? BODY,
    comments: (override.comments ?? ["検査の対象を広げる"]).map((body) => ({ body })),
  };
}

/**
 * 条件を全部満たした表。差し替えたい行だけ渡す。
 * @param {{ items?: unknown[], issueData?: ReturnType<typeof issue>, commit?: string }} [override]
 */
function table(
  override: {
    items?: Record<string, unknown>[];
    issueData?: ReturnType<typeof issue>;
    commit?: string;
  } = {},
) {
  const data = override.issueData ?? issue();
  return {
    issue: { url: data.url, number: data.number },
    source_fingerprint: fingerprintOf(
      data.body,
      data.comments.map((c) => c.body),
    ),
    commit: override.commit ?? HEAD,
    items: override.items ?? [
      {
        criterion: "検索条件を URL で持つ",
        source: "checklist",
        status: "met",
        strength: "measured",
        evidence: [{ kind: "command", command: "pnpm test url", result: "exit 0" }],
      },
      {
        criterion: "準備の失敗時にログを書く",
        source: "checklist",
        status: "met",
        strength: "read",
        evidence: [{ kind: "file", ref: "src/app.js:2" }],
      },
      {
        criterion: "書き込み系ボタンの E2E",
        source: "body",
        quote: "書き込み系ボタンの E2E を置くこと。",
        status: "waived",
        approval: { by: "owner", at: "2026-09-24T10:00:00Z", ref: "pd-2" },
      },
      {
        criterion: "検査の対象を広げる",
        source: "comment",
        quote: "検査の対象を広げる",
        status: "deferred",
        approval: { by: "owner", at: "2026-09-24T10:00:00Z", ref: "pd-3" },
        tracked_in: "#500",
      },
    ],
  };
}

/** 作業ディレクトリに Issue・表・根拠のファイルを置き、CLI の引数を返す。 */
function writeInputs(work: string, input: Parameters<typeof run>[0] = {}) {
  mkdirSync(join(work, "src"));
  writeFileSync(join(work, "src/app.js"), "line1\nline2\nline3\n");
  mkdirSync(join(work, "test"));
  writeFileSync(join(work, "test/app.test.js"), "t1\nt2\n");
  const issueData = input.issueData ?? issue();
  writeFileSync(join(work, "issue.json"), JSON.stringify(issueData));
  writeFileSync(
    join(work, "issue-html.json"),
    JSON.stringify("issueHtml" in input ? input.issueHtml : htmlOfIssue(issueData)),
  );
  writeFileSync(join(work, "table.json"), JSON.stringify(input.tableData ?? table()));
  const argv = [
    "--issue",
    "issue.json",
    "--issue-html",
    "issue-html.json",
    "--table",
    "table.json",
    ...(input.extra ?? []),
  ];
  if (input.decisions !== undefined) {
    writeFileSync(join(work, "decisions.json"), JSON.stringify(input.decisions));
    argv.push("--decisions", "decisions.json");
  }
  input.setup?.(work);
  if (input.changed !== undefined) {
    writeFileSync(join(work, "changed.txt"), input.changed.map((line) => `${line}\n`).join(""));
    argv.push("--changed", "changed.txt");
  }
  return argv;
}

/**
 * 作業ディレクトリに Issue・表・根拠のファイルを置いて CLI を呼ぶ。
 * @param {{
 *   issueData?: Record<string, unknown>,
 *   issueHtml?: unknown,
 *   tableData?: unknown,
 *   extra?: string[],
 *   decisions?: unknown,
 *   changed?: string[],
 * }} [input]
 */
function run(
  input: {
    issueData?: Record<string, unknown>;
    issueHtml?: unknown;
    tableData?: unknown;
    extra?: string[];
    decisions?: unknown;
    changed?: string[];
    setup?: (work: string) => void;
  } = {},
) {
  const work = makeTempDir("acceptance-check-");
  const argv = writeInputs(work, input);
  let stdout = "";
  let stderr = "";
  const code = main(argv, {
    cwd: work,
    stdout: (s: string) => {
      stdout += s;
    },
    stderr: (s: string) => {
      stderr += s;
    },
  });
  const json = stdout ? parseJsonAs<CheckOutput>(stdout) : null;
  return { code, stderr, json, codes: json?.findings?.map((f: { code: string }) => f.code) ?? [] };
}

test("誤検知しないことの確認: Issue と対応し根拠の揃った表は exit 0（deferred があれば閉じない）", () => {
  const r = run({ extra: ["--head", HEAD] });
  expect(r.code).toBe(0);
  expect(r.json?.ok).toBe(true);
  expect(r.json?.closable).toBe(false);
  expect(r.json?.counts?.checklist).toBe(2);
  // source: checklist の行の criterion の転記元として、描画後の項目の文言を出す。
  expect(r.json?.checklist_items).toEqual(["検索条件を URL で持つ", "準備の失敗時にログを書く"]);
});

test("deferred が無ければ閉じてよい", () => {
  const items = table().items.slice(0, 3);
  const r = run({ tableData: table({ items }) });
  expect(r.code).toBe(0);
  expect(r.json?.closable).toBe(true);
});

test("本文のチェックリストの項目に行が無ければ落とす", () => {
  const items = table().items.filter((i) => i.criterion !== "検索条件を URL で持つ");
  const r = run({ tableData: table({ items }) });
  expect(r.code).toBe(1);
  expect(r.codes).toContain("checklist-item-missing");
});

test("本文に無いチェックリスト項目・重複した行は落とす", () => {
  const base = table().items;
  const r = run({ tableData: table({ items: [...base, { ...base[0] }] }) });
  expect(r.code).toBe(1);
  expect(r.codes).toContain("checklist-row-not-in-issue");
});

test("画面にチェックボックスとして出た項目だけを数える（フェンス・HTML コメントの中は描画でチェックボックスにならない）", () => {
  // 本文のフェンスの中の `- [ ]` は数えない。
  expect(checklistItems(RENDERED.body.html)).toEqual([
    "検索条件を URL で持つ",
    "準備の失敗時にログを書く",
  ]);
  // フェンス・HTML コメント・インラインコードの `<!--` の後ろ・引用・<details>・入れ子・番号付き・緩いリスト・
  // `*` / `+` の箇条・継続行を含む本文。描画後の文言（記号とタグを落とし、文字参照を戻す）で出す。
  expect(checklistItems(RENDERED.edgeCases.html)).toEqual([
    'plain code and bold and link and #486 & "q"',
    "checked lower",
    "checked upper",
    "ordered item",
    "parent",
    "child",
    "trailing space",
    "after inline comment opener",
    "in quote",
    "in details",
    "loose one",
    "loose two",
    "indented code",
    "star bullet",
    "plus bullet",
    "a continued line",
  ]);
});

test("文言の無い項目は警告なしに捨てず、Issue 側を直すよう落とす", () => {
  const body = RENDERED.emptyItem.markdown;
  const data = issue({ body, comments: [] });
  const items = [
    {
      criterion: "文言のある項目",
      source: "checklist",
      status: "met",
      strength: "read",
      evidence: [{ kind: "file", ref: "src/app.js:1" }],
    },
  ];
  const r = run({ issueData: data, tableData: table({ issueData: data, items }) });
  expect(r.code).toBe(1);
  expect(r.codes).toEqual(["checklist-item-empty"]);
  expect(r.json?.checklist_items).toEqual(["", "文言のある項目"]);
});

test("本文と HTML を別の時点で取った・HTML が無い・形が違う入力は exit 2", () => {
  const edited = run({ issueHtml: htmlOf(RENDERED.bodyChecked.markdown) });
  expect(edited.code).toBe(2);
  expect(edited.json?.error).toContain("再取得する");
  expect(run({ issueHtml: { body: BODY } }).code).toBe(2);
  const work = makeTempDir("acceptance-check-");
  expect(main(["--issue", "i.json", "--table", "t.json"], { cwd: work, stderr: () => {} })).toBe(2);
});

test("散文からの行は引用が本文・コメントに無ければ落とす", () => {
  const items = table().items.map((i) =>
    i.source === "body" ? { ...i, quote: "本文に無い条件" } : i,
  );
  const r = run({ tableData: table({ items }) });
  expect(r.code).toBe(1);
  expect(r.codes).toContain("quote-not-found");
});

test("根拠の無い met・実測を名乗るのにコマンドの無い met は落とす", () => {
  const items = table().items.map((i, n) =>
    n === 0 ? { ...i, evidence: [] } : n === 1 ? { ...i, strength: "measured" } : i,
  );
  const r = run({ tableData: table({ items }) });
  expect(r.code).toBe(1);
  expect(r.codes).toContain("evidence-missing");
  expect(r.codes).toContain("strength-unsupported");
});

test("ファイル:行 の根拠はファイルの実在と行の範囲を確かめる", () => {
  const items = table().items.map((i, n) =>
    n === 1
      ? {
          ...i,
          evidence: [
            { kind: "file", ref: "src/app.js:9" },
            { kind: "file", ref: "nope.js:1" },
          ],
        }
      : i,
  );
  const r = run({ tableData: table({ items }) });
  expect(r.code).toBe(1);
  expect(
    r.json?.findings?.filter((f: { code: string }) => f.code === "evidence-invalid"),
  ).toHaveLength(2);
});

test("unmet・判断待ちは完了にせず、判断待ちは記録を指していなければ落とす", () => {
  const items = table().items.map((i, n) =>
    n === 0
      ? { ...i, status: "unmet" }
      : n === 1
        ? { ...i, status: "pending-decision", decision_ref: "pd-9" }
        : i,
  );
  const r = run({
    tableData: table({ items }),
    decisions: { pending_decisions: [{ id: "pd-1" }] },
  });
  expect(r.code).toBe(1);
  expect(r.codes).toEqual(
    expect.arrayContaining(["unmet", "pending-decision", "decision-ref-not-found"]),
  );
});

test("waived・deferred は利用者の承認が無ければ落とし、deferred は置き場も要る", () => {
  const items = table().items.map((i) =>
    i.status === "waived"
      ? { ...i, approval: undefined }
      : i.status === "deferred"
        ? { ...i, tracked_in: "" }
        : i,
  );
  const r = run({ tableData: table({ items }) });
  expect(r.code).toBe(1);
  expect(r.codes).toEqual(expect.arrayContaining(["approval-missing", "tracked-in-missing"]));
});

test("表の後で Issue の条件が変わったら古い表として落とす（チェックを付けただけでは古くしない）", () => {
  const checked = issue({ body: BODY.replace("- [ ] 検索条件", "- [x] 検索条件") });
  expect(run({ issueData: checked }).code).toBe(0);
  const revised = issue({ comments: ["検査の対象を広げる", "条件を足す: 失敗時は再試行する"] });
  const r = run({ issueData: revised });
  expect(r.code).toBe(1);
  expect(r.codes).toContain("stale-issue");
  // 結果を投稿したコメントは指紋に入れない（投稿しただけで表が古くならない）。
  const posted = issue({ comments: ["検査の対象を広げる", `${RESULT_MARKER}\n| 表 |`] });
  expect(run({ issueData: posted }).code).toBe(0);
  // 目印が先頭に無いコメント（目印に言及しただけの議論）は外さない。
  const mentioned = issue({
    comments: ["検査の対象を広げる", `条件を足す: 結果は ${RESULT_MARKER} を付けて投稿する`],
  });
  expect(run({ issueData: mentioned }).codes).toContain("stale-issue");
});

test("表のコミットが HEAD と違えば古い根拠として落とす", () => {
  const r = run({ extra: ["--head", "b".repeat(40)] });
  expect(r.code).toBe(1);
  expect(r.codes).toContain("stale-commit");
});

test("行が 0 件の表は合格にしない", () => {
  const r = run({ tableData: table({ items: [] }) });
  expect(r.code).toBe(1);
  expect(r.codes).toEqual(expect.arrayContaining(["no-items", "checklist-item-missing"]));
});

test("別の Issue の表・短縮 SHA・形式の不正な入力は exit 2", () => {
  const other = { ...table(), issue: { number: 465 } };
  expect(run({ tableData: other }).code).toBe(2);
  expect(run({ extra: ["--head", "abc1234"] }).code).toBe(2);
  expect(run({ issueData: { number: 464 }, issueHtml: htmlOf(BODY) }).code).toBe(2);
});

test("チェックリストの無い Issue は散文からの行だけの表で通る（CRLF の本文も読む）", () => {
  const prose = issue({ body: RENDERED.prose.markdown, comments: [] });
  const items = [
    {
      criterion: "状態を URL で持つ",
      source: "body",
      quote: "状態を URL で持つ。",
      status: "met",
      strength: "read",
      evidence: [{ kind: "file", ref: "src/app.js:1-3" }],
    },
  ];
  const r = run({ issueData: prose, tableData: table({ issueData: prose, items }) });
  expect(r.code).toBe(0);
  expect(r.json?.counts?.checklist).toBe(0);
});

test("同梱テンプレートのプレースホルダのまま提出した表は通さない", () => {
  const template = parseJsonAs<Record<string, unknown> & { issue: Record<string, unknown> }>(
    readFileSync(
      new URL("../../../skills/issue-start/assets/acceptance-template.json", import.meta.url),
      "utf8",
    ),
  );
  expect(run({ tableData: template }).code).toBe(2);
  const renumbered = { ...template, issue: { ...template.issue, number: 464 } };
  const r = run({ tableData: renumbered });
  expect(r.code).toBe(1);
  expect(r.codes).toEqual(expect.arrayContaining(["stale-issue", "pending-decision"]));
});

test("later は満たす後工程が無ければ落とし、あれば通すが Issue は閉じない", () => {
  const withLater = (extra: Record<string, unknown>) =>
    table()
      .items.slice(0, 3)
      .map((i, n) => (n === 0 ? { ...i, status: "later", ...extra } : i));
  const missing = run({ tableData: table({ items: withLater({}) }) });
  expect(missing.code).toBe(1);
  expect(missing.codes).toContain("owner-missing");
  const owned = run({
    tableData: table({ items: withLater({ owner: "parity-diff" }) }),
    extra: ["--allow-later", "parity-diff"],
  });
  expect(owned.code).toBe(0);
  expect(owned.json?.closable).toBe(false);
});

test("later は呼び出し元が --allow-later で許した後工程にだけ回せる", () => {
  const items = table()
    .items.slice(0, 3)
    .map((i, n) => (n === 0 ? { ...i, status: "later", owner: "後で" } : i));
  const notAllowed = run({ tableData: table({ items }), extra: ["--allow-later", "parity-diff"] });
  expect(notAllowed.code).toBe(1);
  expect(notAllowed.codes).toContain("owner-not-allowed");
  // 許可が無い呼び出し（issue-start --pr 等）では later を一切使えない。
  const none = run({
    tableData: table({
      items: items.map((i, n) => (n === 0 ? { ...i, owner: "parity-diff" } : i)),
    }),
  });
  expect(none.codes).toContain("owner-not-allowed");
});

test("本文が空でタイトルだけの Issue は、タイトルからの行で通る（タイトルの変更は古い表として落とす）", () => {
  const titled = {
    number: 464,
    url: "u",
    title: "fix: 保存に失敗したらログを書く",
    body: "",
    comments: [],
  };
  const fp = fingerprintOf("", [], titled.title);
  const items = [
    {
      criterion: "保存に失敗したらログを書く",
      source: "title",
      quote: "保存に失敗したらログを書く",
      status: "met",
      strength: "read",
      evidence: [{ kind: "file", ref: "src/app.js:1" }],
    },
  ];
  const tableData = { issue: { number: 464 }, source_fingerprint: fp, commit: HEAD, items };
  const ok = run({ issueData: titled, tableData });
  expect(ok.code).toBe(0);
  const retitled = run({ issueData: { ...titled, title: "fix: 別の条件" }, tableData });
  expect(retitled.code).toBe(1);
  expect(retitled.codes).toEqual(expect.arrayContaining(["stale-issue", "quote-not-found"]));
});

test("チェックを付けて書き戻したときの末尾の改行では表を古くしない", () => {
  expect(fingerprintOf("- [ ] a", [])).toBe(fingerprintOf("- [x] a\n", []));
  expect(fingerprintOf("b", ["c"])).toBe(fingerprintOf("b", ["c\n"]));
  // 引用・リストの中の項目（描画でチェックボックスになる）も、チェックを付けただけでは変わらない。
  for (const prefix of ["> ", "> > 1. ", "- > ", "  "]) {
    expect(fingerprintOf(`${prefix}- [ ] a`, [])).toBe(fingerprintOf(`${prefix}- [x] a`, []));
  }
  // 中身が変われば変わる（検出できることの確認）。
  expect(fingerprintOf("- [ ] a", [])).not.toBe(fingerprintOf("- [ ] b", []));
});

// 行ごとの形の不備。どれも 1 行だけを差し替え、ほかの行は条件を満たしたままにする。
// 1 件でも読めない行があれば exit 1 にし、その行を合格の側に数えない。
test.each<[string, (row: Record<string, unknown>) => unknown, string]>([
  ["行がオブジェクトでない", () => "検索条件を URL で持つ", "row-malformed"],
  ["criterion が空", (row) => ({ ...row, criterion: "" }), "criterion-missing"],
  ["source が語彙外", (row) => ({ ...row, source: "chat" }), "source-invalid"],
  ["散文の行に quote が無い", (row) => ({ ...row, source: "body", quote: "" }), "quote-missing"],
  ["status が語彙外", (row) => ({ ...row, status: "done" }), "status-invalid"],
  ["met の strength が語彙外", (row) => ({ ...row, strength: "guessed" }), "strength-invalid"],
  [
    "pending-decision に decision_ref が無い",
    (row) => ({ ...row, status: "pending-decision" }),
    "decision-ref-missing",
  ],
])("行の形の不備は exit 1 で名指しする: %s", (_label, replace, expected) => {
  const items: unknown[] = table().items.map((row, n) => (n === 1 ? replace(row) : row));
  const r = run({ tableData: { ...table(), items } });
  expect(r.code).toBe(1);
  expect(r.codes).toContain(expected);
});

test("表にコミットが無ければ、根拠を確かめた時点が分からないので落とす", () => {
  const r = run({ tableData: { ...table(), commit: "" } });
  expect(r.code).toBe(1);
  expect(r.codes).toContain("commit-missing");
});

// 根拠 1 件の形の不備。met の行の根拠をこの 1 件だけにする。
test.each<[string, unknown]>([
  ["根拠がオブジェクトでない", "src/app.js:1"],
  ["command が空", { kind: "command", command: "", result: "exit 0" }],
  ["result が空", { kind: "command", command: "pnpm test", result: "" }],
  ["ref が空", { kind: "file", ref: "" }],
  ["kind が語彙外", { kind: "url", ref: "https://example.com" }],
  ["行番号の無い参照", { kind: "file", ref: "src/app.js" }],
  ["行番号が 0", { kind: "file", ref: "src/app.js:0" }],
  ["範囲の終わりが始まりより前", { kind: "file", ref: "src/app.js:3-2" }],
  ["ディレクトリを指す参照", { kind: "file", ref: "src:1" }],
])("根拠の形の不備は evidence-invalid として落とす: %s", (_label, evidence) => {
  const items = table().items.map((row, n) => (n === 1 ? { ...row, evidence: [evidence] } : row));
  const r = run({ tableData: table({ items }) });
  expect(r.code).toBe(1);
  expect(r.codes).toContain("evidence-invalid");
});

test("誤検知しないことの確認: 絶対パスの ファイル:行 と行の範囲の根拠は通る", () => {
  const absolute = join(makeTempDir("acceptance-check-abs-"), "ref.txt");
  writeFileSync(absolute, "1\n2\n3\n");
  const items = table().items.map((row, n) =>
    n === 1
      ? {
          ...row,
          evidence: [
            { kind: "file", ref: `${absolute}:2-3` },
            { kind: "file", ref: "src/app.js:1-3" },
          ],
        }
      : row,
  );
  const r = run({ tableData: table({ items }) });
  expect(r.codes).toEqual([]);
  expect(r.code).toBe(0);
});

test("comments を持たない Issue はコメント無しとして読み、コメントからの行は引用が見つからない", () => {
  const { comments: _omitted, ...withoutComments } = issue({ comments: [] });
  const items = table().items.slice(0, 3);
  const data = { ...withoutComments, comments: [] };
  const fingerprinted = table({ issueData: data, items });
  // comments が無い形と空の配列は同じ指紋になる（stale-issue にならない）。
  expect(run({ issueData: withoutComments, tableData: fingerprinted }).code).toBe(0);
  const withComment = table({ issueData: data, items: table().items });
  expect(run({ issueData: withoutComments, tableData: withComment }).codes).toEqual([
    "quote-not-found",
  ]);
});

// 判定の前提が読めない入力は、未充足（exit 1）ではなく入力の誤り（exit 2）として止める。
test.each<[string, { issueData?: Record<string, unknown>; tableData?: unknown }]>([
  ["comments が配列でない", { issueData: { ...issue(), comments: "検査の対象を広げる" } }],
  ["コメントに本文の文字列が無い", { issueData: { ...issue(), comments: [{ body: 1 }] } }],
  ["表がオブジェクトでない", { tableData: [] }],
  ["表に issue が無い", { tableData: { ...table(), issue: undefined } }],
  ["表の items が配列でない", { tableData: { ...table(), items: {} } }],
])("読めない入力は exit 2: %s", (_label, input) => {
  const r = run(input);
  expect(r.code).toBe(2);
  expect(r.json?.structural).toBe(true);
});

test.each<[string, string[], string]>([
  ["未知の引数", ["--nope", "x"], "不明な引数: --nope"],
  ["余分な位置引数", ["extra"], "不明な引数: extra"],
  ["値の無い引数", ["--head"], "--head に値が無い"],
  ["空の値", ["--root", ""], "--root に値が無い"],
  ["次の引数を値として読まない", ["--root", "--head"], "--root に値が無い"],
  ["同じ引数の重複", ["--root", ".", "--root", "."], "--root が重複している"],
])("引数の誤りは exit 2 で理由と使い方を出す: %s", (_label, extra, reason) => {
  const r = run({ extra });
  expect(r.code).toBe(2);
  expect(r.json).toBeNull();
  expect(r.stderr).toContain(`${reason}\nusage:`);
});

test("JSON として読めない入力ファイルと、pending_decisions の無い --decisions は exit 2", () => {
  const broken = run({ extra: ["--decisions", "src/app.js"] });
  expect(broken.code).toBe(2);
  expect(broken.stderr).toContain("を読めない");
  const noList = run({ decisions: { decisions: [] } });
  expect(noList.code).toBe(2);
  expect(noList.stderr).toContain("pending_decisions");
});

// 根拠の役割（Issue #886）。振る舞いの条件は、実装とテストの根拠がそろうか、テストを書けない理由があるときだけ満たす。

const IMPL = { kind: "file", ref: "src/app.js:2", role: "implementation" };
const TEST = { kind: "file", ref: "test/app.test.js:1-2", role: "test" };

/** 2 行目（準備の失敗時にログを書く）の根拠と欄を差し替えた表。 */
function tableWithRow(evidence: unknown[], extra: Record<string, unknown> = {}) {
  const items = table().items.slice(0, 3);
  items[1] = { ...items[1], evidence, ...extra };
  return table({ items });
}

test("役割の無い根拠の行は、今のとおり通し、警告を出す", () => {
  const r = run();
  expect(r.code).toBe(0);
  expect(r.json?.ok).toBe(true);
  expect(r.json?.warnings?.map((w) => [w.code, w.row])).toEqual([
    ["role-missing", 1],
    ["role-missing", 2],
  ]);
});

test("誤検知しないことの確認: 実装とテストの根拠がそろい、テストが差分にあれば通る", () => {
  const r = run({
    tableData: tableWithRow([IMPL, TEST]),
    changed: ["src/app.js", "test/app.test.js"],
  });
  expect(r.code).toBe(0);
  expect(r.json?.warnings?.map((w) => w.code)).toEqual(["role-missing"]);
});

test("役割を書いた行に、テストの根拠もテストを書けない理由も無ければ落とす", () => {
  const r = run({ tableData: tableWithRow([IMPL]), changed: ["src/app.js"] });
  expect(r.code).toBe(1);
  expect(r.codes).toEqual(["test-missing"]);
});

test("テストを書けない理由（test_exempt）があれば、テストの根拠が無くても通す", () => {
  const r = run({
    tableData: tableWithRow([IMPL], { test_exempt: "文書の追加だけでテストを書けない" }),
  });
  expect(r.code).toBe(0);
  const blank = run({ tableData: tableWithRow([IMPL], { test_exempt: " " }) });
  expect(blank.codes).toEqual(["test-missing"]);
});

test("役割を書いた行に、実装の根拠が無ければ落とす", () => {
  const r = run({ tableData: tableWithRow([TEST]), changed: ["test/app.test.js"] });
  expect(r.code).toBe(1);
  expect(r.codes).toEqual(["implementation-missing"]);
});

test("テストの根拠のファイルがブランチの差分に無ければ落とす", () => {
  const r = run({ tableData: tableWithRow([IMPL, TEST]), changed: ["src/app.js"] });
  expect(r.code).toBe(1);
  expect(r.codes).toEqual(["test-not-in-diff"]);
  // 差分が 0 件のときも、差分に無いものとして扱う。
  const empty = run({ tableData: tableWithRow([IMPL, TEST]), changed: [] });
  expect(empty.codes).toEqual(["test-not-in-diff"]);
});

test("--changed が無ければ、テストが差分にあるかを確かめていないと警告する", () => {
  const r = run({ tableData: tableWithRow([IMPL, TEST]) });
  expect(r.code).toBe(0);
  expect(r.json?.warnings?.map((w) => [w.code, w.row])).toEqual([
    ["role-missing", 1],
    ["test-diff-unchecked", 2],
  ]);
});

test("テストの根拠がコマンドだけなら、どのテストかを読めないので落とす", () => {
  const command = { kind: "command", command: "pnpm test", result: "exit 0", role: "test" };
  const r = run({ tableData: tableWithRow([IMPL, command]), changed: ["src/app.js"] });
  expect(r.code).toBe(1);
  expect(r.codes).toEqual(["test-file-missing"]);
});

test("語彙外の役割は根拠の誤りにする", () => {
  const r = run({ tableData: tableWithRow([{ ...IMPL, role: "doc" }]) });
  expect(r.code).toBe(1);
  expect(r.codes).toEqual(["evidence-invalid", "implementation-missing", "test-missing"]);
});

test("--changed のファイルを読めなければ exit 2", () => {
  const r = run({ extra: ["--changed", "missing.txt"] });
  expect(r.code).toBe(2);
  expect(r.stderr).toContain("missing.txt を読めない");
});

test("test_exempt の行は、テストの根拠がコマンドだけでも通す", () => {
  const lint = { kind: "command", command: "markdownlint x.md", result: "exit 0", role: "test" };
  const r = run({
    tableData: tableWithRow([IMPL, lint], { test_exempt: "文書の追加だけでテストを書けない" }),
  });
  expect(r.code).toBe(0);
});

test("役割を書いた根拠が形の誤りだけでも、役割の無い行として警告に回さない", () => {
  const broken = { ...TEST, ref: "test/app.test.js:9" };
  const r = run({ tableData: tableWithRow([{ kind: "file", ref: "src/app.js:1" }, broken]) });
  expect(r.code).toBe(1);
  expect(r.codes).toEqual(["evidence-invalid", "implementation-missing", "test-missing"]);
  expect(r.json?.warnings?.map((w) => w.row)).toEqual([1]);
});

test("差分に足したリンクから既にあるテストを指しても、差分に無いテストとして落とす", () => {
  const link = { kind: "file", ref: "test/link.test.js:1", role: "test" };
  const r = run({
    tableData: tableWithRow([IMPL, link]),
    changed: ["src/app.js", "test/link.test.js"],
    setup: (work) => symlinkSync("app.test.js", join(work, "test/link.test.js")),
  });
  expect(r.code).toBe(1);
  expect(r.codes).toEqual(["test-not-in-diff"]);
});

test("前後に空白を含むファイル名も、差分の一覧のとおりに照合する", () => {
  const spaced = { kind: "file", ref: "test/ app.test.js:1", role: "test" };
  const r = run({
    tableData: tableWithRow([IMPL, spaced]),
    changed: ["src/app.js", "test/ app.test.js"],
    setup: (work) => writeFileSync(join(work, "test/ app.test.js"), "t1\n"),
  });
  expect(r.code).toBe(0);
});

// 1 つの Issue を複数の PR に分けたとき（Issue #1180）。利用者が承認した計画が、どの項目をどの後の PR へ回すかを決め、
// 最後の PR は前の PR が Issue に残した記録で、その PR が満たした項目を確かめる。

const ITEM_A = "検索条件を URL で持つ";
const ITEM_B = "準備の失敗時にログを書く";
const PR_1_URL = "https://github.com/o/r/pull/11";

/** 分割の計画のコメント。 */
function planComment(doc: unknown) {
  return `${SPLIT_PLAN_MARKER}\n分割の計画\n\n\`\`\`json\n${JSON.stringify(doc, null, 2)}\n\`\`\`\n`;
}

/** 承認のある計画。prs は PR の名前と項目の組。 */
function plan(prs: [string, string[]][]) {
  return planComment({
    approval: { by: "owner", at: "2026-12-01T10:00:00Z" },
    prs: prs.map(([name, items]) => ({ name, items })),
  });
}

/** 前の PR が Issue に投稿した結果のコメント。 */
function resultComment(pr: string, met: string[], splitPr = "pr-1") {
  return `${RESULT_MARKER}\n| 条件 | 状態 |\n| --- | --- |\n\n\`\`\`json\n${JSON.stringify({ split_pr: splitPr, pr, met })}\n\`\`\`\n`;
}

/** 分割した PR の表。指紋は結果のコメントを除いて計算する。 */
function splitRun(input: {
  comments: string[];
  splitPr?: unknown;
  rows: (base: Record<string, unknown>[]) => Record<string, unknown>[];
  changed?: string[];
}) {
  const issueData = issue({ comments: input.comments });
  const base = table({ issueData }).items.slice(0, 2);
  const tableData = {
    ...table({ issueData, items: input.rows(base) }),
    source_fingerprint: fingerprintOf(
      issueData.body,
      input.comments.filter((c) => !c.trimStart().startsWith(RESULT_MARKER)),
    ),
    ...(input.splitPr === undefined ? {} : { split_pr: input.splitPr }),
  };
  return run({
    issueData,
    tableData,
    ...(input.changed === undefined ? {} : { changed: input.changed }),
  });
}

/** 2 行目を later にする。 */
const laterB = (owner: string) => (base: Record<string, unknown>[]) => [
  base[0],
  { ...base[1], status: "later", owner },
];

test("誤検知しないことの確認: 途中の PR は、計画で後の PR に割り当てた項目を later で通すが Issue は閉じない", () => {
  const r = splitRun({
    comments: [
      plan([
        ["pr-1", [ITEM_A]],
        ["pr-2", [ITEM_B]],
      ]),
    ],
    splitPr: "pr-1",
    rows: laterB("pr-2"),
  });
  expect(r.codes).toEqual([]);
  expect(r.code).toBe(0);
  expect(r.json?.closable).toBe(false);
});

test("誤検知しないことの確認: 最後の PR は、前の PR の記録を根拠にした行を通し、Issue を閉じてよい", () => {
  const r = splitRun({
    comments: [
      plan([
        ["pr-1", [ITEM_A]],
        ["pr-2", [ITEM_B]],
      ]),
      resultComment(PR_1_URL, [ITEM_A]),
    ],
    splitPr: "pr-2",
    rows: (base) => [
      { ...base[0], strength: "read", evidence: [{ kind: "pr", ref: PR_1_URL }] },
      { ...base[1], evidence: [IMPL, TEST] },
    ],
    changed: ["src/app.js", "test/app.test.js"],
  });
  expect(r.codes).toEqual([]);
  expect(r.code).toBe(0);
  expect(r.json?.closable).toBe(true);
  // 前の PR を根拠にした行には、役割の警告を出さない（実装とテストは前の PR で確かめている）。
  expect(r.json?.warnings).toEqual([]);
});

test.each<[string, string]>([
  ["計画で別の PR に割り当てた項目", "pr-3"],
  ["この PR 自身", "pr-1"],
])("later の owner が計画と合わなければ落とす: %s", (_label, owner) => {
  const r = splitRun({
    comments: [
      plan([
        ["pr-1", [ITEM_A]],
        ["pr-2", [ITEM_B]],
        ["pr-3", []],
      ]),
    ],
    splitPr: "pr-1",
    rows: laterB(owner),
  });
  expect(r.code).toBe(1);
  expect(r.codes).toEqual(["later-not-in-plan"]);
});

test("計画で今の PR に割り当てた項目は later にできない", () => {
  const r = splitRun({
    comments: [
      plan([
        ["pr-1", [ITEM_A, ITEM_B]],
        ["pr-2", []],
      ]),
    ],
    splitPr: "pr-1",
    rows: laterB("pr-2"),
  });
  expect(r.codes).toEqual(["later-not-in-plan"]);
});

test("計画を変えたら、いちばん新しい計画だけを読む", () => {
  const comments = [
    plan([
      ["pr-1", [ITEM_A]],
      ["pr-2", [ITEM_B]],
    ]),
    plan([
      ["pr-1", [ITEM_A]],
      ["pr-3", [ITEM_B]],
    ]),
  ];
  const old = splitRun({ comments, splitPr: "pr-1", rows: laterB("pr-2") });
  expect(old.codes).toEqual(["later-not-in-plan"]);
  const latest = splitRun({ comments, splitPr: "pr-1", rows: laterB("pr-3") });
  expect(latest.code).toBe(0);
});

test("split_pr があるのに計画のコメントが無ければ落とす", () => {
  const r = splitRun({ comments: ["検査の対象を広げる"], splitPr: "pr-1", rows: laterB("pr-2") });
  expect(r.code).toBe(1);
  expect(r.codes).toEqual(expect.arrayContaining(["split-plan-missing", "owner-not-allowed"]));
});

test.each<[string, unknown]>([
  ["承認が無い", { prs: [{ name: "pr-1", items: [ITEM_A] }] }],
  ["prs が空", { approval: { by: "owner", at: "t" }, prs: [] }],
  [
    "PR の名前の重複",
    {
      approval: { by: "owner", at: "t" },
      prs: [
        { name: "pr-1", items: [ITEM_A] },
        { name: "pr-1", items: [ITEM_B] },
      ],
    },
  ],
  [
    "1 つの項目を 2 つの PR に割り当てた",
    {
      approval: { by: "owner", at: "t" },
      prs: [
        { name: "pr-1", items: [ITEM_A] },
        { name: "pr-2", items: [ITEM_A] },
      ],
    },
  ],
  [
    "items が文字列の配列でない",
    { approval: { by: "owner", at: "t" }, prs: [{ name: "pr-1", items: [1] }] },
  ],
])("読めない計画は落とす: %s", (_label, doc) => {
  const r = splitRun({ comments: [planComment(doc)], splitPr: "pr-1", rows: laterB("pr-2") });
  expect(r.code).toBe(1);
  expect(r.codes).toContain("split-plan-invalid");
});

test("json のコードブロックの無い計画のコメントは落とす", () => {
  const r = splitRun({
    comments: [`${SPLIT_PLAN_MARKER}\n- pr-1: ${ITEM_A}\n- pr-2: ${ITEM_B}\n`],
    splitPr: "pr-1",
    rows: laterB("pr-2"),
  });
  expect(r.codes).toContain("split-plan-invalid");
});

test("split_pr が計画の PR に無いか、空なら落とす", () => {
  const comments = [
    plan([
      ["pr-1", [ITEM_A]],
      ["pr-2", [ITEM_B]],
    ]),
  ];
  expect(splitRun({ comments, splitPr: "pr-9", rows: laterB("pr-2") }).codes).toContain(
    "split-pr-not-in-plan",
  );
  expect(splitRun({ comments, splitPr: "", rows: laterB("pr-2") }).codes).toContain(
    "split-pr-invalid",
  );
});

test("計画の項目に対応する行が無ければ落とす（計画の文言の書き誤り）", () => {
  const r = splitRun({
    comments: [
      plan([
        ["pr-1", [ITEM_A]],
        ["pr-2", [ITEM_B, "存在しない項目"]],
      ]),
    ],
    splitPr: "pr-1",
    rows: laterB("pr-2"),
  });
  expect(r.codes).toEqual(["split-plan-item-not-in-table"]);
});

test("前の PR を根拠にした行は、その PR の記録が無いか、記録がその項目を満たしたとしていなければ落とす", () => {
  const rows = (base: Record<string, unknown>[]) => [
    { ...base[0], strength: "read", evidence: [{ kind: "pr", ref: PR_1_URL }] },
    base[1],
  ];
  const planOnly = plan([
    ["pr-1", [ITEM_A]],
    ["pr-2", [ITEM_B]],
  ]);
  const missing = splitRun({ comments: [planOnly], splitPr: "pr-2", rows });
  expect(missing.codes).toEqual(["pr-record-missing"]);
  const other = splitRun({
    comments: [planOnly, resultComment(PR_1_URL, [ITEM_B])],
    splitPr: "pr-2",
    rows,
  });
  expect(other.codes).toEqual(["pr-record-not-met"]);
  const empty = splitRun({
    comments: [planOnly],
    splitPr: "pr-2",
    rows: (base) => [{ ...base[0], evidence: [{ kind: "pr", ref: "" }] }, base[1]],
  });
  expect(empty.codes).toContain("evidence-invalid");
});

test("split_pr の無い表では、計画があっても later を通さない", () => {
  const r = splitRun({
    comments: [
      plan([
        ["pr-1", [ITEM_A]],
        ["pr-2", [ITEM_B]],
      ]),
    ],
    rows: laterB("pr-2"),
  });
  expect(r.codes).toEqual(["owner-not-allowed"]);
});

test("計画のコメントは、コメントからの行の引用を探す先に入れない", () => {
  const r = splitRun({
    comments: [plan([["pr-1", [ITEM_A, "計画だけにある文言"]]])],
    rows: (base) => [
      ...base,
      {
        criterion: "計画だけにある文言",
        source: "comment",
        quote: "計画だけにある文言",
        status: "unmet",
      },
    ],
  });
  expect(r.codes).toEqual(expect.arrayContaining(["quote-not-found"]));
});

test("表を書いた後に計画を変えたら、古い表として落とす", () => {
  const issueData = issue({ comments: [plan([["pr-1", [ITEM_A, ITEM_B]]])] });
  const stale = table({
    issueData: issue({
      comments: [
        plan([
          ["pr-1", [ITEM_A]],
          ["pr-2", [ITEM_B]],
        ]),
      ],
    }),
    items: table().items.slice(0, 2),
  });
  const r = run({ issueData, tableData: { ...stale, split_pr: "pr-1" } });
  expect(r.codes).toContain("stale-issue");
});

test("前の PR の根拠にこの PR の根拠を足した行は、足した根拠の役割を確かめる", () => {
  const r = splitRun({
    comments: [
      plan([
        ["pr-1", [ITEM_A]],
        ["pr-2", [ITEM_B]],
      ]),
      resultComment(PR_1_URL, [ITEM_A]),
    ],
    splitPr: "pr-2",
    rows: (base) => [
      { ...base[0], strength: "read", evidence: [{ kind: "pr", ref: PR_1_URL }, IMPL] },
      { ...base[1], evidence: [IMPL, TEST] },
    ],
    changed: ["src/app.js", "test/app.test.js"],
  });
  expect(r.codes).toEqual(["test-missing"]);
});

test("later の owner は、計画の並びでこの PR より前の PR にできない", () => {
  const r = splitRun({
    comments: [
      plan([
        ["pr-1", [ITEM_B]],
        ["pr-2", [ITEM_A]],
      ]),
    ],
    splitPr: "pr-2",
    rows: laterB("pr-1"),
  });
  expect(r.codes).toEqual(["later-not-in-plan"]);
});

test("split_pr の無い表では、前の PR の根拠を使えない", () => {
  const r = splitRun({
    comments: [resultComment(PR_1_URL, [ITEM_A])],
    rows: (base) => [
      { ...base[0], strength: "read", evidence: [{ kind: "pr", ref: PR_1_URL }] },
      base[1],
    ],
  });
  expect(r.codes).toEqual(["pr-evidence-without-split"]);
});

test("この PR 自身の記録を前の PR の根拠にできない", () => {
  const r = splitRun({
    comments: [
      plan([
        ["pr-1", [ITEM_A]],
        ["pr-2", [ITEM_B]],
      ]),
      resultComment(PR_1_URL, [ITEM_A], "pr-2"),
    ],
    splitPr: "pr-2",
    rows: (base) => [
      { ...base[0], strength: "read", evidence: [{ kind: "pr", ref: PR_1_URL }] },
      { ...base[1], evidence: [IMPL, TEST] },
    ],
    changed: ["src/app.js", "test/app.test.js"],
  });
  expect(r.codes).toEqual(["pr-record-not-earlier"]);
});

test("結果のコメントの記録は、先に別の json のコードブロックがあっても読み、同じ PR は最後の記録を使う", () => {
  const rows = (base: Record<string, unknown>[]) => [
    { ...base[0], strength: "read", evidence: [{ kind: "pr", ref: PR_1_URL }] },
    { ...base[1], evidence: [IMPL, TEST] },
  ];
  const planAB = plan([
    ["pr-1", [ITEM_A]],
    ["pr-2", [ITEM_B]],
  ]);
  const withOutput = resultComment(PR_1_URL, [ITEM_A]).replace(
    "\n\n```json",
    '\n\n```json\n{"output": 1}\n```\n\n```json',
  );
  const ok = splitRun({
    comments: [planAB, withOutput],
    splitPr: "pr-2",
    rows,
    changed: ["src/app.js", "test/app.test.js"],
  });
  expect(ok.codes).toEqual([]);
  const redone = splitRun({
    comments: [planAB, resultComment(PR_1_URL, [ITEM_A]), resultComment(PR_1_URL, [])],
    splitPr: "pr-2",
    rows,
    changed: ["src/app.js", "test/app.test.js"],
  });
  expect(redone.codes).toEqual(["pr-record-not-met"]);
});
