// PR の CI の `Unit tests` ジョブで、テストの本体を実行するかを、ベースとの差分から決める（Issue #1322）。
//
// 実行しないのは、差分のすべてが、テストの結果を変えない文書（isTestFreeDocument）の追加か変更のときだけである。
// 一覧に無いパス・削除・移動（削除と追加に分かれる）・ファイルと symlink の間の変更が 1 件でもあれば実行する。
// 差分が 0 件のときと、差分を取れないときも実行する。
//
// 一覧に載せてよいのは、次のどちらかを満たす文書だけである。
// - どのテストも、リポジトリの実物を読まない
// - 読むテストはあるが、中身に依存しない（実行の前後で同じかだけを見る）か、`Lint` ジョブが同じ検査を全件で実行する。
//   後者は check-control-chars・check-doc-refs・check-time-sensitive-prose・check-version-mentions である。
//
// 実物の文書を読むテストを足すときは、その文書を一覧から外す（docs/testing.md「文書だけを変えた PR」）。
//
// 依存を入れる前に起動するので、外部のパッケージを import しない。
import { splitChangedSince } from "../lib/cli/changed-since.ts";
import { isCliEntry } from "../lib/cli/entry.ts";
import { errorMessage } from "../lib/errors.ts";
import { runGit } from "../lib/git.ts";

/** テストが中身を読まない `docs/` の直下の文書。新しい文書は、載せるまでテストを実行する。 */
const DOCS = new Set(
  [
    "claude-review",
    "directory-layout",
    "orca-workspace",
    "package-manager",
    "pricing-drift",
    "security-scanning",
    "self-review-fix-procedure",
    "self-review-procedure",
    "skill-development",
    "skill-eval-executors",
    "testing",
    "tooling",
    "vulnerability-handling",
    "weekly-schedule",
  ].map((name) => `docs/${name}.md`),
);

/** 1 件 1 ファイルで増えるか、件数の多い文書と記録の置き場所。 */
const PATTERNS = [
  // agent-usage がコミットのたびに足す利用の記録。ほとんどの PR が含む
  /^\.agent-usage\/records\/.+\.csv$/,
  /^\.kaizen\/(?:archive\/)?[^/]+\.md$/,
  // eval の結果の要約
  /^tests\/.+\.md$/,
  /^docs\/slides\/.+\.md$/,
  /^docs\/slides\/decks\/.+\/slides\/[^/]+\.html$/,
];

/** PATTERNS に当たるが、check-control-chars.test.ts が中身を検出の入力に使う学び。 */
const READ_BY_TESTS = /\/2026-09-18-control-characters-rejected-in-tool-arguments\.md$/;

/** 中身を変えてもテストの結果が変わらない文書か。 */
export function isTestFreeDocument(path: string): boolean {
  if (READ_BY_TESTS.test(path)) return false;
  return DOCS.has(path) || PATTERNS.some((re) => re.test(path));
}

type Change = { status: string; path: string };

/** `git diff --name-status --no-renames -z` の出力（状態とパスが NUL 区切りで交互に並ぶ）を読む。 */
function parseNameStatus(out: string): Change[] {
  const fields = out.split("\0");
  // 出力は NUL で終わるので、最後の要素は空になる
  if (fields.pop() !== "" || fields.length % 2 !== 0) throw new Error("差分の出力を読めない");
  const changes: Change[] = [];
  for (let i = 0; i < fields.length; i += 2) {
    changes.push({ status: fields[i], path: fields[i + 1] });
  }
  return changes;
}

type Decision = { run: boolean; reason: string };

/** `ref...HEAD` の差分から、テストを実行するかを決める。 */
export function decide(root: string, ref: string): Decision {
  const changes = parseNameStatus(
    runGit(root, ["diff", "--name-status", "--no-renames", "-z", `${ref}...HEAD`], {
      what: `${ref} からの差分を取れない`,
    }),
  );
  if (changes.length === 0) return { run: true, reason: "差分が 0 件である" };
  const hit = changes.find((c) => !/^[AM]$/.test(c.status) || !isTestFreeDocument(c.path));
  if (hit) {
    return {
      run: true,
      reason: `テストの結果を変えうる変更がある（${hit.status} ${JSON.stringify(hit.path)}）`,
    };
  }
  return {
    run: false,
    reason: `変えた ${changes.length} 件は、すべてテストの結果を変えない文書である`,
  };
}

/** 引数を読んで判定する。判定できないときは、テストを実行すると決める。 */
function decideFromArgs(argv: string[]): Decision {
  try {
    const { ref, rest } = splitChangedSince(argv);
    if (ref === undefined || rest.length > 0) throw new Error("--changed-since <ref> だけを渡す");
    return decide(process.cwd(), ref);
  } catch (error) {
    return { run: true, reason: `判定できない: ${errorMessage(error)}` };
  }
}

/** 判定を `run=true` か `run=false` の行で stdout に、理由を stderr に出す。 */
function main(argv: string[]): void {
  const { run, reason } = decideFromArgs(argv);
  console.error(`unit-tests-scope: テストを${run ? "実行する" : "実行しない"}: ${reason}`);
  console.log(`run=${String(run)}`);
}

if (isCliEntry(import.meta.url)) main(process.argv.slice(2));
