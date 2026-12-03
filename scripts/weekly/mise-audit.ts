// mise で管理するツール（mise.toml）のバージョンを、`mise audit --json` で OSV.dev の advisory と照合する。
// 週次のワークフロー（.github/workflows/mise-audit.yml）が実行し、見つかった advisory を追跡 Issue に載せる。
// Dependabot alerts と pnpm audit は pnpm-lock.yaml の npm の依存だけを見るので、mise のツールの脆弱性を知らせる方法はこのスクリプトだけである。
// 見つかったときの直し方は docs/vulnerability-handling.md「mise のツールの脆弱性」にある。
//
// `mise audit` は、advisory を見つけたときと、照合に失敗したとき（OSV.dev に接続できないなど）の両方で 1 を返す。
// そのため、終了コードと JSON の中身を合わせて判定し、確かめられなかったものを「advisory なし」として扱わない。次のときは exit 1 で止まる。
// mise を起動できない・0 と 1 以外で終わる・出力が JSON でないか形が違う・終了コードと advisory の有無が食い違う。
// 照合できなかったツール（出力の `unchecked`）は、本文に書き、advisory が無い週もログに警告として出す。
//
// 使い方: node scripts/weekly/mise-audit.ts --out <本文のパス> --comment-out <コメントのパス> [--previous <前回の本文のパス>]
// 標準出力の最後の行に `due=<advisory の件数>` を出す。件数が 0 のときも本文とコメントのファイルは書く。
// 前回の本文を渡すと、前回との差分（新規・継続・解消）を本文とコメントに書く（#508 の追跡 Issue の更新規則）。
// mise はリポジトリの直下で起動する（mise.toml と mise.lock を読ませるため）。
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isCliEntry } from "../lib/cli/entry.ts";
import { errorMessage } from "../lib/errors.ts";
import { isNonBlankString, isRecord } from "../lib/guards.ts";
import { isArray } from "../lib/is-array.ts";
import {
  formatDiffComment,
  naturalOrder,
  parseTrackingCli,
  tableCell,
  trackingKeys,
} from "../lib/text/tracking-diff.ts";

export type Advisory = {
  tool: string;
  version: string;
  id: string;
  severity: string | null;
  fixed: string[];
  summary: string;
};
export type Unchecked = { tool: string; version: string };
export type AuditResult = { advisories: Advisory[]; unchecked: Unchecked[] };

/** `mise audit --json` を実行した結果。status は終了コード（起動できなければ null）。 */
export type RunResult = { status: number | null; stdout: string; stderr: string; error?: Error };
export type Runner = () => RunResult;

/** リポジトリの直下。呼び出した位置に関わらず、mise にリポジトリの mise.toml と mise.lock を読ませる。 */
const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));

const defaultRunner: Runner = () => {
  const r = spawnSync("mise", ["audit", "--json"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, error: r.error };
};

function requiredString(item: Record<string, unknown>, key: string, where: string): string {
  const value = item[key];
  if (!isNonBlankString(value)) throw new Error(`${where} の ${key} が空でない文字列でない`);
  return value;
}

/** advisory と照合できなかったツールに共通の、ツールの名前とバージョンを読む。 */
function toolAt(item: Record<string, unknown>, where: string): Unchecked {
  return {
    tool: requiredString(item, "tool", where),
    version: requiredString(item, "version", where),
  };
}

function parseAdvisory(item: unknown, index: number): Advisory {
  const where = `vulnerabilities[${index}]`;
  if (!isRecord(item)) throw new Error(`${where} が object でない`);
  const { severity, fixed, summary } = item;
  if (severity !== null && !isNonBlankString(severity))
    throw new Error(`${where} の severity が null でも空でない文字列でもない`);
  if (!isArray(fixed) || !fixed.every(isNonBlankString))
    throw new Error(`${where} の fixed が文字列の配列でない`);
  if (typeof summary !== "string") throw new Error(`${where} の summary が文字列でない`);
  return {
    ...toolAt(item, where),
    id: requiredString(item, "id", where),
    severity,
    fixed,
    summary,
  };
}

function parseUnchecked(item: unknown, index: number): Unchecked {
  const where = `unchecked[${index}]`;
  if (!isRecord(item)) throw new Error(`${where} が object でない`);
  return toolAt(item, where);
}

/**
 * `mise audit --json` の実行結果を読む。確かめられなかったとき（起動の失敗・照合の失敗・想定外の形・終了コードとの食い違い）は例外を投げる。
 * 終了コード 1 は advisory を見つけたときにだけ受け取り、advisory が 0 件の 1 は照合の失敗として扱う。
 */
export function parseAudit(result: RunResult): AuditResult {
  if (result.error !== undefined) throw new Error(`mise を起動できない: ${result.error.message}`);
  const { status } = result;
  const stderr = result.stderr.trim();
  if (status !== 0 && status !== 1)
    throw new Error(`mise audit が ${String(status)} で終わった: ${stderr}`);
  let report: unknown;
  try {
    report = JSON.parse(result.stdout);
  } catch {
    throw new Error(`mise audit の出力が JSON でない（終了コード ${status}）: ${stderr}`);
  }
  if (!isRecord(report)) throw new Error("mise audit の出力が object でない");
  const { vulnerabilities, unchecked } = report;
  if (!isArray(vulnerabilities)) throw new Error("mise audit の vulnerabilities が配列でない");
  if (!isArray(unchecked)) throw new Error("mise audit の unchecked が配列でない");
  const advisories = vulnerabilities.map(parseAdvisory);
  if ((status === 1) !== advisories.length > 0)
    throw new Error(
      `mise audit の終了コード ${status} と advisory の件数 ${advisories.length} が食い違う: ${stderr}`,
    );
  const keys = new Set<string>();
  for (const a of advisories) {
    const key = advisoryKey(a);
    // 本文に埋めた識別子は、次の実行が KEY_FORM で読む。読めない識別子を書くと、次の週から毎回失敗するので、ここで止める。
    if (!KEY_FORM.test(key))
      throw new Error(`advisory の識別子に空白がある: ${JSON.stringify(key)}`);
    if (keys.has(key)) throw new Error(`同じ advisory が 2 回ある: ${key}`);
    keys.add(key);
  }
  return {
    advisories: advisories.toSorted((a, b) => naturalOrder(advisoryKey(a), advisoryKey(b))),
    unchecked: unchecked.map(parseUnchecked),
  };
}

/** 前回との差分に使う識別子。ツールのバージョンを上げると、前回の識別子が「解消」、上げた先にも残れば今回の識別子が「新規」になる。 */
const advisoryKey = (a: Advisory): string => `${a.tool}@${a.version} ${a.id}`;

/** 識別子の形。ツール・バージョン・ID のどれにも空白を含めない。 */
const KEY_FORM = /^\S+@\S+ \S+$/u;

const tracking = trackingKeys({
  marker: "mise-audit",
  keyForm: KEY_FORM,
  keyOf: advisoryKey,
});

/** 前回の本文に埋めた識別子の一覧を読む（目印が無ければ空、読めなければ例外）。 */
export const previousKeys = tracking.previousKeys;

const toolVersion = (t: Unchecked): string => `${t.tool}@${t.version}`;

/** 追跡 Issue の本文。最後の行に、次の実行が差分に使う識別子の一覧を埋める。 */
export function formatBody(result: AuditResult, previous: readonly string[] = []): string {
  const { advisories, unchecked } = result;
  const { kept, resolved } = tracking.diff(advisories, previous);
  const keptSet = new Set(kept);
  const lines = [
    "`mise.toml` のツールのバージョンに、OSV.dev の advisory が見つかりました（`mise audit`）。",
    "この Issue は `mise audit` ワークフローが作成・更新・クローズします。",
    "",
    `advisory: ${advisories.length} 件`,
    "",
  ];
  if (advisories.length > 0) {
    lines.push(
      "| ツール | バージョン | ID | severity | 修正版 | 概要 | 前回から |",
      "| --- | --- | --- | --- | --- | --- | --- |",
    );
    for (const a of advisories) {
      const link = `[${tableCell(a.id)}](https://osv.dev/vulnerability/${encodeURIComponent(a.id)})`;
      const fixed = a.fixed.length > 0 ? a.fixed.join("、") : "なし";
      const state = keptSet.has(advisoryKey(a)) ? "継続" : "新規";
      lines.push(
        `| ${tableCell(a.tool)} | ${tableCell(a.version)} | ${link} | ${tableCell(a.severity ?? "不明")} | ${tableCell(fixed)} | ${tableCell(a.summary)} | ${state} |`,
      );
    }
    lines.push(
      "",
      "直し方は `docs/vulnerability-handling.md` の「mise のツールの脆弱性」にあります。",
    );
  }
  lines.push(
    "",
    unchecked.length > 0
      ? `照合できなかったツール（advisory の有無を確かめていない）: ${unchecked.map((t) => `\`${toolVersion(t)}\``).join("、")}`
      : "照合できなかったツール: なし",
  );
  if (resolved.length > 0) lines.push("", `前回から解消したもの: ${resolved.join("、")}`);
  lines.push("", tracking.markerLine(advisories));
  return `${lines.join("\n")}\n`;
}

/** 追跡 Issue に足すコメント。本文の更新だけでは通知が届かないので、差分をコメントにも書く。 */
export function formatComment(
  advisories: readonly Advisory[],
  previous: readonly string[],
): string {
  return formatDiffComment("advisory", advisories.length, tracking.diff(advisories, previous));
}

export function main(args: readonly string[], run: Runner = defaultRunner): number {
  const options = parseTrackingCli(args);
  if (options === null) {
    console.error(
      "使い方: node scripts/weekly/mise-audit.ts --out <本文のパス> --comment-out <コメントのパス> [--previous <前回の本文のパス>]",
    );
    return 2;
  }
  try {
    const previous =
      options.previous === undefined ? [] : previousKeys(readFileSync(options.previous, "utf8"));
    const result = parseAudit(run());
    writeFileSync(options.out, formatBody(result, previous));
    writeFileSync(options.commentOut, formatComment(result.advisories, previous));
    if (result.unchecked.length > 0)
      console.log(
        `::warning::mise audit が照合できなかったツール（advisory の有無を確かめていない）: ${result.unchecked.map(toolVersion).join(", ")}`,
      );
    console.log(`due=${result.advisories.length}`);
    return 0;
  } catch (error) {
    console.error(`mise-audit: 確かめられない: ${errorMessage(error)}`);
    return 1;
  }
}

if (isCliEntry(import.meta.url)) process.exit(main(process.argv.slice(2)));
