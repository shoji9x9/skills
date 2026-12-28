// TypeScript コンパイラ API 補助（scripts/lib/ts/source.ts）の単体テスト。
import { describe, expect, test } from "vitest";
import { ModuleKind, ScriptKind, ScriptTarget } from "typescript/sync";
import { importedFiles, transpileModule, withSourceFile } from "./source.ts";

describe("withSourceFile", () => {
  test("scriptKind を指定して構文木を読み、結果を返す", () => {
    const count = withSourceFile(
      {
        fileName: "sample.ts",
        sourceText: "const a: number = 1;\nexport { a };\n",
        scriptKind: ScriptKind.TS,
      },
      (sf) => sf.statements.length,
    );
    expect(count).toBe(2);
  });

  test("scriptKind を省いても拡張子から構文木を読める", () => {
    const text = withSourceFile(
      { fileName: "sample.mjs", sourceText: "export const x = 1;\n" },
      (sf) => sf.text.trim(),
    );
    expect(text).toBe("export const x = 1;");
  });

  test("コールバックが例外を投げてもそのまま呼び出し元へ伝える", () => {
    expect(() =>
      withSourceFile({ fileName: "err.ts", sourceText: "const x = 1;" }, () => {
        throw new Error("boom");
      }),
    ).toThrow("boom");
  });
});

describe("importedFiles", () => {
  test("import・export from・import = require・import()・require() の指定子を拾い、コメントや文字列の中は拾わない", () => {
    const src = [
      'import a from "./a.ts";',
      'export { b } from "./b.ts";',
      'import c = require("./c.ts");',
      'const d = await import("./d.ts");',
      'const e = require("./e.ts");',
      'type F = import("./f.ts").X;',
      '// import x from "./in-comment.ts";',
      'const s = "import y from \\"./in-string.ts\\"";',
      "const dyn = require(variableName);",
    ].join("\n");
    expect(importedFiles("entry.ts", src, ScriptKind.TS)).toEqual([
      "./a.ts",
      "./b.ts",
      "./c.ts",
      "./d.ts",
      "./f.ts",
      "./e.ts",
    ]);
  });

  test("同じ指定子が複数回あっても重複させない", () => {
    const src = 'import "./dup.js";\nconst x = require("./dup.js");\n';
    expect(importedFiles("entry.js", src, ScriptKind.JS)).toEqual(["./dup.js"]);
  });
});

describe("transpileModule", () => {
  test("ESM を CommonJS に変換する", () => {
    const out = transpileModule("export const value = 1;", {
      compilerOptions: { module: ModuleKind.CommonJS, target: ScriptTarget.ES2022 },
    });
    expect(out.outputText).toContain("exports.value");
  });
});
