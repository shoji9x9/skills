// issue-start に同梱する cross-references.sh（着手した Issue を参照する Issue と PR から、番号を含む行を出す）の回帰テスト。
//
// | 軸             | 値                                                                                    |
// | -------------- | ------------------------------------------------------------------------------------- |
// | 参照元         | 無い / Issue / PR / 閉じたもの / 別のリポジトリ / 同じ参照元のイベントが 2 件            |
// | timeline の種類 | cross-referenced / それ以外（mentioned など）                                          |
// | 行の形         | #12 / #12 の後に区切り / 行末の #12 / #123（後ろに数字）/ abc#12（前に英数字）           |
// |                | / o/r#12（別のリポジトリからの参照）/ o/r#123                                           |
// |                | / issues/12 の URL / pull/12 の URL / issues/120 の URL / CRLF の改行                   |
// | 行の置き場所   | 本文 / コメント / どちらにも無い / 本文が null                                          |
// | 取得           | 成功 / timeline の失敗 / 本文の失敗 / コメントの失敗                                     |
// | 引数           | 正しい / 数が違う / 番号が数字でない / リポジトリの形が違う                               |
import { test, expect } from "vitest";
import { runScript, setupFakeGh } from "./issue-scripts-fake-gh.ts";

const SCRIPT = "cross-references.sh";

type Src = { repo?: string; number: number; pr?: boolean; state?: string };
const event = (s: Src, kind = "cross-referenced") => ({
  event: kind,
  source: {
    type: "issue",
    issue: {
      number: s.number,
      state: s.state ?? "open",
      html_url: `https://github.com/${s.repo ?? "o/r"}/${s.pr ? "pull" : "issues"}/${s.number}`,
      repository: { full_name: s.repo ?? "o/r" },
      ...(s.pr ? { pull_request: { url: "x" } } : {}),
    },
  },
});
const comment = (id: number, body: string | null, src = "o/r/issues/5") => ({
  html_url: `https://github.com/${src}#issuecomment-${id}`,
  body,
});

test("参照元が無ければ「参照元なし」を出して exit 0。cross-referenced 以外のイベントは数えない", () => {
  const dir = setupFakeGh("xref-", {
    timeline: [{ event: "labeled" }, { event: "mentioned" }],
  });
  const r = runScript(SCRIPT, dir, ["o/r", "12"]);
  expect(r.status).toBe(0);
  expect(r.stdout).toBe("参照元なし\n");
});

test("本文とコメントから番号を含む行だけを出し、前後に英数字が続く形は選ばない", () => {
  const body = [
    "## 割り当て",
    "#12・#13 で扱う: A と B",
    "#123 で扱う: C",
    "abc#12 は別の記法",
    "o/r#12 で扱う: D",
    "o/r#123 は選ばない",
    "見出しの後ろ #12",
    "詳しくは https://github.com/o/r/issues/12) を見る",
    "別の https://github.com/o/r/issues/120 は選ばない",
    "PR は https://github.com/o/r/pull/12#discussion で",
  ].join("\r\n");
  const dir = setupFakeGh("xref-", {
    timeline: [event({ number: 5 })],
    "issue-o-r-issues-5": { body },
    "comments-o-r-issues-5": [
      comment(1, "Y は #12 で扱う"),
      comment(2, "関係の無いコメント #1234"),
      comment(3, null),
    ],
  });
  const r = runScript(SCRIPT, dir, ["o/r", "12"]);
  expect(r.stderr).toBe("");
  expect(r.status).toBe(0);
  expect(r.stdout.split("\n")).toEqual([
    "=== o/r#5 issue open https://github.com/o/r/issues/5",
    "body: #12・#13 で扱う: A と B",
    "body: o/r#12 で扱う: D",
    "body: 見出しの後ろ #12",
    "body: 詳しくは https://github.com/o/r/issues/12) を見る",
    "body: PR は https://github.com/o/r/pull/12#discussion で",
    "comment https://github.com/o/r/issues/5#issuecomment-1: Y は #12 で扱う",
    "",
  ]);
});

test("PR・閉じたもの・別のリポジトリの参照元も挙げ、同じ参照元は 1 回だけ出す。番号を含む行が無ければそう出す", () => {
  const dir = setupFakeGh("xref-", {
    timeline: [
      event({ number: 7, pr: true, state: "closed" }),
      event({ number: 7, pr: true, state: "closed" }),
      event({ repo: "x/y", number: 3 }),
    ],
    "issue-o-r-issues-7": { body: "Refs #12" },
    "comments-o-r-issues-7": [],
    "issue-x-y-issues-3": { body: null },
    "comments-x-y-issues-3": [],
  });
  const r = runScript(SCRIPT, dir, ["o/r", "12"]);
  expect(r.status).toBe(0);
  expect(r.stdout.split("\n")).toEqual([
    "=== o/r#7 pr closed https://github.com/o/r/pull/7",
    "body: Refs #12",
    "=== x/y#3 issue open https://github.com/x/y/issues/3",
    "（番号を含む行が無い）",
    "",
  ]);
});

test.each([
  ["timeline", "timeline を取得できない"],
  ["issue-o-r-issues-5", "本文を取得できない"],
  ["comments-o-r-issues-5", "コメントを取得できない"],
])("%s の取得に失敗したら、参照元なしとして扱わず exit 1", (failing, message) => {
  const dir = setupFakeGh(
    "xref-",
    {
      timeline: [event({ number: 5 })],
      "issue-o-r-issues-5": { body: "#12" },
      "comments-o-r-issues-5": [],
    },
    [failing],
  );
  const r = runScript(SCRIPT, dir, ["o/r", "12"]);
  expect(r.status).toBe(1);
  expect(r.stdout).not.toContain("参照元なし");
  expect(r.stderr).toContain(message);
});

test.each([[["o/r"]], [["o/r", "12", "x"]], [["o/r", "12a"]], [["o/r", "0"]], [["or", "12"]]])(
  "引数が誤っていたら exit 2: %j",
  (args) => {
    const dir = setupFakeGh("xref-", {});
    const r = runScript(SCRIPT, dir, args);
    expect(r.status).toBe(2);
  },
);
