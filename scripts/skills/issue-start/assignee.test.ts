// issue-start に同梱する assignee.sh（担当者を確かめ、空なら自分を割り当てて、読み直す）の回帰テスト。
//
// | 軸                   | 値                                                                          |
// | -------------------- | --------------------------------------------------------------------------- |
// | 1 回目の担当者        | 空 / 自分だけ / 自分以外 / 自分の login を前方に含む別の login / ack した login |
// | 読み直した担当者      | 自分だけ / 自分が付いていない / 自分以外も付いた / ack した login だけが増えた  |
// | 取得                 | 成功 / 自分の login の失敗 / 担当者の失敗 / 読み直しの失敗 / 割り当ての失敗     |
// | 引数                 | 正しい / 数が足りない / --ack の値が無い / 未知のオプション / 番号が数字でない   |
import { test, expect } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { runScript, setupFakeGh } from "./issue-scripts-fake-gh.ts";

const SCRIPT = "assignee.sh";
const list = (...logins: string[]) => ({ assignees: logins.map((login) => ({ login })) });

function run(
  first: string[],
  reread: string[] | null,
  opts: { me?: string; fail?: string[]; args?: string[] } = {},
) {
  const responses: Record<string, unknown> = {
    user: { login: opts.me ?? "bob" },
    "assignees-1": list(...first),
  };
  if (reread) responses["assignees-2"] = list(...reread);
  const dir = setupFakeGh("assignee-", responses, opts.fail ?? []);
  const r = runScript(SCRIPT, dir, ["o/r", "12", ...(opts.args ?? [])]);
  const edited = existsSync(join(dir, "edited")) ? readFileSync(join(dir, "edited"), "utf8") : "";
  return { ...r, edited };
}

test("担当者が空なら自分を割り当て、読み直して自分だけなら exit 0", () => {
  const r = run([], ["bob"]);
  expect(r.status).toBe(0);
  expect(r.stdout).toBe("assignee=bob\n");
  expect(r.edited).toContain("issue edit 12 --repo o/r --add-assignee @me");
});

test("既に自分だけが付いていれば、割り当てを送らずに exit 0", () => {
  const r = run(["bob"], ["bob"]);
  expect(r.status).toBe(0);
  expect(r.edited).toBe("");
});

test.each([
  [["alice"], "alice"],
  [["bob", "alice"], "alice"],
  // 自分の login を前方に含む別の login は、自分として扱わない
  [["bobby"], "bobby"],
  [["alice", "carol"], "alice,carol"],
])("割り当てる前に自分以外（%j）が付いていたら、割り当てずに exit 2", (first, others) => {
  const r = run(first, null);
  expect(r.status).toBe(2);
  expect(r.stdout).toBe(`others=${others}\n`);
  expect(r.edited).toBe("");
});

test("--ack で渡した login は自分以外から除き、割り当てて読み直す", () => {
  const r = run(["alice"], ["alice", "bob"], { args: ["--ack", "alice"] });
  expect(r.status).toBe(0);
  expect(r.edited).toContain("--add-assignee @me");
});

test("--ack で渡していない login は、ack があっても止める", () => {
  const r = run(["alice", "carol"], null, { args: ["--ack", "alice"] });
  expect(r.status).toBe(2);
  expect(r.stdout).toBe("others=carol\n");
});

test("割り当てた後に自分以外も付いていたら exit 3（自分は外さない）", () => {
  const r = run([], ["bob", "alice"]);
  expect(r.status).toBe(3);
  expect(r.stdout).toBe("others=alice\n");
  expect(r.edited).not.toContain("--remove-assignee");
});

test("ack した login だけが増えていたら、読み直しでも止めない", () => {
  const r = run([], ["bob", "alice"], { args: ["--ack", "alice"] });
  expect(r.status).toBe(0);
});

test("割り当ての終了コードが 0 でも、読み直して自分が付いていなければ exit 1", () => {
  const r = run([], []);
  expect(r.status).toBe(1);
  expect(r.stderr).toContain("割り当てが成立していない");
});

test.each([
  ["user", "自分の login を取得できない"],
  ["assignees-1", "担当者を取得できない"],
  ["assignees-2", "担当者を読み直せない"],
  ["edit", "割り当てられない"],
])("%s の取得に失敗したら、担当者なしとして扱わず exit 1", (failing, message) => {
  const r = run([], ["bob"], { fail: [failing] });
  expect(r.status).toBe(1);
  expect(r.stderr).toContain(message);
});

test.each([[["--ack"]], [["--ack", ""]], [["--force"]], [["extra"]]])(
  "引数が誤っていたら exit 64: %j",
  (args) => {
    const r = run([], ["bob"], { args });
    expect(r.status).toBe(64);
    expect(r.edited).toBe("");
  },
);

test("番号が数字でなければ exit 64", () => {
  const dir = setupFakeGh("assignee-", {});
  expect(runScript(SCRIPT, dir, ["o/r", "x"]).status).toBe(64);
  expect(runScript(SCRIPT, dir, ["o/r"]).status).toBe(64);
});
