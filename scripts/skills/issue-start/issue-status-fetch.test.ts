// issue-start に同梱する issue-status.sh（Issue の status を In progress にする）と
// fetch-issue.sh（受け入れ条件の検査に渡す issue.json・issue-html.json を書く）の回帰テスト。
//
// issue-status.sh
// | 軸               | 値                                                                        |
// | ---------------- | ------------------------------------------------------------------------- |
// | 今の status      | 無い / Todo / In progress / In review / Done                               |
// | 設定できるか      | true / false / In progress の status が無い / planningStatuses が null      |
// | 設定した後の応答  | In progress / それ以外                                                     |
// | 取得             | 成功 / 一覧の失敗 / Issue の失敗 / 設定の失敗                               |
// | ホスト           | github.com / --hostname を渡す                                             |
//
// fetch-issue.sh
// | 軸   | 値                                                     |
// | ---- | ------------------------------------------------------ |
// | 取得 | 成功 / gh issue view の失敗 / bodyHTML の失敗            |
// | 引数 | 正しい / 数が違う / 出力ディレクトリが無い               |
import { test, expect } from "vitest";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { runScript, setupFakeGh } from "./issue-scripts-fake-gh.ts";

const statuses = (names: string[] | null) => ({
  data: {
    repository: {
      planningStatuses:
        names === null
          ? null
          : {
              nodes: names.map((name, i) => ({ id: `S${i}`, name })),
              pageInfo: { hasNextPage: false },
            },
    },
  },
});
const issueStatus = (current: string | null, canSet = true) => ({
  data: {
    repository: {
      issue: { id: "I1", viewerCanSetStatus: canSet, status: current ? { name: current } : null },
    },
  },
});
const setResult = (name: string) => ({ data: { setIssueStatus: { issue: { status: { name } } } } });
const ALL = ["Todo", "In progress", "In review", "Done"];

function runStatus(
  opts: {
    names?: string[] | null;
    current?: string | null;
    canSet?: boolean;
    after?: string;
    fail?: string[];
    args?: string[];
  } = {},
) {
  const dir = setupFakeGh(
    "issue-status-",
    {
      statuses: statuses(opts.names === undefined ? ALL : opts.names),
      "issue-status": issueStatus(
        opts.current === undefined ? "Todo" : opts.current,
        opts.canSet ?? true,
      ),
      set: setResult(opts.after ?? "In progress"),
    },
    opts.fail ?? [],
  );
  const r = runScript("issue-status.sh", dir, ["o/r", "12", ...(opts.args ?? [])]);
  const setLog = existsSync(join(dir, "set.log")) ? readFileSync(join(dir, "set.log"), "utf8") : "";
  const calls = existsSync(join(dir, "calls.log"))
    ? readFileSync(join(dir, "calls.log"), "utf8")
    : "";
  return { ...r, setLog, calls };
}

test.each([["Todo"], [null], ["Backlog"]])(
  "status が %s なら In progress にして exit 0",
  (current) => {
    const r = runStatus({ current });
    expect(r.status).toBe(0);
    expect(r.setLog).toContain("statusId:$status");
    expect(r.setLog).toContain("status=S1");
  },
);

test("既に In progress なら設定せずに exit 0", () => {
  const r = runStatus({ current: "In progress" });
  expect(r.status).toBe(0);
  expect(r.setLog).toBe("");
});

test.each([["In review"], ["Done"]])("status が %s なら In progress に戻さず exit 1", (current) => {
  const r = runStatus({ current });
  expect(r.status).toBe(1);
  expect(r.setLog).toBe("");
  expect(r.stderr).toContain(`今の status が ${current}`);
});

test.each([
  [{ canSet: false }, "status を使えない"],
  [{ names: ["Todo", "Done"] }, "status を使えない"],
  [{ names: null }, "status を使えない"],
  [{ after: "Todo" }, "設定した後の status が Todo"],
  [{ fail: ["statuses"] }, "status の API を使えない"],
  [{ fail: ["issue-status"] }, "Issue の status を取得できない"],
  [{ fail: ["set"] }, "setIssueStatus が失敗した"],
])("設定しなかったら理由を出して exit 1: %j", (opts, message) => {
  const r = runStatus(opts);
  expect(r.status).toBe(1);
  expect(r.stderr).toContain(message);
});

test("--hostname を渡すと、すべての gh api graphql に付ける", () => {
  const r = runStatus({ args: ["--hostname", "ghe.example.com"] });
  expect(r.status).toBe(0);
  const graphql = r.calls.split("\n").filter((l) => l.startsWith("api graphql"));
  expect(graphql).toHaveLength(3);
  for (const l of graphql) expect(l).toContain("--hostname ghe.example.com");
});

test.each([[["--hostname"]], [["--host", "x"]], [["--hostname", ""]]])(
  "引数が誤っていたら exit 2: %j",
  (args) => {
    expect(runStatus({ args }).status).toBe(2);
  },
);

const ISSUE = { number: 12, url: "u", title: "t", body: "b", comments: [] };
const HTML = { data: { repository: { issue: { body: "b", bodyHTML: "<p>b</p>" } } } };

function setupFetch(fail: string[] = []) {
  const dir = setupFakeGh("fetch-issue-", { issue: ISSUE, html: HTML }, fail);
  // 偽の gh の応答（issue.json）と同じディレクトリに書かせない
  const out = join(dir, "out");
  mkdirSync(out);
  return { dir, out };
}

test("issue.json と issue-html.json を書いて、そのパスを出す", () => {
  const { dir, out } = setupFetch();
  const r = runScript("fetch-issue.sh", dir, ["o/r", "12", out]);
  expect(r.status).toBe(0);
  expect(JSON.parse(readFileSync(join(out, "issue.json"), "utf8"))).toEqual(ISSUE);
  expect(JSON.parse(readFileSync(join(out, "issue-html.json"), "utf8"))).toEqual({
    body: "b",
    bodyHTML: "<p>b</p>",
  });
  expect(r.stdout).toBe(`${join(out, "issue.json")}\n${join(out, "issue-html.json")}\n`);
  expect(readFileSync(join(dir, "calls.log"), "utf8")).toContain(
    "issue view 12 --repo o/r --json number,url,title,body,comments",
  );
});

test.each([["issue"], ["html"]])(
  "%s の取得に失敗したら、書きかけのファイルを消して exit 1",
  (failing) => {
    const { dir, out } = setupFetch([failing]);
    const r = runScript("fetch-issue.sh", dir, ["o/r", "12", out]);
    expect(r.status).toBe(1);
    expect(existsSync(join(out, "issue.json"))).toBe(false);
    expect(existsSync(join(out, "issue-html.json"))).toBe(false);
  },
);

test.each([[["o/r", "12"]], [["o/r", "x", "."]], [["o/r", "12", "/nonexistent-dir"]]])(
  "引数が誤っていたら exit 2: %j",
  (args) => {
    const dir = setupFakeGh("fetch-issue-", {});
    expect(runScript("fetch-issue.sh", dir, args).status).toBe(2);
  },
);
