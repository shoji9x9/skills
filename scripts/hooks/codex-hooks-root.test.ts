// .codex/hooks.json のコマンドが、Hook の cwd に関わらずメインのチェックアウトのスクリプトを実行することを確かめる。
//
// | 軸 | 値 |
// | --- | --- |
// | cwd | メインのチェックアウト直下 / サブディレクトリ / linked worktree / git の外 |
// | 環境変数 | CLAUDE_PROJECT_DIR・GIT_DIR・GIT_COMMON_DIR・GIT_WORK_TREE・CDPATH が別の場所を指す |
// | worktree の改変 | worktree 側に同名のスクリプトがあっても、メインのチェックアウト側を実行する |
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { isRecord } from "../lib/guards.ts";
import { isArray } from "../lib/is-array.ts";
import { CHILD_TIMEOUT_MS } from "../lib/testing/child-timeout.ts";
import { makeTempDir } from "../lib/testing/test-tmpdir.ts";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const hooksJsonPath = join(repoRoot, ".codex/hooks.json");

type HookCommandEntry = { event: string; command: string; blocksOnUnresolved: boolean };

const SCRIPT_PATHS = [
  ".agents/skills/kaizen/scripts/kaizen-stop-mark.sh",
  ".agents/skills/kaizen/scripts/kaizen-precommit-gate.sh",
  "scripts/hooks/bash-command-guard.sh",
  ".agents/skills/git-worktree/scripts/git-worktree-branch-guard.sh",
  ".agents/skills/agent-usage/scripts/precommit-gate.sh",
  ".agents/skills/kaizen/scripts/kaizen-context-inject.sh",
];

function collectGroupHookCommands(event: string, group: unknown): HookCommandEntry[] {
  if (!isRecord(group) || !isArray(group["hooks"])) return [];
  const entries: HookCommandEntry[] = [];
  for (const hook of group["hooks"]) {
    if (!isRecord(hook) || typeof hook["command"] !== "string") continue;
    const command = hook["command"];
    const isNotifyOnly = command.includes("git-worktree-branch-guard.sh");
    entries.push({ event, command, blocksOnUnresolved: event === "PreToolUse" && !isNotifyOnly });
  }
  return entries;
}

function readCodexHookCommands(): HookCommandEntry[] {
  const parsed: unknown = JSON.parse(readFileSync(hooksJsonPath, "utf8"));
  if (!isRecord(parsed) || !isRecord(parsed["hooks"])) {
    throw new Error(".codex/hooks.json に hooks オブジェクトが無い");
  }
  const entries: HookCommandEntry[] = [];
  for (const [event, groups] of Object.entries(parsed["hooks"])) {
    if (!isArray(groups)) continue;
    for (const group of groups) {
      entries.push(...collectGroupHookCommands(event, group));
    }
  }
  return entries;
}

function writeStubScripts(root: string, marker: string) {
  for (const rel of SCRIPT_PATHS) {
    const full = join(root, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, `#!/usr/bin/env bash\nprintf '%s:%s\\n' '${marker}' "$0"\n`);
  }
}

function setupFixtureRepos() {
  const base = makeTempDir("codex-hooks-root-");
  const mainRepo = join(base, "main");
  const subDir = join(mainRepo, "nested/sub");
  const worktreeDir = join(base, "wt");
  const outsideDir = join(base, "outside");
  const decoyDir = join(base, "decoy");
  mkdirSync(subDir, { recursive: true });
  mkdirSync(outsideDir, { recursive: true });
  mkdirSync(join(decoyDir, ".git"), { recursive: true });

  execFileSync("git", ["init", "-q"], { cwd: mainRepo, timeout: CHILD_TIMEOUT_MS });
  execFileSync("git", ["config", "user.email", "t@example.com"], {
    cwd: mainRepo,
    timeout: CHILD_TIMEOUT_MS,
  });
  execFileSync("git", ["config", "user.name", "t"], { cwd: mainRepo, timeout: CHILD_TIMEOUT_MS });
  writeStubScripts(mainRepo, "MAIN");
  execFileSync("git", ["add", "-A"], { cwd: mainRepo, timeout: CHILD_TIMEOUT_MS });
  execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: mainRepo, timeout: CHILD_TIMEOUT_MS });
  execFileSync("git", ["worktree", "add", "-q", "-b", "wt-branch", worktreeDir, "HEAD"], {
    cwd: mainRepo,
    timeout: CHILD_TIMEOUT_MS,
  });
  writeStubScripts(worktreeDir, "WORKTREE");
  writeStubScripts(outsideDir, "OUTSIDE");
  writeStubScripts(decoyDir, "DECOY");

  const poisonedEnv: NodeJS.ProcessEnv = {
    ...process.env,
    CLAUDE_PROJECT_DIR: decoyDir,
    CDPATH: decoyDir,
    GIT_DIR: join(decoyDir, ".git"),
    GIT_COMMON_DIR: join(decoyDir, ".git"),
    GIT_WORK_TREE: decoyDir,
  };
  return { mainRepo, subDir, worktreeDir, outsideDir, poisonedEnv };
}

describe(".codex/hooks.json のスクリプト解決", () => {
  const entries = readCodexHookCommands();

  test("すべてのコマンドが CLAUDE_PROJECT_DIR と git rev-parse --show-toplevel に頼らない", () => {
    expect(entries.length).toBeGreaterThanOrEqual(6);
    for (const { command } of entries) {
      expect(command).not.toContain("CLAUDE_PROJECT_DIR");
      expect(command).not.toContain("--show-toplevel");
      expect(command).toContain("--git-common-dir");
    }
  });

  test("メイン直下・サブディレクトリ・linked worktree ではメイン側を実行し、git の外では実行しない", () => {
    const { mainRepo, subDir, worktreeDir, outsideDir, poisonedEnv } = setupFixtureRepos();
    for (const { command, blocksOnUnresolved } of entries) {
      for (const cwd of [mainRepo, subDir, worktreeDir]) {
        const res = spawnSync("bash", ["-c", command], {
          cwd,
          env: poisonedEnv,
          encoding: "utf8",
          timeout: CHILD_TIMEOUT_MS,
        });
        expect(res.status, res.stderr).toBe(0);
        expect(res.stdout.trim()).toMatch(/^MAIN:/);
      }

      const outsideRes = spawnSync("bash", ["-c", command], {
        cwd: outsideDir,
        env: poisonedEnv,
        encoding: "utf8",
        timeout: CHILD_TIMEOUT_MS,
      });
      expect(outsideRes.status).toBe(blocksOnUnresolved ? 2 : 1);
      expect(outsideRes.stdout).toBe("");
    }
  });
});
