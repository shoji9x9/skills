// `scripts/lib/testing/test-tmpdir.ts` の後片付けの挙動と、テストが一時ディレクトリを直に作っていないことの検査（Issue #479）。
//
// 後片付けを各テストに書かせると書き忘れが再発する（Issue #479 の時点で 40 ファイル超が `/tmp` に残骸を残していた）。
// 作成をヘルパーへ寄せ、直呼びをここで落とす。
import { assert, describe, expect, test } from "vitest";
import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type ArrowFunction,
  type CallExpression,
  type Expression,
  type FunctionExpression,
  type NamedImports,
  type Node,
  ScriptKind,
  type SourceFile,
  SyntaxKind,
  isArrowFunction,
  isCallExpression,
  isFunctionExpression,
  isFunctionLike,
  isIdentifier,
  isImportDeclaration,
  isNamespaceImport,
  isParenthesizedExpression,
  isPropertyAccessExpression,
  isPropertyDeclaration,
  isStringLiteral,
} from "typescript/ast";
import vitestConfig from "../../../vitest.config.ts";
import { withSourceFile } from "../ts/source.ts";
import {
  makeSharedTempDir,
  makeTempDir,
  makeTempDirFactory,
  removeRecreatedRoots,
} from "./test-tmpdir.ts";

// 走査の起点は `scripts/` 全体（このファイルは `scripts/lib/testing/` にあるので 2 段上がる）。
const scriptsDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

// --- 挙動 -------------------------------------------------------------------

// テストをまたいで観測するため、作ったパスをファイル内の変数へ残す（このファイルは直列に実行される）。
let madeInPassingTest: string | undefined;
let madeInFailingTest: string | undefined;

test("makeTempDir はテストの中で作れる", () => {
  madeInPassingTest = makeTempDir("test-tmpdir-pass-");
  expect(existsSync(madeInPassingTest)).toBe(true);
});

test("makeTempDir で作ったものはテストの終わりに消える", () => {
  expect(madeInPassingTest).toBeTruthy();
  assert.exists(madeInPassingTest);
  expect(existsSync(madeInPassingTest)).toBe(false);
});

test.fails("assertion が落ちたテスト（後片付けが動くことの確認）", () => {
  madeInFailingTest = makeTempDir("test-tmpdir-fail-");
  expect(existsSync(madeInFailingTest)).toBe(false);
});

test("assertion が落ちても消える", () => {
  expect(madeInFailingTest).toBeTruthy();
  assert.exists(madeInFailingTest);
  expect(existsSync(madeInFailingTest)).toBe(false);
});

// 収集時の makeTempDir は例外にする（どのテストの終わりに消すかが決まらない）。作りかけも残さない。
let collectionError: unknown;
try {
  makeTempDir("test-tmpdir-collect-");
} catch (error) {
  collectionError = error;
}

test("収集時に makeTempDir を呼ぶと例外になる", () => {
  expect(collectionError).toBeInstanceOf(Error);
});

let shared: string;
describe("makeSharedTempDir", () => {
  shared = makeSharedTempDir("test-tmpdir-shared-");

  test("同じ describe の複数のテストで使える（1 本目）", () => {
    expect(existsSync(shared)).toBe(true);
  });

  test("同じ describe の複数のテストで使える（2 本目）", () => {
    expect(existsSync(shared)).toBe(true);
  });
});

test("makeSharedTempDir で作ったものは describe を抜けると消える", () => {
  expect(shared).toBeTruthy();
  expect(existsSync(shared)).toBe(false);
});

// 並べたテストの中では、消す予約が別のテストに付くので、makeTempDir を例外にする（Issue #590）。
let factoryDirs: string[] = [];
describe("makeTempDirFactory", () => {
  const make = makeTempDirFactory("test-tmpdir-factory-");

  describe.concurrent("並べて実行するテスト", () => {
    test("並べたテストの中で makeTempDir を呼ぶと例外になる", () => {
      expect(() => makeTempDir("test-tmpdir-concurrent-")).toThrow(/makeTempDirFactory/);
    });

    test("await の後でも作れ、テストごとに別のディレクトリになる", async () => {
      const first = make("a-");
      await new Promise((resolve) => setTimeout(resolve, 10));
      const second = make("a-");
      factoryDirs = [first, second];
      expect(first).not.toBe(second);
      expect(existsSync(first) && existsSync(second)).toBe(true);
    });
  });
});

test("makeTempDirFactory で作ったものは describe を抜けると消える", () => {
  expect(factoryDirs).toHaveLength(2);
  for (const dir of factoryDirs) expect(existsSync(dir)).toBe(false);
});

// isolate: false で、前のテストファイルの afterAll が共有のディレクトリを消した後に、同じ関数を使う場合（Issue #1108、#1112）。
// 前のテストの後始末に頼らず、テストの中で共有のディレクトリを消して、その状態を作る。
describe("makeTempDirFactory（共有のディレクトリが消えた後）", () => {
  const make = makeTempDirFactory("test-tmpdir-reused-");
  test("共有のディレクトリが消えた後も作れ、作り直したものは removeRecreatedRoots で消える", () => {
    const first = make("a-");
    rmSync(dirname(first), { recursive: true, force: true });
    const dir = make("b-");
    expect(existsSync(dir)).toBe(true);
    expect(dirname(dir)).not.toBe(dirname(first));
    removeRecreatedRoots();
    expect(existsSync(dir)).toBe(false);
  });
});

// --- 直呼びの検査 -------------------------------------------------------------

// 標的の語をそのまま書くと、このファイル自身が検査に引っかかる（検査対象から外さずに済むよう分けて組む）。
const MK = "mkdtemp";
// 一時ディレクトリを直に作る呼び出し。`fs.` 付き・`fs.promises` 経由・`node:fs/promises` から import した呼び出しも含む。
const DIRECT = new RegExp(`\\b${MK}(?:Sync)?\\s*\\(`);
// `/tmp` 以外（リポジトリ内等）へ作り、後片付けを自前で持つ呼び出しは、同じ行に理由を書いて免除する。
const EXEMPT = /\/\/ tmpdir-ok: \S/;

/** 直呼びしている行を `行番号: 行` で返す。 */
function findDirectMkdtemp(source: string): string[] {
  return source
    .split("\n")
    .map((line, i): [number, string] => [i + 1, line])
    .filter(([, line]) => DIRECT.test(line) && !EXEMPT.test(line))
    .map(([n, line]) => `${n}: ${line.trim()}`);
}

/** `dir` の下（`node_modules` を除く）で、名前が `pick` に当たるファイルのパスを返す。 */
function walk(dir: string, pick: (name: string) => boolean): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : walk(path, pick);
    return pick(entry.name) ? [path] : [];
  });
}

// 検査の対象は vitest が収集するテスト（`scripts/**/*.test.ts`）と、テストが import する fixture（`*-fixture.ts`）。
function targets(dir: string): string[] {
  return walk(dir, (name) => /(\.test|-fixture)\.ts$/.test(name));
}

describe("findDirectMkdtemp", () => {
  test.each([
    ["Sync", `const d = ${MK}Sync(join(tmpdir(), "x-"));`],
    ["名前空間付き", `const d = fs.${MK}Sync(join(os.tmpdir(), "x-"));`],
    ["promises", `const d = await ${MK}(join(tmpdir(), "x-"));`],
    ["fs.promises 経由", `const d = await fs.promises.${MK}(join(tmpdir(), "x-"));`],
    ["引数を変数で渡す", `const d = ${MK}Sync(prefix);`],
    ["理由の無い免除", `const d = ${MK}Sync(join(tmpdir(), "x-")); // tmpdir-ok:`],
  ])("直呼び（%s）を拾う", (_, line) => {
    expect(findDirectMkdtemp(`a\n${line}\nb`)).toEqual([`2: ${line}`]);
  });

  test.each([
    ["ヘルパー経由", 'const d = makeTempDir("x-");'],
    ["コメント中の語", `// \`makeProject()\` の ${MK} の外側`],
    ["理由付きの免除", `const d = ${MK}Sync(join(repoRoot, "x-")); // tmpdir-ok: afterEach で消す`],
  ])("直呼びでない行（%s）は拾わない", (_, line) => {
    expect(findDirectMkdtemp(line)).toEqual([]);
  });
});

test("テストは一時ディレクトリを makeTempDir / makeSharedTempDir で作る", () => {
  const files = targets(scriptsDir);
  // 走査が空振りしていないこと（対象 0 件を合格として扱わない）。
  expect(files.map((f) => relative(scriptsDir, f))).toContain("lib/testing/test-tmpdir.test.ts");
  expect(files.length).toBeGreaterThan(40);
  const found = files.flatMap((file) =>
    findDirectMkdtemp(readFileSync(file, "utf8")).map(
      (hit) => `${relative(scriptsDir, file)}:${hit}`,
    ),
  );
  expect(
    found,
    "scripts/lib/testing/test-tmpdir.ts の makeTempDir / makeSharedTempDir を使う",
  ).toEqual([]);
});

// --- 共有のヘルパーのモジュールの最上位の検査 -----------------------------------

// vitest の `isolate: false` では、同じワーカーの後のテストファイルが、共有のヘルパーのモジュールを読み直さずに使う。
// ヘルパーがモジュールの最上位で登録した Hook は最初に読み込んだテストファイルにだけ付き、
// `makeSharedTempDir` で作ったディレクトリは、そのファイルの終わりに消える（docs/testing.md「並列実行」）。
// 落ちるかはテストファイルの並び順で決まり、1 回の全件の成功では気付けないので、書き方をここで落とす。
// `makeTempDirFactory` は、消えたディレクトリを作り直すので対象にしない。
const MODULE_LEVEL_TARGETS = new Set([
  "afterAll",
  "afterEach",
  "beforeAll",
  "beforeEach",
  "makeSharedTempDir",
]);

/** 対象を持つモジュール（vitest と test-tmpdir）か。 */
function isTargetModule(from: string): boolean {
  return from === "vitest" || /(?:^|\/)test-tmpdir(?:\.ts)?$/.test(from);
}

const MODULE_LEVEL_WORDS = new RegExp(`\\b(?:${[...MODULE_LEVEL_TARGETS].join("|")})\\b`);

/** import で別名を付けた対象の名前と、対象を持つモジュールの名前空間の名前を集める。 */
function moduleLevelBindings(file: SourceFile): { names: Set<string>; namespaces: Set<string> } {
  const names = new Set(MODULE_LEVEL_TARGETS);
  const namespaces = new Set<string>();
  for (const statement of file.statements) {
    if (!isImportDeclaration(statement) || !isStringLiteral(statement.moduleSpecifier)) continue;
    const bindings = statement.importClause?.namedBindings;
    if (bindings && isNamespaceImport(bindings)) {
      if (isTargetModule(statement.moduleSpecifier.text)) namespaces.add(bindings.name.text);
    } else if (bindings && isTargetModule(statement.moduleSpecifier.text)) {
      addAliasedNames(bindings, names);
    }
  }
  return { names, namespaces };
}

/** `import { afterAll as cleanup }` の `cleanup` のように、対象に付けた別名を足す。 */
function addAliasedNames(bindings: NamedImports, names: Set<string>): void {
  for (const element of bindings.elements) {
    const imported = (element.propertyName ?? element.name).text;
    if (MODULE_LEVEL_TARGETS.has(imported)) names.add(element.name.text);
  }
}

/** 括弧を外した式を返す。 */
function unwrapParens(expression: Expression): Expression {
  let inner = expression;
  while (isParenthesizedExpression(inner)) inner = inner.expression;
  return inner;
}

/** `describe` か `describe.concurrent` のような、`describe` のメソッドか。 */
function isDescribe(callee: Expression): boolean {
  if (isIdentifier(callee)) return callee.text === "describe";
  return isPropertyAccessExpression(callee) && isDescribe(callee.expression);
}

/** その場で書いた関数（function 式かアロー関数）か。 */
function isInlineFunction(node: Node): node is FunctionExpression | ArrowFunction {
  return isFunctionExpression(node) || isArrowFunction(node);
}

/**
 * 呼び出しが読み込んだときにそのまま実行する関数の本体を返す。
 * 即時に呼ぶ関数（`(() => {...})()`）と、収集のときに呼ばれる `describe` のコールバックである。
 */
function bodiesRunOnLoad(call: CallExpression): Node[] {
  const callee = unwrapParens(call.expression);
  if (isInlineFunction(callee)) return [callee.body];
  if (!isDescribe(callee)) return [];
  return call.arguments
    .map(unwrapParens)
    .filter(isInlineFunction)
    .map((arg) => arg.body);
}

/** モジュールを読み込んだときに実行される、対象の呼び出しを `行番号: 行` で返す。関数の本体の中は見ない。 */
function findModuleLevelHooks(source: string): string[] {
  // 対象の語を含まないファイルは構文木を作らない（別名や名前空間で import しても、元の名前は import 文か呼び出しに現れる）。
  if (!MODULE_LEVEL_WORDS.test(source)) return [];
  return withSourceFile(
    { fileName: "helper.ts", sourceText: source, scriptKind: ScriptKind.TS },
    (file) => {
      const { names, namespaces } = moduleLevelBindings(file);
      const lines = source.split("\n");
      const hits: string[] = [];
      const isTarget = (callee: Expression): boolean => {
        if (isIdentifier(callee)) return names.has(callee.text);
        return (
          isPropertyAccessExpression(callee) &&
          isIdentifier(callee.expression) &&
          namespaces.has(callee.expression.text) &&
          MODULE_LEVEL_TARGETS.has(callee.name.text)
        );
      };
      const visit = (node: Node): void => {
        // 関数の本体と、インスタンスを作るときに評価するプロパティの初期値は、読み込んだときには実行されない。
        // ただし、即時に呼ぶ関数と describe のコールバックの本体は、呼び出しの側（bodiesRunOnLoad）から見る。
        if (isFunctionLike(node)) return;
        if (
          isPropertyDeclaration(node) &&
          !node.getModifiers()?.some((m) => m.kind === SyntaxKind.StaticKeyword)
        ) {
          return;
        }
        if (isCallExpression(node) && isTarget(node.expression)) {
          const line = file.getLineAndCharacterOfPosition(node.getStart(file)).line;
          hits.push(`${line + 1}: ${lines[line]?.trim()}`);
        }
        if (isCallExpression(node)) bodiesRunOnLoad(node).forEach(visit);
        node.forEachChild(visit);
      };
      file.forEachChild(visit);
      return hits;
    },
  );
}

describe("findModuleLevelHooks", () => {
  test.each([
    ["最上位の Hook", "afterAll(() => cleanup());"],
    ["最上位の makeSharedTempDir", 'export const dir = makeSharedTempDir("x-");'],
    ["初期値の式の中", 'const dir = join(makeSharedTempDir("x-"), "a");'],
    ["別名の import", 'import { afterEach as cleanup } from "vitest";\ncleanup(() => {});'],
    ["名前空間の import", 'import * as v from "vitest";\nv.beforeEach(() => {});'],
    [
      "test-tmpdir の名前空間の import",
      'import * as t from "../testing/test-tmpdir.ts";\nconst d = t.makeSharedTempDir("x-");',
    ],
    ["static ブロック", "class A {\n  static {\n    beforeAll(() => {});\n  }\n}"],
    ["static プロパティの初期値", 'class A {\n  static dir = makeSharedTempDir("x-");\n}'],
    ["即時に呼ぶアロー関数の中", "(() => {\n  afterAll(() => {});\n})();"],
    ["即時に呼ぶ function の中", "(function () {\n  beforeEach(() => {});\n})();"],
    ["describe のコールバックの中", 'describe("x", () => {\n  afterEach(() => {});\n});'],
    [
      "describe.concurrent のコールバックの中",
      'describe.concurrent("x", function () {\n  afterAll(() => {});\n});',
    ],
  ])("%s を拾う", (_, source) => {
    expect(findModuleLevelHooks(source)).toHaveLength(1);
  });

  test.each([
    ["関数の本体の中", "export function setup() {\n  afterAll(() => {});\n}"],
    ["アロー関数の本体の中", 'export const make = () => makeSharedTempDir("x-");'],
    ["メソッドの中", "class A {\n  run() {\n    afterEach(() => {});\n  }\n}"],
    ["インスタンスのプロパティの初期値", 'class A {\n  dir = makeSharedTempDir("x-");\n}'],
    ["makeTempDirFactory", 'export const tempDir = makeTempDirFactory("x-");'],
    ["コメントの中", "// afterAll(() => {}) は書かない"],
    ["文字列の中", 'const s = "afterAll(() => {})";'],
    ["名前空間の外のメソッド", "other.afterAll(() => {});"],
    [
      "対象の外のモジュールの別名",
      'import { afterAll as cleanup } from "./db.ts";\ncleanup(() => {});',
    ],
    ["describe 以外に渡すコールバックの中", "register(() => {\n  afterAll(() => {});\n});"],
  ])("%s は拾わない", (_, source) => {
    expect(findModuleLevelHooks(source)).toEqual([]);
  });
});

test("共有のヘルパーは、モジュールの最上位で Hook を登録せず、makeSharedTempDir を呼ばない", () => {
  // setupFiles は、テストファイルごとに読み直され、最上位で Hook を登録するためのファイルなので対象にしない。
  const setupFiles = [vitestConfig.test?.setupFiles ?? []].flat();
  const exempt = new Set(setupFiles.map((path) => join(scriptsDir, "..", path)));
  const files = helperTargets(scriptsDir);
  // 免除の一覧が実在するファイルを指し、走査が空振りしていないこと（対象 0 件を合格として扱わない）。
  expect(setupFiles.length).toBeGreaterThan(0);
  for (const path of exempt) expect(files).toContain(path);
  expect(files.map((f) => relative(scriptsDir, f))).toContain("lib/testing/test-tmpdir.ts");
  expect(files.length).toBeGreaterThan(40);
  const found = files
    .filter((file) => !exempt.has(file))
    .flatMap((file) =>
      findModuleLevelHooks(readFileSync(file, "utf8")).map(
        (hit) => `${relative(scriptsDir, file)}:${hit}`,
      ),
    );
  expect(
    found,
    "共有の一時ディレクトリは makeTempDirFactory で作り、Hook はテストファイルか関数の中で登録する",
  ).toEqual([]);
});

// 検査の対象は、テストが import しうる `scripts/**/*.ts` のうち、`*.test.ts` でないもの。
function helperTargets(dir: string): string[] {
  return walk(dir, (name) => name.endsWith(".ts") && !name.endsWith(".test.ts"));
}
