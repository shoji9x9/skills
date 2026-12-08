// mise.toml のツールについて、mise.lock で採ったバージョンが、公開の時刻から minimum_release_age の期間たったかを確かめる。
// mise の minimum_release_age は、公開の時刻が日付しか分からないツール（node は nodejs.org の index.json の date）を、
// その日の 0 時に公開されたとして数える。そのため、公開の時刻によっては最大でほぼ 1 日早く期間を満たしたと判定する。
// このチェックは、日付しか分からないツールの公開の時刻を、時刻を持つ情報源（GitHub Release）から取得し直して数える。
//
// 対象は、mise.toml に範囲（`node = "26"`）で書いたツールだけである。
// 厳密なバージョン（`pnpm = "12.25.1"`）で書いたツールは、mise のフィルタも当てないので外す（docs/package-manager.md「broken バージョンを避ける」）。
//
// 公開の時刻は `mise ls-remote --json <tool>` の created_at で読む。
// created_at が 0 時ちょうど（日付しか分からない値）なら、DATE_ONLY_SOURCES の GitHub Release の公開時刻を使う。
// 一覧に無いツールが日付しか返さないときは、判定できないので exit 2 にする（合格として扱わない）。
//
// 使い方: node scripts/gates/supply-chain/check-mise-release-age.ts
// 期間たっていないバージョンがあれば exit 1。mise か gh を起動できない・出力を読めない・公開の時刻が分からないときは exit 2。
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  miseEnv,
  ownMiseTools,
  type MiseList,
  type MiseTool,
} from "../prose/check-version-mentions.ts";
import { isRecord } from "../../lib/guards.ts";
import { isArray } from "../../lib/is-array.ts";
import { errorMessage } from "../../lib/errors.ts";
import { isCliEntry } from "../../lib/cli/entry.ts";

const SPAWN_TIMEOUT_MS = 60_000;
const UNITS: Record<string, number> = { d: 86_400_000, h: 3_600_000, m: 60_000, s: 1_000 };
// 日付しか分からないツールの公開の時刻を取得する先。tag は、バージョンから GitHub Release のタグを作る。
const DATE_ONLY_SOURCES: Record<string, { repo: string; tag: (version: string) => string }> = {
  node: { repo: "nodejs/node", tag: (v) => `v${v}` },
};
// 0 時ちょうどの値は、日付しか分からない値として扱う。本当に 0 時ちょうどに公開したバージョンも同じに扱う。
// DATE_ONLY_SOURCES にあるツールは公開時刻を再取得するだけで判定は変わらないが、無いツールは判定できないとして exit 2 になる。
const DATE_ONLY_RE = /T00:00:00(?:\.0+)?Z$/;

/** チェックが外部に問い合わせる処理。テストでは偽物に差し替える。 */
export type Sources = {
  /** mise.toml の宣言を読む `mise ls --current --json` の出力を返す。 */
  miseList?: MiseList;
  /** `mise settings get minimum_release_age` の値を返す。 */
  minimumReleaseAge: () => string;
  /** `mise ls-remote --json <tool>` の出力を返す。 */
  listRemote: (tool: string) => string;
  /** GitHub Release の公開時刻（published_at）を返す。 */
  releasePublishedAt: (repo: string, tag: string) => string;
};

/** `7d`・`36h`・`90m`・`30s` の形の期間をミリ秒にする。それ以外の形は例外にする。 */
export function parseAge(age: string): number {
  const m = /^(\d+)([dhms])$/.exec(age.trim());
  if (m === null)
    throw new Error(`minimum_release_age「${age}」を読めない（Nd・Nh・Nm・Ns の形だけを読む）`);
  return Number(m[1]) * UNITS[m[2]];
}

/** ls-remote の出力から、version の created_at を返す。無ければ undefined。 */
function createdAt(listed: string, tool: string, version: string): string | undefined {
  const parsed: unknown = JSON.parse(listed);
  if (!isArray(parsed)) throw new Error(`mise ls-remote ${tool} の出力が配列でない`);
  const entry = parsed.find((e) => isRecord(e) && e.version === version);
  if (!isRecord(entry)) return undefined;
  return typeof entry.created_at === "string" ? entry.created_at : undefined;
}

/** ツールのバージョンの公開の時刻。日付しか分からなければ、DATE_ONLY_SOURCES から再取得する。 */
function publishedAt(tool: MiseTool, sources: Sources): Date {
  const created = createdAt(sources.listRemote(tool.name), tool.name, tool.version);
  if (created === undefined)
    throw new Error(`mise ls-remote ${tool.name} に ${tool.version} の公開の時刻が無い`);
  if (!DATE_ONLY_RE.test(created)) return toDate(created, `${tool.name} ${tool.version}`);
  const source = DATE_ONLY_SOURCES[tool.name];
  if (source === undefined)
    throw new Error(
      `${tool.name} ${tool.version} の公開の時刻が日付だけ（${created}）で、時刻を取得する先が DATE_ONLY_SOURCES に無い`,
    );
  return toDate(
    sources.releasePublishedAt(source.repo, source.tag(tool.version)),
    `${source.repo} の ${source.tag(tool.version)}`,
  );
}

function toDate(value: string, label: string): Date {
  const date = new Date(value.trim());
  if (Number.isNaN(date.getTime())) throw new Error(`${label} の公開の時刻「${value}」を読めない`);
  return date;
}

/**
 * 厳密なバージョンで書いたツールか。宣言と解決したバージョンが同じで、X.Y.Z の形のときだけ外す。
 * 範囲の宣言（`26`）がそのまま返ったとき（mise.lock で解決できていない）は、期間を確かめられないので例外にする。
 */
function isExactPin(tool: MiseTool): boolean {
  if (tool.requested !== tool.version) return false;
  if (/^\d+\.\d+\.\d+$/.test(tool.version)) return true;
  throw new Error(
    `${tool.name} の宣言「${tool.requested}」を、mise.lock のバージョンに解決できていない`,
  );
}

/** 範囲で書いたツールのうち、公開から期間がたっていないものを返す。 */
export function checkMiseReleaseAge(root: string, sources: Sources, now: Date = new Date()) {
  const age = parseAge(sources.minimumReleaseAge());
  const cutoff = new Date(now.getTime() - age);
  const tools = ownMiseTools(root, sources.miseList).filter((t) => !isExactPin(t));
  if (tools.length === 0) throw new Error("範囲で書いたツールが mise.toml に 1 件も無い");
  const failures: string[] = [];
  for (const tool of tools) {
    const published = publishedAt(tool, sources);
    if (published > cutoff)
      failures.push(
        `${tool.name} ${tool.version}: 公開は ${published.toISOString()}。` +
          `${new Date(published.getTime() + age).toISOString()} まで採れない`,
      );
  }
  return { checked: tools.length, failures };
}

function run(command: string, args: string[], cwd: string): string {
  const r = spawnSync(command, args, {
    cwd,
    env: miseEnv(),
    encoding: "utf8",
    timeout: SPAWN_TIMEOUT_MS,
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (r.error) throw new Error(`${command} を起動できない: ${r.error.message}`);
  if (r.status !== 0)
    throw new Error(
      `${command} ${args.join(" ")} が ${String(r.status)} で終わった: ${r.stderr.trim()}`,
    );
  return r.stdout;
}

function realSources(root: string): Sources {
  return {
    minimumReleaseAge: () => run("mise", ["settings", "get", "minimum_release_age"], root).trim(),
    // 一覧から期間の中のバージョンを外させない。
    listRemote: (tool) =>
      run("mise", ["ls-remote", "--json", "--minimum-release-age", "0s", tool], root),
    releasePublishedAt: (repo, tag) =>
      run("gh", ["api", `repos/${repo}/releases/tags/${tag}`, "--jq", ".published_at"], root),
  };
}

function main(): number {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
  let result: ReturnType<typeof checkMiseReleaseAge>;
  try {
    result = checkMiseReleaseAge(root, realSources(root));
  } catch (error) {
    console.error(`mise-release-age: チェックできない: ${errorMessage(error)}`);
    return 2;
  }
  if (result.failures.length === 0) {
    console.log(`mise-release-age: OK（${result.checked} 件）`);
    return 0;
  }
  console.error(
    "mise-release-age: 公開から minimum_release_age の期間がたっていないバージョンがある:",
  );
  for (const f of result.failures) console.error(`  - ${f}`);
  console.error(
    "Fix: 期間がたつまで待ってから取り込むか、mise.lock を前のバージョンに戻す（docs/package-manager.md「mise のツールのバージョンの指定」）。",
  );
  return 1;
}

if (isCliEntry(import.meta.url)) process.exit(main());
