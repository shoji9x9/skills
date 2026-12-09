// AGENTS.md が `@path` で取り込むファイルの回帰テスト。
//
// Claude Code は AGENTS.md の行頭の `@path` を展開して、セッション開始時に読み込む（コードスパンの中は展開しない）。
// 取り込みの行が消える・パスが変わると、作業の原則や使わない語の一覧が届かなくなるが、何もエラーにならない。
import { expect, test } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const agents = readFileSync(join(repoRoot, "AGENTS.md"), "utf8");
const imports = [...agents.matchAll(/^@(\S+)$/gm)].map((m) => m[1]);

test("文章の規約・使わない語の一覧・作業の原則を、行頭の @path で取り込んでいる", () => {
  expect(imports).toEqual(
    expect.arrayContaining([
      "docs/writing-style.md",
      "skills/writing-style/references/rules.md",
      ".textlint/word-list.md",
      "docs/agent-principles.md",
    ]),
  );
});

test("取り込むファイルはすべて実在する", () => {
  expect(imports.length).toBeGreaterThan(0);
  for (const path of imports) expect(existsSync(join(repoRoot, path)), path).toBe(true);
});

// Antigravity CLI は AGENTS.md の `@path` を展開せず、.agents/AGENTS.md と .agents/GEMINI.md の `@[label](path)` だけを展開する
// （Issue #1243 の実測）。パスは .agents/ からの相対で書く。片方だけに足すと、Antigravity CLI にだけ規約が届かないが、何もエラーにならない。
const agyEntries = ["AGENTS.md", "GEMINI.md"].map((name) => join(".agents", name));

test("実リポジトリ: .agents/AGENTS.md と .agents/GEMINI.md は、合わせて AGENTS.md と同じファイルを @[label](path) で取り込む", () => {
  const agyImports = agyEntries.flatMap((entry) => {
    const text = readFileSync(join(repoRoot, entry), "utf8");
    return [...text.matchAll(/^@\[[^\]]*\]\(([^)\s]+)\)$/gm)].map((m) =>
      relative(repoRoot, join(repoRoot, ".agents", m[1])),
    );
  });
  expect(agyImports.toSorted()).toEqual(imports.toSorted());
});
