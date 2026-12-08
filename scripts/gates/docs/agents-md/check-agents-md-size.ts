#!/usr/bin/env node
// AGENTS.md のサイズをチェックする（lefthook pre-commit + CI）。
//
// なぜ要るか: エージェントは AGENTS.md を決まったバイト数までしか読まず、超えた分を切り捨てる。
// Codex は `project_doc_max_bytes` まで読む（デフォルトは 32 KiB。openai/codex の codex-rs/core/src/agents_md.rs）。
// Antigravity CLI（agy 1.5.26）は 24,000 バイトまで読む（Issue #1243 の実測）。切り詰めた位置には `<truncated N bytes>` が入る。
// 切り捨てられても警告はログに出るだけなので、気づかないまま後半の規約が届かなくなる。そこで、小さい方の 24,000 バイトを超えたら失敗にする。
// AGENTS.md が無い・読めないときは判定できないので exit 2、サイズの違反は exit 1。
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { errorMessage } from "../../../lib/errors.ts";
import { isCliEntry } from "../../../lib/cli/entry.ts";

const TARGET_PATH = "AGENTS.md";
/** Antigravity CLI が 1 ファイルから読むバイト数。Codex の `project_doc_max_bytes` のデフォルト（32 KiB）より小さい。 */
export const LIMIT_BYTES = 24000;

export function main(argv: string[]) {
  const root = argv.find((a) => a !== "--") ?? process.cwd();
  let size: number;
  try {
    size = readFileSync(join(root, TARGET_PATH)).length;
  } catch (error) {
    console.error(
      `agents-md-size: 判定できない: ${TARGET_PATH} を読めない: ${errorMessage(error)}`,
    );
    return 2;
  }
  if (size > LIMIT_BYTES) {
    console.error(
      `agents-md-size: ${TARGET_PATH} は ${size} バイトで、Antigravity CLI が読む上限の ${LIMIT_BYTES} バイトを超えている。` +
        "詳細は docs/ へ移し、AGENTS.md には常に必要な要点だけを残す（.agents/rules/doc-altitude.md）。",
    );
    return 1;
  }
  console.log(
    `agents-md-size: OK（${TARGET_PATH} は ${size} バイト、上限は ${LIMIT_BYTES} バイト）`,
  );
  return 0;
}

if (isCliEntry(import.meta.url)) process.exit(main(process.argv.slice(2)));
