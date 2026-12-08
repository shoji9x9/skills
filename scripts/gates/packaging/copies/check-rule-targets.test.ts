// rule の対象を、paths:・applyTo:・description: の「対象:」の 3 か所で同じに書いているかのチェックの回帰テスト。
//
// 状態空間の軸と、各セルに置いた入力:
//
// | 軸            | 値                                                                  |
// | ------------- | ------------------------------------------------------------------- |
// | frontmatter   | ある / 無い / YAML を読めない / 空                                  |
// | paths:        | 文字列のリスト / 無い / 空のリスト / 文字列 / 文字列でない要素      |
// | trigger:      | model_decision / 無い / 別の値（glob）                              |
// | applyTo:      | 同じ集合 / 足りない / 余分 / 無い / 文字列でない                    |
// | description:  | 同じ集合（空白あり・なし・並びが違う） / 足りない / 余分 / 無い /   |
//                 「対象: 」が無い / 要約にも「対象: 」がある / 文字列でない          |
// | rule の件数   | 0 件 / 複数 / ディレクトリが無い                                    |
import { describe, expect, test } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { checkRuleTargets, ruleTargetViolations } from "./check-rule-targets.ts";
import { CANON_DIR } from "./check-rule-symlinks.ts";
import { makeTempDir } from "../../../lib/testing/test-tmpdir.ts";
import { CHILD_TIMEOUT_MS } from "../../../lib/testing/child-timeout.ts";
import { REPO_ROOT, writeFiles } from "../../../lib/testing/repo-file.ts";

const script = join(REPO_ROOT, "scripts/gates/packaging/copies/check-rule-targets.ts");

type Fields = { paths?: string; applyTo?: string; trigger?: string; description?: string };

/** frontmatter の欄を、行の文字列で受け取って rule の本文を作る。undefined の欄は書かない。 */
function rule(fields: Fields) {
  const lines = [fields.paths, fields.applyTo, fields.trigger, fields.description].filter(
    (l): l is string => l !== undefined,
  );
  return `---\n${lines.join("\n")}\n---\n\n# rule\n`;
}

const good: Fields = {
  paths: 'paths:\n  - "skills/**"\n  - "docs/**/*.md"',
  applyTo: 'applyTo: "skills/**,docs/**/*.md"',
  trigger: "trigger: model_decision",
  description: 'description: "要約。対象: skills/**, docs/**/*.md"',
};

describe("ruleTargetViolations", () => {
  test("誤検知しないことの確認: 3 つの欄が同じ集合なら違反 0 件", () => {
    expect(ruleTargetViolations(rule(good))).toEqual([]);
  });

  test.each([
    [
      "description: の並びが違う",
      { description: 'description: "要約。対象: docs/**/*.md, skills/**"' },
    ],
    [
      "description: のカンマの後に空白が無い",
      { description: 'description: "要約。対象: skills/**,docs/**/*.md"' },
    ],
    [
      "要約にも「対象: 」がある（最後の目印より後を読む）",
      { description: 'description: "対象: x/** を読む。対象: skills/**, docs/**/*.md"' },
    ],
    ["applyTo: のカンマの後に空白がある", { applyTo: 'applyTo: "skills/**, docs/**/*.md"' }],
  ] as const)("誤検知しないことの確認: %s だけなら違反 0 件", (_label, change: Fields) => {
    expect(ruleTargetViolations(rule({ ...good, ...change }))).toEqual([]);
  });

  test.each([
    [
      "description: の対象が足りない",
      { description: 'description: "要約。対象: skills/**"' },
      "description: の「対象:」 が paths: と違う（足りない: docs/**/*.md）",
    ],
    [
      "description: の対象が余分",
      { description: 'description: "要約。対象: skills/**, docs/**/*.md, x/**"' },
      "description: の「対象:」 が paths: と違う（余分: x/**）",
    ],
    [
      "applyTo: が足りない",
      { applyTo: 'applyTo: "skills/**"' },
      "applyTo: が paths: と違う（足りない: docs/**/*.md）",
    ],
    [
      "applyTo: が余分",
      { applyTo: 'applyTo: "skills/**,docs/**/*.md,y/**"' },
      "applyTo: が paths: と違う（余分: y/**）",
    ],
    [
      "description: が無い",
      { description: undefined },
      "description: の「対象:」 が無いか、文字列でない（Antigravity CLI が対象を決められない）",
    ],
    [
      "description: に「対象: 」が無い",
      { description: 'description: "skills/**, docs/**/*.md"' },
      "description: の「対象:」 が無いか、文字列でない（Antigravity CLI が対象を決められない）",
    ],
    [
      "description: が文字列でない",
      { description: "description:\n  - skills/**" },
      "description: の「対象:」 が無いか、文字列でない（Antigravity CLI が対象を決められない）",
    ],
    [
      "applyTo: が無い",
      { applyTo: undefined },
      "applyTo: が無いか、文字列でない（GitHub Copilot が対象を決められない）",
    ],
    [
      "applyTo: が文字列でない",
      { applyTo: "applyTo:\n  - skills/**" },
      "applyTo: が無いか、文字列でない（GitHub Copilot が対象を決められない）",
    ],
    [
      "trigger: が無い",
      { trigger: undefined },
      "trigger: model_decision が無い（Antigravity CLI は rule を読まない）",
    ],
    [
      "trigger: が別の値",
      { trigger: "trigger: glob" },
      "trigger: model_decision が無い（Antigravity CLI は rule を読まない）",
    ],
  ] as const)("%s なら検出する", (_label, change: Fields, message) => {
    expect(ruleTargetViolations(rule({ ...good, ...change }))).toEqual([message]);
  });

  test.each([
    ["paths: が無い", { paths: undefined }],
    ["paths: が空のリスト", { paths: "paths: []" }],
    ["paths: が文字列", { paths: 'paths: "skills/**"' }],
    ["paths: に文字列でない要素がある", { paths: "paths:\n  - 1" }],
  ] as const)("%s なら、ほかの欄を比べずに検出する", (_label, change: Fields) => {
    expect(ruleTargetViolations(rule({ ...good, ...change }))).toEqual([
      "paths: が無いか、文字列のリストでない（Claude Code が対象を決められない）",
    ]);
  });

  test("frontmatter が無ければ検出する", () => {
    expect(ruleTargetViolations("# rule\n")).toEqual(["frontmatter が無い"]);
  });

  test("frontmatter の YAML を読めなければ、例外にせず検出する", () => {
    const [v] = ruleTargetViolations("---\npaths: [\n---\n");
    expect(v).toMatch(/^frontmatter の YAML を読めない: /);
  });

  test("frontmatter が空なら paths: が無いとして検出する", () => {
    expect(ruleTargetViolations("---\n\n---\n")).toEqual([
      "paths: が無いか、文字列のリストでない（Claude Code が対象を決められない）",
    ]);
  });
});

describe("checkRuleTargets と CLI", () => {
  function makeRepo(rules: Record<string, string>) {
    const root = makeTempDir("rule-targets-");
    mkdirSync(join(root, CANON_DIR), { recursive: true });
    writeFiles(
      root,
      Object.fromEntries(
        Object.entries(rules).map(([name, text]) => [`${CANON_DIR}/${name}`, text]),
      ),
    );
    return root;
  }
  const cli = (root: string) =>
    spawnSync(process.execPath, [script, root], { encoding: "utf8", timeout: CHILD_TIMEOUT_MS });

  test("違反のある rule だけを、パスを付けて挙げる", () => {
    const root = makeRepo({ "a.md": rule(good), "b.md": rule({ ...good, trigger: undefined }) });
    expect(checkRuleTargets(root)).toEqual({
      rules: [`${CANON_DIR}/a.md`, `${CANON_DIR}/b.md`],
      violations: [
        `${CANON_DIR}/b.md: trigger: model_decision が無い（Antigravity CLI は rule を読まない）`,
      ],
    });
  });

  test("CLI: 違反があれば exit 1、無ければ exit 0", () => {
    const bad = cli(
      makeRepo({ "b.md": rule({ ...good, description: 'description: "要約。対象: skills/**"' }) }),
    );
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain("description: の「対象:」 が paths: と違う");
    const ok = cli(makeRepo({ "a.md": rule(good) }));
    expect(ok.status).toBe(0);
    expect(ok.stdout).toContain("rule-targets: OK（1 件）");
  });

  test("CLI: rule が 0 件なら、違反なしとして扱わず exit 1", () => {
    const r = cli(makeRepo({}));
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("走査した rule が 0 件");
  });

  test("CLI: rule のディレクトリが無ければ exit 1", () => {
    const r = cli(makeTempDir("rule-targets-none-"));
    expect(r.status).toBe(1);
  });

  test("誤検知しないことの確認: 実リポジトリの rule が違反 0 件", () => {
    const { rules, violations } = checkRuleTargets(REPO_ROOT);
    expect(violations).toEqual([]);
    expect(rules.length).toBeGreaterThan(0);
  });
});
