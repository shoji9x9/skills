// archive.sh が、merge 済みの PR のブランチだけを local と remote から消し、それ以外を残すこと（Issue #1278）。
//
// fixture は、使い捨ての bare リポジトリを origin にしたクローンである。gh は偽の CLI に差し替え、PR の一覧を環境変数で渡す。
// 状態の軸は次の 5 つである。
// - ブランチの名前（feature/・それ以外・detached）
// - PR の一覧（取得の失敗・0 件・open・merged・merged と open・closed だけ・名前が前方一致する別の PR）
// - commit していない変更の有無
// - base への取り込み（済み・未・fetch の失敗）
// - remote のブランチの有無
import { expect, test } from "vitest";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "../lib/testing/test-tmpdir.ts";
import { CHILD_TIMEOUT_MS } from "../lib/testing/child-timeout.ts";

const script = join(dirname(fileURLToPath(import.meta.url)), "archive.sh");
const BRANCH = "feature/12-sample";

function git(cwd: string, ...args: string[]): string {
  const res = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
    timeout: CHILD_TIMEOUT_MS,
    cwd,
    encoding: "utf8",
  });
  if (res.status !== 0) throw new Error(`git ${args.join(" ")}: ${res.stderr}`);
  return res.stdout;
}

function commitFile(repo: string, name: string) {
  writeFileSync(join(repo, name), `${name}\n`);
  git(repo, "add", name);
  git(repo, "commit", "--quiet", "-m", name);
}

/** origin（bare）と、main と BRANCH を push したクローン。BRANCH を checkout している。 */
function makeRepo() {
  const root = makeTempDir("orca-archive-");
  const origin = join(root, "origin.git");
  const repo = join(root, "repo");
  const bin = join(root, "bin");
  mkdirSync(bin);
  git(root, "init", "--quiet", "--bare", "--initial-branch=main", origin);
  git(root, "clone", "--quiet", origin, repo);
  git(repo, "checkout", "--quiet", "-b", "main");
  commitFile(repo, "a.txt");
  git(repo, "push", "--quiet", "origin", "main");
  git(repo, "checkout", "--quiet", "-b", BRANCH);
  commitFile(repo, "b.txt");
  git(repo, "push", "--quiet", "origin", BRANCH);
  // 偽の gh。PR の一覧は FAKE_GH_PRS で、終了コードは FAKE_GH_RC で決める。
  writeFileSync(
    join(bin, "gh"),
    '#!/bin/sh\necho "$*" >>"$FAKE_GH_LOG"\nprintf \'%s\' "$FAKE_GH_PRS"\nexit "${FAKE_GH_RC:-0}"\n',
  );
  chmodSync(join(bin, "gh"), 0o755);
  return { root, origin, repo, bin };
}

type Repo = ReturnType<typeof makeRepo>;

/** BRANCH を origin の main に merge commit で取り込む（GitHub の通常のマージと同じ形）。 */
function mergeIntoOriginMain(fx: Repo) {
  const other = join(fx.root, "other");
  git(fx.root, "clone", "--quiet", fx.origin, other);
  git(other, "merge", "--quiet", "--no-ff", "-m", "merge", `origin/${BRANCH}`);
  git(other, "push", "--quiet", "origin", "main");
}

function pr(state: string, headRefName = BRANCH, number = 7) {
  return { number, state, headRefName, baseRefName: "main", isCrossRepository: false };
}

function run(fx: Repo, prs: unknown[], env: NodeJS.ProcessEnv = {}) {
  const res = spawnSync("bash", [script], {
    timeout: CHILD_TIMEOUT_MS,
    cwd: fx.repo,
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${fx.bin}:${process.env.PATH}`,
      ORCA_WORKTREE_PATH: fx.repo,
      // Orca の中でテストを実行しても、Orca の primary checkout と比べないようにする。
      ORCA_ROOT_PATH: "",
      FAKE_GH_PRS: JSON.stringify(prs),
      FAKE_GH_LOG: join(fx.root, "gh.log"),
      ...env,
    },
  });
  return { ...res, out: `${res.stdout}${res.stderr}` };
}

function localBranches(repo: string): string[] {
  return git(repo, "branch", "--format=%(refname:short)").split("\n").filter(Boolean);
}

function remoteHas(fx: Repo, branch: string): boolean {
  return git(fx.origin, "branch", "--format=%(refname:short)").split("\n").includes(branch);
}

function expectKept(fx: Repo) {
  expect(localBranches(fx.repo)).toContain(BRANCH);
  expect(remoteHas(fx, BRANCH)).toBe(true);
}

test("merge 済みの PR で、commit がすべて取り込まれていれば、local と remote のブランチを消す", () => {
  const fx = makeRepo();
  mergeIntoOriginMain(fx);
  const res = run(fx, [pr("MERGED")]);
  expect(res.status, res.out).toBe(0);
  expect(localBranches(fx.repo)).not.toContain(BRANCH);
  expect(remoteHas(fx, BRANCH)).toBe(false);
});

test("merge 済みで remote のブランチが既に無ければ、local だけを消して 0 で終わる", () => {
  const fx = makeRepo();
  mergeIntoOriginMain(fx);
  git(fx.repo, "push", "--quiet", "origin", "--delete", BRANCH);
  const res = run(fx, [pr("MERGED")]);
  expect(res.status, res.out).toBe(0);
  expect(res.out).toContain("既に無い");
  expect(localBranches(fx.repo)).not.toContain(BRANCH);
});

test("merge 済みでも、remote のブランチが local と違う commit を指せば、remote のブランチを残す", () => {
  const fx = makeRepo();
  mergeIntoOriginMain(fx);
  const other = join(fx.root, "other2");
  git(fx.root, "clone", "--quiet", "--branch", BRANCH, fx.origin, other);
  commitFile(other, "d.txt");
  git(other, "push", "--quiet", "origin", BRANCH);
  const res = run(fx, [pr("MERGED")]);
  expect(res.status, res.out).toBe(0);
  expect(localBranches(fx.repo)).not.toContain(BRANCH);
  expect(remoteHas(fx, BRANCH)).toBe(true);
});

test.each([
  ["PR が無い", []],
  ["open の PR だけ", [pr("OPEN")]],
  ["closed の PR だけ", [pr("CLOSED")]],
  ["merge 済みと open の PR がある", [pr("MERGED"), pr("OPEN", BRANCH, 8)]],
  ["merge 済みの PR は名前が前方一致する別のブランチ", [pr("MERGED", `${BRANCH}-2`)]],
  ["merge 済みの PR は fork の同じ名前のブランチ", [{ ...pr("MERGED"), isCrossRepository: true }]],
])("%s なら、local と remote のブランチを残して 0 で終わる", (_name, prs) => {
  const fx = makeRepo();
  mergeIntoOriginMain(fx);
  const res = run(fx, prs);
  expect(res.status, res.out).toBe(0);
  expectKept(fx);
});

test("merge 済みでも、merge の後に足した commit があれば、ブランチを残す", () => {
  const fx = makeRepo();
  mergeIntoOriginMain(fx);
  commitFile(fx.repo, "c.txt");
  const res = run(fx, [pr("MERGED")]);
  expect(res.status, res.out).toBe(0);
  expect(res.out).toContain("取り込まれていない commit");
  expectKept(fx);
});

test("merge 済みでも、commit していない変更があれば、何も消さずに 0 以外で終わる", () => {
  const fx = makeRepo();
  mergeIntoOriginMain(fx);
  writeFileSync(join(fx.repo, "a.txt"), "changed\n");
  const res = run(fx, [pr("MERGED")]);
  expect(res.status, res.out).toBe(1);
  expect(res.out).toContain("commit していない変更");
  expectKept(fx);
});

/** git を包み、サブコマンドが trigger のときに、実行の後で action（シェルの文）を実行する。エージェントが途中で変えた状態を作る。 */
function wrapGit(fx: Repo, trigger: string, action: string) {
  const realGit = spawnSync("sh", ["-c", "command -v git"], {
    timeout: CHILD_TIMEOUT_MS,
    encoding: "utf8",
  }).stdout.trim();
  writeFileSync(
    join(fx.bin, "git"),
    `#!/bin/sh\n"${realGit}" "$@"\nrc=$?\nif [ "$1" = ${trigger} ]; then ${action.replaceAll("GIT", `"${realGit}"`)}; fi\nexit $rc\n`,
  );
  chmodSync(join(fx.bin, "git"), 0o755);
}

test.each([["merge-base"], ["ls-remote"]])(
  "%s の後にブランチへ commit されていれば、local のブランチを消さずに 0 以外で終わる",
  (trigger) => {
    const fx = makeRepo();
    mergeIntoOriginMain(fx);
    wrapGit(
      fx,
      trigger,
      "GIT -c user.name=t -c user.email=t@example.com commit --quiet --allow-empty -m late",
    );
    const res = run(fx, [pr("MERGED")]);
    expect(res.status, res.out).not.toBe(0);
    expect(localBranches(fx.repo)).toContain(BRANCH);
    expect(git(fx.repo, "log", "-1", "--format=%s", BRANCH).trim()).toBe("late");
  },
);

test("最初に確かめた後に運んだファイルが変えられれば、ブランチを消さずに 0 以外で終わる", () => {
  const fx = makeRepo();
  const wt = makeWorktree(fx, "original\n");
  git(fx.repo, "push", "--quiet", "origin", "main");
  wrapGit(fx, "fetch", `printf 'late\\n' >"${join(wt, "local.json")}"`);
  const res = run(fx, [{ ...pr("MERGED"), headRefName: "feature/13-wt" }], {
    ORCA_WORKTREE_PATH: wt,
  });
  expect(res.status, res.out).toBe(1);
  expect(res.out).toContain("local.json");
  expect(localBranches(fx.repo)).toContain("feature/13-wt");
});

test("remote のブランチを消せなければ、local のブランチも残して 0 以外で終わる", () => {
  const fx = makeRepo();
  mergeIntoOriginMain(fx);
  git(fx.origin, "config", "receive.denyDeletes", "true");
  const res = run(fx, [pr("MERGED")]);
  expect(res.status, res.out).not.toBe(0);
  expectKept(fx);
});

/** fx.repo を primary checkout にし、.worktreeinclude で local.json を運んだワークスペースを作る。 */
function makeWorktree(fx: Repo, copied: string) {
  git(fx.repo, "checkout", "--quiet", "main");
  writeFileSync(join(fx.repo, ".gitignore"), "local.json\n");
  writeFileSync(join(fx.repo, ".worktreeinclude"), "# comment\nlocal.json\n");
  git(fx.repo, "add", ".gitignore", ".worktreeinclude");
  git(fx.repo, "commit", "--quiet", "-m", "include");
  writeFileSync(join(fx.repo, "local.json"), "original\n");
  const wt = join(fx.root, "wt");
  git(fx.repo, "worktree", "add", "--quiet", "-b", "feature/13-wt", wt);
  writeFileSync(join(wt, "local.json"), copied);
  return wt;
}

test("運んだファイルが primary checkout と違えば、ワークスペースを削除させずに 0 以外で終わる", () => {
  const fx = makeRepo();
  const wt = makeWorktree(fx, "changed\n");
  const res = run(fx, [], { ORCA_WORKTREE_PATH: wt });
  expect(res.status, res.out).toBe(1);
  expect(res.out).toContain("local.json");
});

test("ワークスペースの .worktreeinclude を消していても、primary checkout の一覧で運んだファイルを確かめる", () => {
  const fx = makeRepo();
  const wt = makeWorktree(fx, "changed\n");
  rmSync(join(wt, ".worktreeinclude"));
  const res = run(fx, [], { ORCA_WORKTREE_PATH: wt });
  expect(res.status, res.out).toBe(1);
  expect(res.out).toContain("local.json");
});

test("運んだファイルがワークスペースに無ければ、何も失わないので、削除を止めない", () => {
  const fx = makeRepo();
  const wt = makeWorktree(fx, "original\n");
  rmSync(join(wt, "local.json"));
  const res = run(fx, [], { ORCA_WORKTREE_PATH: wt });
  expect(res.status, res.out).toBe(0);
});

test("運んだファイルがワークスペースにだけあれば、ワークスペースを削除させずに 0 以外で終わる", () => {
  const fx = makeRepo();
  const wt = makeWorktree(fx, "original\n");
  writeFileSync(join(fx.repo, ".worktreeinclude"), "local.json\nonly-wt.json\n");
  writeFileSync(join(wt, "only-wt.json"), "x\n");
  const res = run(fx, [], { ORCA_WORKTREE_PATH: wt });
  expect(res.status, res.out).toBe(1);
  expect(res.out).toContain("only-wt.json");
});

test("ORCA_ROOT_PATH があれば、git の main worktree ではなく、そのフォルダと比べる", () => {
  const fx = makeRepo();
  const wt = makeWorktree(fx, "original\n");
  const registered = join(fx.root, "registered");
  mkdirSync(registered);
  writeFileSync(join(registered, ".worktreeinclude"), "local.json\n");
  writeFileSync(join(registered, "local.json"), "registered\n");
  const res = run(fx, [], { ORCA_WORKTREE_PATH: wt, ORCA_ROOT_PATH: registered });
  expect(res.status, res.out).toBe(1);
  expect(res.out).toContain("local.json");
});

test("運んだファイルが primary checkout と同じなら、削除を止めない", () => {
  const fx = makeRepo();
  const wt = makeWorktree(fx, "original\n");
  const res = run(fx, [], { ORCA_WORKTREE_PATH: wt });
  expect(res.status, res.out).toBe(0);
});

test("PR の一覧を取得できなければ、何も消さずに 0 以外で終わる", () => {
  const fx = makeRepo();
  mergeIntoOriginMain(fx);
  const res = run(fx, [pr("MERGED")], { FAKE_GH_RC: "1" });
  expect(res.status, res.out).toBe(1);
  expectKept(fx);
});

test("PR のベースを fetch できなければ、何も消さずに 0 以外で終わる", () => {
  const fx = makeRepo();
  mergeIntoOriginMain(fx);
  const res = run(fx, [{ ...pr("MERGED"), baseRefName: "no-such-base" }]);
  expect(res.status, res.out).toBe(1);
  expect(res.out).toContain("取得できない");
  expectKept(fx);
});

test.each([
  [
    "feature/ で始まらないブランチ",
    (fx: Repo) => git(fx.repo, "checkout", "--quiet", "-b", "other"),
  ],
  ["detached HEAD", (fx: Repo) => git(fx.repo, "checkout", "--quiet", "--detach")],
])("%s なら、PR を確かめずにブランチを残して 0 で終わる", (_name, setup) => {
  const fx = makeRepo();
  mergeIntoOriginMain(fx);
  setup(fx);
  const res = run(fx, [pr("MERGED")]);
  expect(res.status, res.out).toBe(0);
  expectKept(fx);
  expect(existsSync(join(fx.root, "gh.log")), "gh を呼んだ").toBe(false);
});
