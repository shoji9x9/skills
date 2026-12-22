// Antigravity CLI（agy）の kaizen の Hook（Issue #1248）。
//
// agy からは、同梱の agy-hook-adapter.sh で Stop・PreToolUse・SessionStart のスクリプトを包んで、`-agy` を付けて登録する。
// 変換の処理は、入力の conversationId を session_id に、workspacePaths を CLAUDE_PROJECT_DIR にして渡し、
// PreToolUse の exit 2 を {"decision":"deny"} にする。
// エージェントは登録の `-agy` と transcript の形で決め、環境変数では決めない。
// Claude Code から起動した agy の Hook は、CLAUDECODE・CLAUDE_CODE_SESSION_ID・CLAUDE_PROJECT_DIR を引き継ぐ。
// そこで、Claude Code の変数を付けたまま実行し、センチネルが agy のものになり、agy の作業ツリーに書かれることを確かめる。

import { describe, expect, test } from "vitest";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnAsync } from "../../../lib/spawn-async.ts";
import { CHILD_TIMEOUT_MS } from "../../../lib/testing/child-timeout.ts";
import { gitInit } from "../../../lib/testing/repo-file.ts";
import { parseJsonAs } from "../../../lib/parse-as.ts";
import { kaizenEnv } from "../kaizen-config-env.ts";
import { agyPlanner, agyToolResult, agyUserInput } from "../extract/agy-transcript-helpers.ts";
import { makeProject, runGate, scriptsDir, tempDir } from "./kaizen-precommit-gate-helpers.ts";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const adapter = join(scriptsDir, "agy-hook-adapter.sh");

const CONVERSATION = "0b5e1c2d-agy-conversation";

const noCandidate = [
  agyUserInput("README の表を整えてください"),
  agyToolResult("Command exited with code 0.\n\nCommand output:\nok"),
  agyPlanner("整えました。"),
];
const withToolError = [
  agyUserInput("README の表を整えてください"),
  agyToolResult("Command exited with code 2.\n\nCommand output:\nls: cannot access"),
  agyPlanner("失敗しました。"),
];

function writeTranscript(dir: string, lines: string[]) {
  // agy の transcript は brain/<conversationId>/.system_generated/logs/transcript_full.jsonl に置かれる。
  const logs = join(dir, "brain", CONVERSATION, ".system_generated", "logs");
  mkdirSync(logs, { recursive: true });
  const path = join(logs, "transcript_full.jsonl");
  writeFileSync(path, `${lines.join("\n")}\n`);
  return path;
}

function gitRepo(prefix: string) {
  const dir = tempDir(prefix);
  gitInit(dir);
  return dir;
}

const pendingSentinels = (project: string) =>
  existsSync(join(project, ".kaizen"))
    ? readdirSync(join(project, ".kaizen")).filter((n) => n.startsWith(".pending-extract"))
    : [];

/** agy が Hook に渡す入力（Issue #1243 のコメントで実測した欄）。 */
function agyInput(
  event: string,
  { workspace, transcriptPath }: { workspace: string; transcriptPath: string },
  extra = {},
) {
  return JSON.stringify({
    conversationId: CONVERSATION,
    transcriptPath,
    cwd: workspace,
    workspacePaths: [workspace],
    hookEventName: event,
    ...extra,
  });
}
const stopInput = (workspace: string, transcriptPath: string) =>
  agyInput("Stop", { workspace, transcriptPath }, { continuationActive: false, executionNum: 0 });
const commitInput = (workspace: string, transcriptPath: string) =>
  agyInput(
    "PreToolUse",
    { workspace, transcriptPath },
    {
      toolCall: { id: "t1", name: "run_command", args: { CommandLine: "git commit -m x" } },
    },
  );

/** Claude Code から起動した agy の Hook が引き継ぐ変数を付けた環境。CLAUDE_PROJECT_DIR は別のリポジトリを指す。 */
function inheritedEnv(workspace: string, other: string) {
  return kaizenEnv(workspace, {
    CLAUDECODE: "1",
    CLAUDE_CODE_SESSION_ID: "cc-x",
    CLAUDE_PROJECT_DIR: other,
    ANTIGRAVITY_CONVERSATION_ID: CONVERSATION,
  });
}

async function runWrapped(
  event: string,
  script: string,
  { input, env, cwd }: { input: string; env: NodeJS.ProcessEnv; cwd: string },
) {
  return await spawnAsync(
    "bash",
    [adapter, event, "--", "bash", join(scriptsDir, script), "-agy"],
    {
      timeout: CHILD_TIMEOUT_MS,
      cwd,
      input,
      env,
    },
  );
}

describe.concurrent("コミット前のチェックを -agy で呼んだとき", () => {
  function ownSentinel(
    cwd: string,
    transcript: string,
    name = `.pending-extract-agy.${CONVERSATION}`,
  ) {
    const path = join(cwd, ".kaizen", name);
    // 過去の日付に固定すると、保持期間を過ぎた日から、チェックが他の会話のセンチネルとして回収してしまう。
    writeFileSync(path, `2099-01-01T00:00:00Z\n${transcript}\nagy\n${CONVERSATION}\n`);
    return path;
  }

  test("自分の会話の transcript に候補が無ければ、-agy のセンチネルを消し、checkpoint に agy を記録して通す", async () => {
    const cwd = makeProject();
    const transcript = writeTranscript(cwd, noCandidate);
    const sentinel = ownSentinel(cwd, transcript);
    const gate = await runGate("git commit -m x", {
      cwd,
      transcriptPath: transcript,
      sessionId: CONVERSATION,
      args: ["-agy"],
    });
    expect(gate.status, gate.stderr).toBe(0);
    expect(existsSync(sentinel)).toBe(false);
    const checkpoint = readFileSync(
      join(cwd, ".kaizen", `.extract-checkpoint.${CONVERSATION}`),
      "utf8",
    ).split("\n");
    expect(checkpoint[0]).toBe(transcript);
    expect(checkpoint[2]).toBe("agy");
  });

  test("自分の会話の transcript に候補があれば、センチネルを残して止める", async () => {
    const cwd = makeProject();
    const transcript = writeTranscript(cwd, withToolError);
    const sentinel = ownSentinel(cwd, transcript);
    const gate = await runGate("git commit -m x", {
      cwd,
      transcriptPath: transcript,
      sessionId: CONVERSATION,
      args: ["-agy"],
    });
    expect(gate.status).toBe(2);
    expect(gate.stderr).toContain("tool error: transcript line 2");
    expect(gate.stderr).toContain('--agent "agy"');
    expect(existsSync(sentinel)).toBe(true);
  });

  // 他の会話のセンチネルは、名前のサフィックスと 3 行目のエージェントが合うときだけ自動で解消する。
  test.for<[string, string, boolean, number]>([
    [
      "名前が -agy で 3 行目が agy なら、候補ゼロを確かめて消す",
      `.pending-extract-agy.${CONVERSATION}`,
      false,
      0,
    ],
    [
      "名前にサフィックスが無く 3 行目が agy なら、触らずに知らせる",
      `.pending-extract.${CONVERSATION}`,
      true,
      1,
    ],
    [
      "名前が -codex で 3 行目が agy なら、触らずに知らせる",
      `.pending-extract-codex.${CONVERSATION}`,
      true,
      1,
    ],
  ])("他の会話: %s", async ([, name, remains, status]) => {
    const cwd = makeProject();
    const transcript = writeTranscript(cwd, noCandidate);
    const sentinel = ownSentinel(cwd, transcript, name);
    const gate = await runGate("git commit -m x", {
      cwd,
      sessionId: "own-conversation",
      args: ["-agy"],
    });
    expect(gate.status, gate.stderr).toBe(status);
    expect(existsSync(sentinel)).toBe(remains);
  });

  const recordedPath = (cwd: string) =>
    join(cwd, "brain", CONVERSATION, ".system_generated", "logs", "transcript_full.jsonl");

  test("他の会話: 記録した transcript が実在しなければ、触らずに agy の置き場所と解消のコマンドを知らせる", async () => {
    const cwd = makeProject();
    const sentinel = ownSentinel(cwd, recordedPath(cwd));
    const gate = await runGate("git commit -m x", {
      cwd,
      sessionId: "own-conversation",
      args: ["-agy"],
    });
    expect(gate.status, gate.stderr).toBe(1);
    expect(existsSync(sentinel)).toBe(true);
    expect(gate.stderr).toContain(
      "Antigravity CLI: ~/.gemini/antigravity-cli/brain/<conversationId>/.system_generated/logs/transcript_full.jsonl",
    );
    expect(gate.stderr).toContain(
      `--sentinel-suffix "-agy" --agent "agy" --session-id "${CONVERSATION}"`,
    );
  });

  // 記録したパスに無ければ、同じ会話の .system_generated/*/transcript_full.jsonl から探す。
  test("他の会話: 同じ会話の .system_generated の別のディレクトリに 1 件あれば、それを走査して解消する", async () => {
    const cwd = makeProject();
    const sentinel = ownSentinel(cwd, recordedPath(cwd));
    const moved = join(cwd, "brain", CONVERSATION, ".system_generated", "moved");
    mkdirSync(moved, { recursive: true });
    writeFileSync(join(moved, "transcript_full.jsonl"), `${noCandidate.join("\n")}\n`);
    const gate = await runGate("git commit -m x", {
      cwd,
      sessionId: "own-conversation",
      args: ["-agy"],
    });
    expect(gate.status, gate.stderr).toBe(0);
    expect(existsSync(sentinel)).toBe(false);
  });
});

describe.concurrent("同梱の変換の処理で包んだ Hook（Claude Code の変数を引き継いだ agy）", () => {
  function setup(lines: string[]) {
    const workspace = gitRepo("kaizen-agy-ws-");
    const other = gitRepo("kaizen-agy-other-");
    const transcript = writeTranscript(tempDir("kaizen-agy-home-"), lines);
    return { workspace, other, transcript, env: inheritedEnv(workspace, other) };
  }

  test("Stop は、agy の作業ツリーに conversationId の -agy のセンチネルを立てる", async () => {
    const { workspace, other, transcript, env } = setup(noCandidate);
    const stop = await runWrapped("Stop", "kaizen-stop-mark.sh", {
      input: stopInput(workspace, transcript),
      env,
      cwd: other,
    });
    expect(stop.status, stop.stderr).toBe(0);
    expect(stop.stdout).toBe("");
    expect(pendingSentinels(workspace)).toEqual([`.pending-extract-agy.${CONVERSATION}`]);
    expect(pendingSentinels(other)).toEqual([]);
    const lines = readFileSync(
      join(workspace, ".kaizen", `.pending-extract-agy.${CONVERSATION}`),
      "utf8",
    ).split("\n");
    expect(lines.slice(1, 4)).toEqual([transcript, "agy", CONVERSATION]);
  });

  test.for<[string, string[], string | null, string[]]>([
    [
      "候補があれば deny で止め、センチネルを残す",
      withToolError,
      "kaizen の学び候補",
      [`.pending-extract-agy.${CONVERSATION}`],
    ],
    ["候補が無ければ何も返さずに通し、センチネルを消す", noCandidate, null, []],
  ])("PreToolUse の git commit: %s", async ([, lines, reason, remaining]) => {
    const { workspace, other, transcript, env } = setup(lines);
    const stop = await runWrapped("Stop", "kaizen-stop-mark.sh", {
      input: stopInput(workspace, transcript),
      env,
      cwd: other,
    });
    expect(stop.status, stop.stderr).toBe(0);
    const gate = await runWrapped("PreToolUse", "kaizen-precommit-gate.sh", {
      input: commitInput(workspace, transcript),
      env,
      cwd: other,
    });
    expect(gate.status, gate.stderr).toBe(0);
    if (reason === null) {
      expect(gate.stdout).toBe("");
    } else {
      const out = parseJsonAs<{ decision?: string; reason?: string }>(gate.stdout);
      expect(out.decision).toBe("deny");
      expect(out.reason).toContain(reason);
    }
    expect(pendingSentinels(workspace)).toEqual(remaining);
    expect(pendingSentinels(other)).toEqual([]);
  });
});

// .agents/hooks.json の kaizen の登録。登録のコマンドのパスを書き間違えると、変換の処理は包んだコマンドの
// 起動の失敗を止めずに通すので、登録したコマンドをそのまま実行して確かめる。
// 書き込みが実リポジトリに及ばないように、入力の作業ツリー（workspacePaths と cwd）は一時のリポジトリにする。
// agy は hooks.json のある .agents/ を作業ディレクトリにしてコマンドを起動するので、プロセスの cwd は実リポジトリの .agents にする。
type AgyEntry = { type?: string; command?: string; matcher?: string; hooks?: AgyEntry[] };
function kaizenRegistration(event: "Stop" | "PreToolUse" | "SessionStart") {
  const config = parseJsonAs<Record<string, Record<string, AgyEntry[] | undefined> | undefined>>(
    readFileSync(join(repoRoot, ".agents/hooks.json"), "utf8"),
  );
  const entries = config.kaizen?.[event] ?? [];
  const flat = entries.flatMap((e) =>
    e.hooks
      ? e.hooks.map((h) => ({ matcher: e.matcher, command: h.command }))
      : [{ matcher: undefined, command: e.command }],
  );
  if (flat.length !== 1 || flat[0].command === undefined)
    throw new Error(`.agents/hooks.json の kaizen に ${event} の登録が 1 件ない`);
  return { matcher: flat[0].matcher, command: flat[0].command };
}

describe("実リポジトリ: .agents/hooks.json の kaizen の登録", () => {
  async function runRegistered(
    event: "Stop" | "PreToolUse" | "SessionStart",
    input: string,
    env: NodeJS.ProcessEnv,
  ) {
    return await spawnAsync("bash", ["-c", kaizenRegistration(event).command], {
      timeout: CHILD_TIMEOUT_MS,
      cwd: join(repoRoot, ".agents"),
      input,
      env,
    });
  }

  test("PreToolUse の登録は run_command だけに当てる", () => {
    expect(kaizenRegistration("PreToolUse").matcher).toBe("run_command");
  });

  test("Stop の登録が立てたセンチネルで、PreToolUse の登録が git commit を deny で止める", async () => {
    const workspace = gitRepo("kaizen-agy-real-");
    const transcript = writeTranscript(tempDir("kaizen-agy-real-home-"), withToolError);
    const env = inheritedEnv(workspace, repoRoot);
    const before = pendingSentinels(repoRoot);

    const stop = await runRegistered("Stop", stopInput(workspace, transcript), env);
    expect(stop.status, stop.stderr).toBe(0);
    expect(pendingSentinels(workspace)).toEqual([`.pending-extract-agy.${CONVERSATION}`]);

    const gate = await runRegistered("PreToolUse", commitInput(workspace, transcript), env);
    expect(gate.status, gate.stderr).toBe(0);
    expect(parseJsonAs<{ decision?: string }>(gate.stdout).decision).toBe("deny");
    expect(pendingSentinels(repoRoot)).toEqual(before);
  });

  test("SessionStart の登録は、作業ツリーの学びを injectSteps の systemMessage で渡す", async () => {
    const workspace = gitRepo("kaizen-agy-real-");
    mkdirSync(join(workspace, ".kaizen"));
    writeFileSync(
      join(workspace, ".kaizen", "2026-12-08-agy-note.md"),
      "---\ndate: 2026-12-08\ntype: rule\npriority: high\nstatus: pending\n---\n\n# agy の学び\n\n## 提案\n\nagy-registration-probe\n",
    );
    const env = inheritedEnv(workspace, repoRoot);
    const start = await runRegistered(
      "SessionStart",
      agyInput("SessionStart", { workspace, transcriptPath: "" }),
      env,
    );
    expect(start.status, start.stderr).toBe(0);
    const out = parseJsonAs<{ injectSteps?: { systemMessage?: { systemMessage?: string } }[] }>(
      start.stdout,
    );
    expect(out.injectSteps?.[0]?.systemMessage?.systemMessage).toContain("agy-registration-probe");
  });
});
