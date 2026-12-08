#!/usr/bin/env node
// rule の対象のファイルを、エージェントごとの frontmatter の欄で同じに書いているかを確かめる（lefthook pre-commit + CI）。
//
// 1 つの rule（`.agents/rules/<name>.md`）を、3 種類のエージェントが別の欄で読む。
// Claude Code は `paths:`（YAML のリスト）を、GitHub Copilot は `applyTo:`（カンマ区切りの文字列）を読む。
// Antigravity CLI は `trigger: model_decision` と `description:` を読み、description を見て本文を読むかを自分で決める。
// Antigravity CLI は、`trigger:` の無い rule を読まずに捨てる（https://antigravity.google/docs/rules.md）。
// `trigger: glob` の rule は、agy 1.5.26 では、対象に一致するファイルを読んでも編集しても読まれなかった（Issue #1246 の実測）。
// そのため、対象は description の末尾に「対象: a, b」の形で書き、agy が判断に使えるようにする。
// 欄を 1 つだけ直すと、そのエージェントだけが別のファイルで rule を読み、エラーにはならない。
// そこで、`paths:` を原本として、`applyTo:` と description の「対象:」の集合が同じかを比べる。並びとカンマの後の空白は比べない。
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { errorMessage } from "../../../lib/errors.ts";
import { splitFrontmatter } from "../../../lib/text/frontmatter.ts";
import { loadYamlAs } from "../../../lib/text/yaml-as.ts";
import { isCliEntry } from "../../../lib/cli/entry.ts";
import { isArray } from "../../../lib/is-array.ts";
import { CANON_DIR } from "./check-rule-symlinks.ts";

type RuleFrontmatter = {
  paths?: unknown;
  applyTo?: unknown;
  trigger?: unknown;
  description?: unknown;
};

const TARGET_MARK = "対象: ";

/** description の最後の「対象: 」より後を返す。文字列でないか、目印が無ければ null を返す。 */
function descriptionTargets(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const at = value.lastIndexOf(TARGET_MARK);
  return at === -1 ? null : value.slice(at + TARGET_MARK.length);
}

/** カンマ区切りの文字列を、空白を除いた要素の並びにする。文字列でなければ null を返す。 */
function splitList(value: unknown): string[] | null {
  if (typeof value !== "string") return null;
  return value
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s !== "");
}

/** `paths:` を文字列の並びとして読む。リストでないか、文字列でない要素があれば null を返す。 */
function readPaths(value: unknown): string[] | null {
  if (!isArray(value)) return null;
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") return null;
    out.push(item.trim());
  }
  return out;
}

/** 原本の集合と比べ、足りない対象と余分な対象を文にする。同じなら undefined を返す。 */
function diffTargets(label: string, canon: string[], other: string[]): string | undefined {
  const missing = canon.filter((p) => !other.includes(p));
  const extra = other.filter((p) => !canon.includes(p));
  if (missing.length === 0 && extra.length === 0) return undefined;
  const parts: string[] = [];
  if (missing.length) parts.push(`足りない: ${missing.join(", ")}`);
  if (extra.length) parts.push(`余分: ${extra.join(", ")}`);
  return `${label} が paths: と違う（${parts.join(" / ")}）`;
}

/** 1 つの rule の frontmatter を確かめ、違反の文を返す。 */
export function ruleTargetViolations(text: string): string[] {
  const split = splitFrontmatter(text);
  if (!split) return ["frontmatter が無い"];
  let fm: RuleFrontmatter | null;
  try {
    fm = loadYamlAs<RuleFrontmatter | null>(split.fm);
  } catch (error) {
    return [`frontmatter の YAML を読めない: ${errorMessage(error)}`];
  }
  const paths = readPaths(fm?.paths);
  if (paths === null || paths.length === 0) {
    return ["paths: が無いか、文字列のリストでない（Claude Code が対象を決められない）"];
  }
  const out: string[] = [];
  if (fm?.trigger !== "model_decision") {
    out.push("trigger: model_decision が無い（Antigravity CLI は rule を読まない）");
  }
  const fields = [
    ["applyTo:", fm?.applyTo, "GitHub Copilot"],
    ["description: の「対象:」", descriptionTargets(fm?.description), "Antigravity CLI"],
  ] as const;
  for (const [label, value, agent] of fields) {
    const list = splitList(value);
    if (list === null) {
      out.push(`${label} が無いか、文字列でない（${agent} が対象を決められない）`);
      continue;
    }
    const diff = diffTargets(label, paths, list);
    if (diff !== undefined) out.push(diff);
  }
  return out;
}

/**
 * @param root リポジトリのルート（テストでは一時ディレクトリ）
 * @returns rules は走査した rule の相対パス、violations は「パス: 違反」の文
 */
export function checkRuleTargets(root: string) {
  const canonDir = join(root, CANON_DIR);
  if (!existsSync(canonDir)) {
    return { rules: [], violations: [`${resolve(canonDir)}: rule のディレクトリが無い`] };
  }
  const rules = readdirSync(canonDir)
    .filter((f) => f.endsWith(".md"))
    .sort()
    .map((f) => `${CANON_DIR}/${f}`);
  const violations: string[] = [];
  for (const rule of rules) {
    for (const v of ruleTargetViolations(readFileSync(join(root, rule), "utf8"))) {
      violations.push(`${rule}: ${v}`);
    }
  }
  return { rules, violations };
}

if (isCliEntry(import.meta.url)) {
  const root = process.argv[2] ?? process.cwd();
  const { rules, violations } = checkRuleTargets(root);
  if (rules.length === 0) {
    console.error(`rule-targets: 走査した rule が 0 件（${resolve(join(root, CANON_DIR))}）。`);
    console.error("Fix: 対象を取り違えていないか確認する。0 件は「違反なし」ではない。");
    process.exit(1);
  }
  if (violations.length) {
    console.error(
      `rule-targets: ${rules.length} 件の rule を走査し、${violations.length} 件の不備:`,
    );
    for (const v of violations) console.error(`  - ${v}`);
    console.error(
      'Fix: paths: を原本にして、applyTo: に "a,b"、description: の末尾に "要約。対象: a, b" の形で同じ対象を並べ、trigger: model_decision を書く。',
    );
    process.exit(1);
  }
  console.log(`rule-targets: OK（${rules.length} 件）`);
}
