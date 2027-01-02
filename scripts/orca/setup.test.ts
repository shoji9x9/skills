// fallow-ignore-file weakened-tests -- 外した起動の機能のテストを消した。オーナーの承認済み。PR #1363 の merge の直後に、このコメントを消す。
// setup.sh が、依存を入れ、Issue が紐付いていれば Orca が作ったブランチを消して Issue を内蔵ブラウザのタブで開くこと（Issue #1278）。
// エージェントは Orca が作成画面の指示を付けて起動するので、setup.sh は起動しないこと（Issue #1362）。
//
// mise と orca と gh は偽の CLI に差し替え、呼ばれた引数をログに残す。
// orca reference list の偽物は、Orca 1.4.302 の実際の出力の形（Issue の number を持ち、url を持たない）に合わせる。git は本物を使い、使い捨てのリポジトリで実行する。
// Issue を開く処理は画面の補助なので、取得や表示に失敗しても 0 で終わることを確かめる。
import { expect, test } from "vitest";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "../lib/testing/test-tmpdir.ts";
import { CHILD_TIMEOUT_MS } from "../lib/testing/child-timeout.ts";
import { pathWithout } from "../skills/kaizen/kaizen-config-env.ts";

const script = join(dirname(fileURLToPath(import.meta.url)), "setup.sh");
const ISSUE_URL = "https://github.com/o/r/issues/12";

function git(cwd: string, ...args: string[]): string {
  const res = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
    timeout: CHILD_TIMEOUT_MS,
    cwd,
    encoding: "utf8",
  });
  if (res.status !== 0) throw new Error(`git ${args.join(" ")}: ${res.stderr}`);
  return res.stdout;
}

function fakeCli(bin: string, name: string, body: string) {
  writeFileSync(join(bin, name), `#!/bin/sh\necho "${name} $*" >>"$FAKE_LOG"\n${body}\n`);
  chmodSync(join(bin, name), 0o755);
}

function makeRepo() {
  const root = makeTempDir("orca-setup-");
  const repo = join(root, "repo");
  const bin = join(root, "bin");
  mkdirSync(repo);
  mkdirSync(bin);
  git(repo, "init", "--quiet", "--initial-branch=orca/initial");
  git(repo, "commit", "--quiet", "--allow-empty", "-m", "init");
  // Orca が作ったブランチと同じく、remote にある commit を指し、upstream を持たない。
  const origin = join(root, "origin.git");
  git(root, "init", "--quiet", "--bare", origin);
  git(repo, "remote", "add", "origin", origin);
  git(repo, "push", "--quiet", "origin", "HEAD:refs/heads/main");
  git(repo, "fetch", "--quiet", "origin");
  fakeCli(bin, "mise", 'exit "${FAKE_MISE_RC:-0}"');
  // reference list は FAKE_REFS を出し、tab create は FAKE_TAB_RC で終わる。
  fakeCli(
    bin,
    "orca",
    [
      'case "$1 $2" in',
      '  "reference list") printf \'%s\' "$FAKE_REFS"; exit "${FAKE_REFS_RC:-0}" ;;',
      '  "tab create") exit "${FAKE_TAB_RC:-0}" ;;',
      "esac",
    ].join("\n"),
  );
  // gh issue view <番号> --json url --jq .url は、番号から作った URL を出し、FAKE_GH_RC で終わる。
  fakeCli(
    bin,
    "gh",
    '[ "${FAKE_GH_RC:-0}" = 0 ] || exit "$FAKE_GH_RC"\nprintf \'https://github.com/o/r/issues/%s\\n\' "$3"',
  );
  return { root, repo, bin, log: join(root, "calls.log") };
}

type Repo = ReturnType<typeof makeRepo>;

type Ref = {
  provider: string;
  type: string;
  number: number;
  title: string;
  key: string;
  selected: boolean;
  url?: string;
};

/** Orca 1.4.302 の reference list が返す形の参照。url は、Orca が返す場合を試すときだけ付ける。 */
function ref(type: string, number: number, url?: string): Ref {
  const key = JSON.stringify(["legacy", "github", type, number, "", "", "", "", ""]);
  return {
    provider: "github",
    type,
    number,
    title: `t${number}`,
    key,
    selected: true,
    ...(url === undefined ? {} : { url }),
  };
}

// createdAt は Orca がワークスペースを作った時刻（ミリ秒）。デフォルトは今で、ブランチを作った直後に当たる。
// createdWithAgent は作成画面で選んだエージェント。setup.sh は読まないが、選んでいても起動しないことを確かめるために入れる。
function refs(items: Ref[], fields: Record<string, unknown> = {}) {
  const worktree = { createdAt: Date.now(), createdWithAgent: "claude", ...fields };
  return JSON.stringify({ ok: true, result: { worktree, references: items } });
}

function run(fx: Repo, env: NodeJS.ProcessEnv = {}) {
  const res = spawnSync("bash", [script], {
    timeout: CHILD_TIMEOUT_MS,
    cwd: fx.root,
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${fx.bin}:${process.env.PATH}`,
      ORCA_WORKTREE_PATH: fx.repo,
      ORCA_CLI_COMMAND: join(fx.bin, "orca"),
      FAKE_LOG: fx.log,
      FAKE_REFS: refs([ref("issue", 12)]),
      ...env,
    },
  });
  const calls = existsSync(fx.log) ? readFileSync(fx.log, "utf8") : "";
  return { ...res, out: `${res.stdout}${res.stderr}`, calls };
}

function branches(fx: Repo): string[] {
  return git(fx.repo, "for-each-ref", "--format=%(refname:short)", "refs/heads/")
    .split("\n")
    .filter(Boolean);
}

function current(fx: Repo): string {
  return git(fx.repo, "branch", "--show-current").trim();
}

test("Issue が紐付いていれば、Orca のブランチを消して detached HEAD にし、Issue をタブで開く", () => {
  const fx = makeRepo();
  const head = git(fx.repo, "rev-parse", "HEAD");
  const res = run(fx);
  expect(res.status, res.out).toBe(0);
  expect(res.calls).toContain("mise trust");
  expect(res.calls).toContain("mise install");
  expect(res.calls).toContain("mise exec -- pnpm install --frozen-lockfile");
  expect(branches(fx)).toEqual([]);
  expect(current(fx)).toBe("");
  expect(git(fx.repo, "rev-parse", "HEAD")).toBe(head);
  expect(res.calls).toContain("gh issue view 12 --json url --jq .url");
  expect(res.calls).toContain(`orca tab create --url ${ISSUE_URL} --worktree path:${fx.repo}`);
});

test.each(["claude", "codex", "antigravity"])(
  "作成画面で %s を選んでいても、setup.sh はエージェントを起動しない",
  (agent) => {
    const fx = makeRepo();
    const res = run(fx, { FAKE_REFS: refs([ref("issue", 12)], { createdWithAgent: agent }) });
    expect(res.status, res.out).toBe(0);
    // 最後の処理（タブを開く）まで進んだうえで、orca の agent のサブコマンドを 1 つも呼んでいないことを確かめる。
    expect(res.calls).toContain("orca tab create");
    expect(res.calls).not.toContain("orca agent");
  },
);

test("Orca が Issue の URL を返せば、gh を呼ばずにその URL を開く", () => {
  const fx = makeRepo();
  const url = "https://github.example.com/o/r/issues/12";
  const res = run(fx, { FAKE_REFS: refs([ref("issue", 12, url)]) });
  expect(res.status, res.out).toBe(0);
  expect(res.calls).not.toContain("gh ");
  expect(res.calls).toContain(`orca tab create --url ${url} --worktree path:${fx.repo}`);
});

test("Issue の URL を gh で取得できなくても、ブランチは消し、警告を出して 0 で終わる", () => {
  const fx = makeRepo();
  const res = run(fx, { FAKE_GH_RC: "1" });
  expect(res.status, res.out).toBe(0);
  expect(res.stderr).toContain("警告");
  expect(branches(fx)).toEqual([]);
  expect(res.calls).not.toContain("tab create");
});

test("GitHub の Issue が無く PR だけが紐付いていれば、ブランチを残し、タブを開かない", () => {
  const fx = makeRepo();
  const res = run(fx, {
    FAKE_REFS: refs([ref("pr", 3)]),
  });
  expect(res.status, res.out).toBe(0);
  expect(current(fx)).toBe("orca/initial");
  expect(res.calls).not.toContain("tab create");
});

test("Issue が複数紐付いていれば、最初の Issue だけを開く", () => {
  const fx = makeRepo();
  const res = run(fx, {
    FAKE_REFS: refs([ref("issue", 12), ref("issue", 13)]),
  });
  expect(res.status, res.out).toBe(0);
  expect(res.calls.match(/tab create/g)).toHaveLength(1);
  expect(res.calls).toContain(ISSUE_URL);
});

test("紐付きを取得できなければ、ブランチを残し、警告を出して 0 で終わる", () => {
  const fx = makeRepo();
  const res = run(fx, { FAKE_REFS_RC: "1" });
  expect(res.status, res.out).toBe(0);
  expect(res.stderr).toContain("警告");
  expect(current(fx)).toBe("orca/initial");
  expect(res.calls).not.toContain("tab create");
});

test("紐付きの出力を JSON として読めなければ、ブランチを残し、警告を出して 0 で終わる", () => {
  const fx = makeRepo();
  const res = run(fx, { FAKE_REFS: "not json" });
  expect(res.status, res.out).toBe(0);
  expect(res.stderr).toContain("警告");
  expect(current(fx)).toBe("orca/initial");
  expect(res.calls).not.toContain("tab create");
});

test("タブを開けなくても、ブランチを消し、警告を出して 0 で終わる", () => {
  const fx = makeRepo();
  const res = run(fx, { FAKE_TAB_RC: "1" });
  expect(res.status, res.out).toBe(0);
  expect(res.stderr).toContain("警告");
  expect(branches(fx)).toEqual([]);
});

test.each([
  [
    "remote に無い commit を持つブランチ",
    // reflog が 1 件のブランチにして、remote に無い commit の判定だけで残ることを確かめる。
    (fx: Repo) => {
      git(fx.repo, "commit", "--quiet", "--allow-empty", "-m", "local");
      git(fx.repo, "checkout", "--quiet", "-b", "local-work");
    },
  ],
  [
    "作った後に動かしたブランチ",
    // reflog が 3 件になる。remote に無い commit は残らない。
    (fx: Repo) => {
      git(fx.repo, "commit", "--quiet", "--allow-empty", "-m", "moved");
      git(fx.repo, "reset", "--quiet", "--hard", "HEAD~1");
    },
  ],
  [
    "upstream を持たずに origin へ push したブランチ",
    (fx: Repo) => {
      git(fx.repo, "push", "--quiet", "origin", "orca/initial");
      git(fx.repo, "fetch", "--quiet", "origin");
    },
  ],
  [
    "upstream を持つブランチ",
    // origin に同じ名前のブランチを作らずに upstream を持たせ、upstream の判定だけで残ることを確かめる。
    (fx: Repo) => git(fx.repo, "branch", "--quiet", "--set-upstream-to=origin/main"),
  ],
])("Issue が紐付いていても、%s なら残す", (_name, setup) => {
  const fx = makeRepo();
  setup(fx);
  const before = current(fx);
  const res = run(fx);
  expect(res.status, res.out).toBe(0);
  expect(current(fx)).toBe(before);
  expect(branches(fx)).toContain(before);
});

test.each([
  ["ワークスペースより 5 分以上前に作られたブランチ", Date.now() + 3600_000],
  ["ワークスペースを作った時刻が無い", null],
])("Issue が紐付いていても、%s なら残す", (_name, createdAt) => {
  const fx = makeRepo();
  const res = run(fx, {
    FAKE_REFS: refs([ref("issue", 12)], { createdAt }),
  });
  expect(res.status, res.out).toBe(0);
  expect(current(fx)).toBe("orca/initial");
  expect(res.calls).toContain("tab create");
});

test("detached HEAD で作られていれば、ブランチを消さずに Issue を開く", () => {
  const fx = makeRepo();
  git(fx.repo, "checkout", "--quiet", "--detach");
  const res = run(fx);
  expect(res.status, res.out).toBe(0);
  expect(branches(fx)).toEqual(["orca/initial"]);
  expect(res.calls).toContain("tab create");
});

test("依存を入れられなければ、0 以外で終わり、ブランチを残し、タブを開かない", () => {
  const fx = makeRepo();
  const res = run(fx, { FAKE_MISE_RC: "1" });
  expect(res.status, res.out).not.toBe(0);
  expect(current(fx)).toBe("orca/initial");
  expect(res.calls).not.toContain("orca");
});

test("jq が無ければ、依存を入れずに 0 以外で終わり、ブランチを残し、タブを開かない", () => {
  const fx = makeRepo();
  const res = run(fx, {
    PATH: `${fx.bin}:${pathWithout(fx.root, ["jq"], process.env.PATH ?? "")}`,
  });
  expect(res.status, res.out).toBe(1);
  expect(res.out).toContain("jq が無い");
  expect(current(fx)).toBe("orca/initial");
  expect(res.calls).toBe("");
});
