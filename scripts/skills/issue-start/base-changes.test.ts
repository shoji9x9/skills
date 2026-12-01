// issue-start に同梱する base-changes.sh（createdAt の時点のベースの先端から、ベースに入った commit を出す）の回帰テスト。
//
// 一時ディレクトリに origin（bare）と clone を作り、commit の日時を決めて実際の git で確かめる。
//
// | 軸                 | 値                                                                   |
// | ------------------ | -------------------------------------------------------------------- |
// | createdAt の位置    | 最初の commit より前（先端を特定できない）/ 途中 / 最後の commit より後 |
// | ローカルの追跡 ref  | origin と同じ / 古い（clone の後に origin が進んだ）                    |
// | パス               | 渡さない / 触れた commit がある / 触れた commit が無い                  |
// | fetch              | 成功 / origin が無い / ベースブランチが無い                             |
// | 引数               | 正しい / 足りない / 空 / - で始まるベースブランチ                      |
import { test, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir } from "../../lib/testing/test-tmpdir.ts";
import { CHILD_TIMEOUT_MS } from "../../lib/testing/child-timeout.ts";
import { runScript, runScriptAt } from "./issue-scripts-fake-gh.ts";

const SCRIPT = "base-changes.sh";

function git(cwd: string, args: string[], date?: string) {
  const env = {
    ...process.env,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.com",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.com",
    ...(date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {}),
  };
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env, timeout: CHILD_TIMEOUT_MS });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

function commit(
  work: string,
  { file, subject, date }: { file: string; subject: string; date: string },
) {
  appendFileSync(join(work, file), `${subject}\n`);
  git(work, ["add", "."]);
  git(work, ["commit", "-q", "--no-verify", "-m", subject], date);
  git(work, ["push", "-q", "origin", "HEAD:main"]);
}

// origin に 3 つの commit（1 日・3 日・5 日）を置き、clone は最初の commit の後で作る（追跡 ref が古い）
function setup() {
  const dir = makeTempDir("base-changes-");
  const origin = join(dir, "origin.git");
  const work = join(dir, "work");
  const clone = join(dir, "clone");
  git(dir, ["init", "-q", "--bare", "-b", "main", origin]);
  git(dir, ["init", "-q", "-b", "main", work]);
  git(work, ["remote", "add", "origin", origin]);
  commit(work, { file: "a.txt", subject: "first", date: "2026-01-01T00:00:00Z" });
  git(dir, ["clone", "-q", origin, clone]);
  commit(work, { file: "b.txt", subject: "second", date: "2026-01-03T00:00:00Z" });
  commit(work, { file: "a.txt", subject: "third", date: "2026-01-05T00:00:00Z" });
  return { dir, clone };
}

const subjects = (stdout: string) =>
  stdout
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((l) => l.replace(/^[0-9a-f]+ /, ""));

test("fetch してから、createdAt の時点の先端より後に入った commit を出す（追跡 ref が古くても）", () => {
  const { dir, clone } = setup();
  const r = runScriptAt({ name: SCRIPT, dir, args: ["main", "2026-01-02T00:00:00Z"], cwd: clone });
  expect(r.status).toBe(0);
  expect(subjects(r.stdout)).toEqual(["third", "second"]);
  expect(r.stderr).toMatch(/^tip=[0-9a-f]{40}$/m);
});

test("最後の commit より後の createdAt なら 0 行で exit 0", () => {
  const { dir, clone } = setup();
  const r = runScriptAt({ name: SCRIPT, dir, args: ["main", "2026-02-01T00:00:00Z"], cwd: clone });
  expect(r.status).toBe(0);
  expect(r.stdout).toBe("");
});

test("パスを渡すと、そのパスに触れた commit に絞る", () => {
  const { dir, clone } = setup();
  expect(
    subjects(
      runScriptAt({
        name: SCRIPT,
        dir,
        args: ["main", "2026-01-02T00:00:00Z", "a.txt"],
        cwd: clone,
      }).stdout,
    ),
  ).toEqual(["third"]);
  const none = runScriptAt({
    name: SCRIPT,
    dir,
    args: ["main", "2026-01-02T00:00:00Z", "c.txt"],
    cwd: clone,
  });
  expect(none.status).toBe(0);
  expect(none.stdout).toBe("");
});

test("最初の commit より前の createdAt は、先端を特定できないので 0 行にせず exit 1", () => {
  const { dir, clone } = setup();
  const r = runScriptAt({ name: SCRIPT, dir, args: ["main", "2025-12-01T00:00:00Z"], cwd: clone });
  expect(r.status).toBe(1);
  expect(r.stdout).toBe("");
  expect(r.stderr).toContain("先端を特定できない");
});

test.each([
  ["main", "origin を外す"],
  ["develop", "無いブランチ"],
])("fetch できなければ exit 1（%s・%s）", (base, kind) => {
  const { dir, clone } = setup();
  if (kind === "origin を外す")
    git(clone, ["remote", "set-url", "origin", join(dir, "missing.git")]);
  const r = runScriptAt({ name: SCRIPT, dir, args: [base, "2026-01-02T00:00:00Z"], cwd: clone });
  expect(r.status).toBe(1);
  expect(r.stderr).toContain("fetch できない");
});

test.each([
  [["main"]],
  [["", "2026-01-02T00:00:00Z"]],
  [["main", ""]],
  [["--upload-pack=x", "2026-01-02T00:00:00Z"]],
])("引数が誤っていたら exit 2: %j", (args) => {
  const dir = makeTempDir("base-changes-");
  expect(runScript(SCRIPT, dir, args).status).toBe(2);
});
