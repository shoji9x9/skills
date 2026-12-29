// Claude Code（anthropics/claude-code-action）の実行記録（execution_file）から、
// 追跡 Issue に載せてよい決まった語彙の失敗理由（利用上限など）を見分ける。
//
// 実行記録の本文（result の文字列やツールの出力）には、リポジトリの内部情報や脆弱性の詳細が含まれうる。
// そのため、公開の追跡 Issue に載せるのは、決まった語彙（usage_limit_reached・rate_limit）に
// 対応づけた文だけに限り、記録の文字列は一切出力しない。
// 記録が無い・読めない・JSON でない・最後の result が知らない値のときは、何も出力せず exit 0 で終わる
// （呼び出し側のワークフローは、従来の一般的な文のままにする）。
//
// 外部のパッケージを import しない。security-audit.yml と self-review.yml のどちらも、
// pnpm install を行わないジョブから node で直接起動する。
//
// 使い方:
//   node scripts/weekly/claude-execution-failure.ts <execution-file>
import { readFileSync } from "node:fs";
import { isCliEntry } from "../lib/cli/entry.ts";
import { isRecord } from "../lib/guards.ts";
import { isArray } from "../lib/is-array.ts";

type ClaudeFailureKind = "usage_limit_reached" | "rate_limit";

const RATE_LIMIT_ERRORS = new Set(["rate_limit", "rate_limit_error"]);

/**
 * 実行記録（SDK のメッセージの配列）の最後の result から、決まった語彙の失敗理由を返す。
 * 該当しない・形が違う・知らない値のときは null を返す。
 */
export function classifyClaudeExecutionFailure(value: unknown): ClaudeFailureKind | null {
  if (!isArray(value)) return null;
  let lastResult: Record<string, unknown> | null = null;
  for (const entry of value) {
    if (isRecord(entry) && entry["type"] === "result") lastResult = entry;
  }
  if (lastResult === null || lastResult["is_error"] !== true) return null;

  const status = lastResult["api_error_status"];
  const apiError = lastResult["api_error"];

  if (
    apiError === "usage_limit_reached" &&
    (status === undefined || status === null || status === 429)
  ) {
    return "usage_limit_reached";
  }

  if (
    status === 429 &&
    (apiError === undefined ||
      apiError === null ||
      apiError === "" ||
      (typeof apiError === "string" && RATE_LIMIT_ERRORS.has(apiError)))
  ) {
    return "rate_limit";
  }

  return null;
}

/** 実行記録のファイルを読み、失敗理由の語彙を返す。ファイルが無い・読めない・JSON でないときは null。 */
export function classifyClaudeExecutionFailureFile(path: string): ClaudeFailureKind | null {
  if (path === "") return null;
  let source: string;
  try {
    source = readFileSync(path, "utf8");
  } catch {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch {
    return null;
  }
  return classifyClaudeExecutionFailure(parsed);
}

const USAGE = "使い方: node scripts/weekly/claude-execution-failure.ts <execution-file>";

export function main(args: readonly string[]): number {
  if (args.length !== 1) {
    console.error(USAGE);
    return 2;
  }
  const kind = classifyClaudeExecutionFailureFile(args[0] ?? "");
  if (kind !== null) console.log(kind);
  return 0;
}

if (isCliEntry(import.meta.url)) process.exit(main(process.argv.slice(2)));
