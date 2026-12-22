// PR の CI の `Unit tests` ジョブが、テストの本体を実行しないで成功する条件のテスト（Issue #1322）。
// 条件を広げる誤りは、CI が成功のままテストを実行しなくなる形で現れるので、実行する側の入力を多く置く。
//
// | 軸           | 値                                                                                   |
// | ------------ | ------------------------------------------------------------------------------------ |
// | パス         | 一覧の文書 / コード / 設定 / テストが読む文書 / 一覧に無い文書 / 一覧の名前に似たパス |
// | 変更の種類   | 追加 / 変更 / 削除 / 移動 / symlink への変更                                          |
// | 件数         | 0 件 / 1 件 / 文書だけ複数 / 文書とコード                                             |
// | 比較元       | ある / 無い ref / 共通の祖先が無い / main が先に進んでいる                            |
// | 引数         | 正しい / 無い / 余分な引数                                                           |
import { spawnSync } from "node:child_process";
import { readFileSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { CHILD_TIMEOUT_MS } from "../lib/testing/child-timeout.ts";
import { gitAt, initRepo } from "../lib/testing/git-at.ts";
import { REPO_ROOT, write, writeFiles } from "../lib/testing/repo-file.ts";
import { makeTempDir } from "../lib/testing/test-tmpdir.ts";
import { loadYamlAs } from "../lib/text/yaml-as.ts";
import { decide, isTestFreeDocument } from "./unit-tests-scope.ts";

const DOC = "docs/tooling.md";

/** main に base のファイルを置き、feature ブランチで change を行って commit したリポジトリ。 */
function repoWith(change: (root: string) => void, base: Record<string, string> = {}) {
  const root = makeTempDir("unit-tests-scope-");
  const git = gitAt(root, new Date("2026-01-01T00:00:00Z"));
  initRepo(git);
  writeFiles(root, { [DOC]: "# 前\n", "scripts/a.ts": "1;\n", ...base });
  git(["add", "."]);
  git(["commit", "-q", "-m", "base"]);
  git(["switch", "-q", "-c", "feature"]);
  change(root);
  git(["add", "-A"]);
  git(["commit", "-q", "--allow-empty", "-m", "change"]);
  return { root, git };
}

const runs = (change: (root: string) => void, base?: Record<string, string>) =>
  decide(repoWith(change, base).root, "main").run;

// 判定の出力（run=）のうち、パスだけで決まる部分
describe("パスごとの、テストの結果を変えない文書か", () => {
  test.each([
    ["docs の文書", DOC],
    ["kaizen の学び", ".kaizen/2026-01-01-a.md"],
    ["適用した kaizen の学び", ".kaizen/archive/2026-01-01-a.md"],
    ["利用の記録", ".agent-usage/records/p-1/branches/a.csv"],
    ["eval の結果の要約", "tests/box/iteration-1/benchmark.md"],
    ["スライドの文書", "docs/slides/storylines/ja/01.md"],
    ["スライドの本体", "docs/slides/decks/ja/01/slides/01.html"],
  ])("%s は当たる", (_, path) => {
    expect(isTestFreeDocument(path)).toBe(true);
  });

  test.each([
    ["コード", "scripts/a.ts"],
    ["スキルの文書", "skills/box/SKILL.md"],
    ["テストが読む文書", "docs/agent-workflow.md"],
    [
      "テストが読む学び",
      ".kaizen/archive/2026-09-18-control-characters-rejected-in-tool-arguments.md",
    ],
    ["一覧に無い docs の文書", "docs/new.md"],
    ["直下の一覧に無い文書", "README.md"],
    ["eval の fixture の文書", "evals/box/fixtures/docs/tooling.md"],
    ["文書の置き場所にあるコード", "docs/slides/viewer.js"],
    ["文書の置き場所にある設定", "tests/box/iteration-1/benchmark.json"],
    ["一覧の名前で始まるパス", "docs/tooling.md.ts"],
  ])("%s は当たらない", (_, path) => {
    expect(isTestFreeDocument(path)).toBe(false);
  });
});

describe("テストを実行しない差分", () => {
  test("文書の変更だけ", () => {
    expect(runs((root) => write(root, DOC, "後\n"))).toBe(false);
  });

  test("文書の変更と追加", () => {
    expect(
      runs((root) => writeFiles(root, { [DOC]: "後\n", ".kaizen/2026-01-01-a.md": "後\n" })),
    ).toBe(false);
  });

  test("ブランチを作った後に main でコードが変わっても、PR の差分だけで決める", () => {
    const { root, git } = repoWith((r) => write(r, DOC, "後\n"));
    git(["switch", "-q", "main"]);
    write(root, "scripts/a.ts", "2;\n");
    git(["commit", "-q", "-am", "main"]);
    git(["switch", "-q", "feature"]);
    expect(decide(root, "main").run).toBe(false);
  });
});

describe("テストを実行する差分", () => {
  test.each([
    ["コード", "scripts/a.ts"],
    ["名前に改行を含み、改行の後が一覧の文書と同じパス", "x\ndocs/tooling.md"],
  ])("文書のほかに、%s が 1 件ある", (_, path) => {
    expect(runs((root) => writeFiles(root, { [DOC]: "後\n", [path]: "x\n" }))).toBe(true);
  });

  test("文書の削除", () => {
    expect(runs((root) => rmSync(join(root, DOC)))).toBe(true);
  });

  test("一覧の文書どうしの移動", () => {
    const from = ".kaizen/2026-01-01-a.md";
    const text = "中身が同じなので git は移動と判定する\n";
    const move = (root: string) => {
      rmSync(join(root, from));
      write(root, ".kaizen/archive/2026-01-01-a.md", text);
    };
    expect(runs(move, { [from]: text })).toBe(true);
  });

  test("一覧の文書を symlink に変えた", () => {
    const link = (root: string) => {
      rmSync(join(root, DOC));
      symlinkSync("../scripts/a.ts", join(root, DOC));
    };
    expect(runs(link)).toBe(true);
  });

  test("差分が 0 件", () => {
    expect(runs(() => undefined)).toBe(true);
  });
});

describe("CLI とワークフロー", () => {
  type Step = { id?: string; if?: string; run?: string; "continue-on-error"?: boolean };
  type Job = { name?: string; if?: string; steps: Step[] };
  const { jobs } = loadYamlAs<{ jobs: { "unit-tests": Job } }>(
    readFileSync(join(REPO_ROOT, ".github/workflows/ci.yml"), "utf8"),
  );
  const job = jobs["unit-tests"];

  function cli(root: string, ...args: string[]) {
    const script = join(REPO_ROOT, "scripts/coverage/unit-tests-scope.ts");
    const r = spawnSync(process.execPath, [script, ...args], {
      cwd: root,
      encoding: "utf8",
      timeout: CHILD_TIMEOUT_MS,
    });
    expect(r.status, r.stderr).toBe(0);
    return r;
  }

  test("判定を run= の 1 行で stdout に出す", () => {
    const { root } = repoWith((r) => write(r, DOC, "後\n"));
    expect(cli(root, "--changed-since", "main").stdout).toBe("run=false\n");
  });

  test.each([
    ["比較元の ref が無い", ["--changed-since", "origin/none"]],
    ["引数が無い", []],
    ["余分な引数がある", ["--changed-since", "main", "x"]],
  ])("%s ときは、理由を出して実行する", (_, args) => {
    const r = cli(REPO_ROOT, ...args);
    expect(r.stdout).toBe("run=true\n");
    expect(r.stderr).toContain("判定できない");
  });

  test("比較元と共通の祖先が無い（浅い checkout など）ときは実行する", () => {
    const { root, git } = repoWith((r) => write(r, DOC, "後\n"));
    git(["switch", "-q", "--orphan", "other"]);
    git(["commit", "-q", "--allow-empty", "-m", "other"]);
    git(["switch", "-q", "feature"]);
    const r = cli(root, "--changed-since", "other");
    expect(r.stdout).toBe("run=true\n");
    expect(r.stderr).toContain("判定できない");
  });

  test("必須チェックの名前のジョブは常に起動し、run=false と出たときだけ本体を飛ばす", () => {
    expect(job.name).toBe("Unit tests");
    expect(job.if).toBeUndefined();
    const scope = job.steps.findIndex((s) => s.id === "scope");
    // 判定のステップが失敗しても、出力が空になるので本体を実行する
    expect(job.steps[scope]?.["continue-on-error"]).toBe(true);
    // 判定より前に本体を置くと、判定に関わらず実行される
    expect(job.steps.slice(0, scope).some((s) => s.run !== undefined)).toBe(false);
    const body = job.steps.slice(scope + 1);
    expect(body.length).toBeGreaterThan(0);
    expect(body.map((s) => s.if)).toEqual(body.map(() => "steps.scope.outputs.run != 'false'"));
  });
});
