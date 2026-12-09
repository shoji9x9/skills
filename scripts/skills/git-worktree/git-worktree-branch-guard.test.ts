import { describe, test, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { parseJsonAs } from "../../lib/parse-as.ts";
import { CHILD_TIMEOUT_MS } from "../../lib/testing/child-timeout.ts";
import { makeSharedTempDir, makeTempDir } from "../../lib/testing/test-tmpdir.ts";

// git-worktree-branch-guard.sh は「worktree の作成手段が branch を作る呼び出し方」だけを通知する。
// 通知のみでブロックしないため、取りこぼしは警告なしに起き、誤検知は通知の信頼を
// 落とす。どちらも出力を見ただけでは分からないので、検出側（通知が出る）と非検出側
// （出ない）の両方を検体で固定する。
//
// 「該当なし」を根拠にする側は、同じ検体が形を 1 つ変えるだけで検出側へ移ることを
// 併せて示す（例: `--detach` の有無、`add` と `list` の違い）。これで、検出できることを確かめる。
// 検査対象は配布する原本だけである。.agents/ 配下のコピーは skill-reinstall ルールで同期される。
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const script = join(repoRoot, "skills/git-worktree/scripts/git-worktree-branch-guard.sh");

function runGuard(payload: unknown) {
  const result = spawnSync("bash", [script], {
    timeout: CHILD_TIMEOUT_MS,
    input: JSON.stringify(payload),
    encoding: "utf8",
  });
  return { status: result.status, stdout: (result.stdout ?? "").trim() };
}

function bash(command: string) {
  return { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command } };
}

function enterWorktree(toolInput: Record<string, unknown>) {
  return { hook_event_name: "PreToolUse", tool_name: "EnterWorktree", tool_input: toolInput };
}

// 通知が出なければならない検体（branch を作る呼び出し方）。
const NOTIFIED = [
  { name: "EnterWorktree の name 指定", payload: enterWorktree({ name: "feature/91-x" }) },
  { name: "EnterWorktree の引数なし（名前が自動生成される）", payload: enterWorktree({}) },
  { name: "git worktree add -b", payload: bash("git worktree add -b feature/x /tmp/wt") },
  { name: "git worktree add -B", payload: bash("git worktree add -B feature/x /tmp/wt") },
  { name: "-b と名前の連結形", payload: bash("git worktree add -bfeature/x /tmp/wt") },
  { name: "git worktree add --orphan", payload: bash("git worktree add --orphan /tmp/wt") },
  // commit-ish も --detach も無い形は git が path の basename から branch を作る（実測）。
  { name: "commit-ish 省略の DWIM", payload: bash("git worktree add /tmp/wt") },
  { name: "区切りの後ろの add", payload: bash("cd /tmp && git worktree add -b feature/x wt") },
  {
    name: "git のグローバルオプション越し",
    payload: bash("git -C /tmp/repo worktree add /tmp/wt"),
  },
  { name: "パス指定の git", payload: bash("/usr/bin/git worktree add -b feature/x /tmp/wt") },
  {
    name: "ラッパー越しの add（time）",
    payload: bash("time git worktree add -b feature/x /tmp/wt"),
  },
  {
    name: "ラッパーのオプション越しの add（time -p）",
    payload: bash("time -p git worktree add -b feature/x /tmp/wt"),
  },
  {
    name: "値を別トークンに取るラッパーオプション越しの add（nice -n 10）",
    payload: bash("nice -n 10 git worktree add -b feature/x /tmp/wt"),
  },
  // 1 コマンド行に add が複数あるとき、先頭が branch を作らない形でも打ち切らない。
  {
    name: "branch を作らない add の後ろに続く add",
    payload: bash("git worktree add /tmp/wt HEAD; git worktree add -b feature/x /tmp/wt2"),
  },
  // 短オプションの束ね。`-b` は値を取るため束ねの末尾に来る（実測: git は -fb <名前> を受ける）。
  {
    name: "短オプションの束ねに -b を含む",
    payload: bash("git worktree add -fb feature/x /tmp/wt"),
  },
  // --lock の --reason だけが値を別引数に取る。値を読み飛ばしても operand は path 1 個。
  {
    name: "--lock --reason 付きの DWIM",
    payload: bash('git worktree add --lock --reason "why" /tmp/wt'),
  },
];

// 通知を出してはならない検体（branch を作らない・そもそも対象外）。
const SILENT = [
  {
    name: "EnterWorktree の path 指定（既存 worktree に入るだけ）",
    payload: enterWorktree({ path: ".claude/worktrees/x" }),
  },
  // 次の 2 件は、commit-ish か --detach を外すと NOTIFIED の「commit-ish 省略の DWIM」と同じ入力になる。
  { name: "既存 branch を渡す add", payload: bash("git worktree add /tmp/wt feature/x") },
  { name: "--detach 付きの add", payload: bash("git worktree add --detach /tmp/wt") },
  { name: "worktree list", payload: bash("git worktree list --porcelain") },
  { name: "worktree remove", payload: bash("git worktree remove /tmp/wt") },
  { name: "文字列として現れるだけの add", payload: bash('echo "git worktree add -b x /tmp/wt"') },
  { name: "worktree と無関係な commit", payload: bash("git commit -m 'worktree の話'") },
  {
    name: "コミットメッセージ本文に文字列として現れる add（heredoc）",
    payload: bash(
      "cat > /tmp/msg.txt <<'EOF'\nfeat: hook を足す\n\n- worktree の作成手段（git worktree add -b）に branch を作らせない\nEOF",
    ),
  },
  {
    name: "コマンド位置にない git（説明文の途中）",
    payload: bash("printf %s まず git worktree add -b feature/x wt を避ける"),
  },
  {
    name: "markdown 箇条書きとして現れる add（ラッパー無し）",
    payload: bash("cat > /tmp/m.txt <<EOF\n- git worktree add -b feature/x wt は使わない\nEOF"),
  },
  // `-d` と `-f` の束ね。detach なので branch は作られない（実測）。
  { name: "短オプションの束ねの -d", payload: bash("git worktree add -df /tmp/wt") },
  // `--[no-]track` は真偽値で値を取らない。値を取ると誤読すると path を読み飛ばして
  // operand を数え違え、既存 branch を渡す add まで誤って検出側と判定される。
  {
    name: "--track 付きの既存 branch add",
    payload: bash("git worktree add --track /tmp/wt feature/x"),
  },
  {
    name: "先頭の add が commit-ish 付き",
    payload: bash("git worktree list; git worktree add /tmp/wt HEAD"),
  },
];

test.each(NOTIFIED)("通知する: $name", ({ payload }) => {
  const { status, stdout } = runGuard(payload);
  expect(status).toBe(0);
  const parsed = parseJsonAs<{
    hookSpecificOutput: { hookEventName: string; additionalContext: string };
  }>(stdout);
  expect(parsed.hookSpecificOutput.hookEventName).toBe("PreToolUse");
  expect(parsed.hookSpecificOutput.additionalContext).toContain("gh issue develop");
});

// Antigravity CLI などでは、エージェントは git worktree add を実行した後に通知を読む。
test("通知の文は、branch が作られた後に読んだときの回復の手順を案内する", () => {
  const { stdout } = runGuard(bash("git worktree add -b feature/1-x ../x"));
  const parsed = parseJsonAs<{ hookSpecificOutput: { additionalContext: string } }>(stdout);
  expect(parsed.hookSpecificOutput.additionalContext).toContain("作らせてしまった後の回復");
});

test.each(SILENT)("通知しない: $name", ({ payload }) => {
  const { status, stdout } = runGuard(payload);
  expect(status).toBe(0);
  expect(stdout).toBe("");
});

// 検出できることの確認: 「通知しない」側の検体は、branch を作る形へ 1 か所変えるだけで
// 検出側へ移る。移らなければ、その検体が通らないのは検出の処理が動いていないからだと分かる。
test("束ねから d を外すと同じ add が検出側へ移る", () => {
  expect(runGuard(bash("git worktree add -df /tmp/wt")).stdout).toBe("");
  expect(runGuard(bash("git worktree add -f /tmp/wt")).stdout).not.toBe("");
});

test("--track 付きでも commit-ish を外すと検出側へ移る", () => {
  expect(runGuard(bash("git worktree add --track /tmp/wt feature/x")).stdout).toBe("");
  expect(runGuard(bash("git worktree add --track /tmp/wt")).stdout).not.toBe("");
});

// 検出できることの確認: コマンド位置から外れているから通知しないのであって、検出の処理が
// 動いていないからではない。同じ語列を区切りの直後（＝コマンド位置）へ戻すと検出側へ移る。
test("コマンド位置へ戻すと同じ語列が検出側へ移る", () => {
  expect(runGuard(bash("printf %s まず git worktree add -b feature/x wt を避ける")).stdout).toBe(
    "",
  );
  expect(runGuard(bash("printf %s まず; git worktree add -b feature/x wt")).stdout).not.toBe("");
});

// 以下 2 本は**後退検知**であって Delta を測るものではない（PR #236 のレビュー指摘への対応）。
// どちらも修正前のバージョンでも同じ結果になることを実測した。引用が閉じないトークンは残り全部を
// 1 トークンとして飲むため、`unquote` の重複（`'abc` を `abcabc` と読む）が判定へ現れる
// 入力を作れなかった。判定に現れないだけで誤った読みではあるので修正は入れてある。
// この 2 本は、その読みが将来 verdict に反映されるようになったときに気付くための固定である。
test("閉じないシングルクォートを含んでも判定が入力と対応する", () => {
  // 引用が閉じていない `-b` 付きの add。branch を作る形として検出されること。
  expect(runGuard(bash("git worktree add -b 'feature/x /tmp/wt")).stdout).not.toBe("");
  // 引用が閉じていない既存 branch 指定。branch を作らない形のままであること。
  expect(runGuard(bash("git worktree add /tmp/wt 'feature/x")).stdout).toBe("");
});

// パス名展開が判定を書き換えないこと。glob メタ文字を含むパスでも cwd の中身に依存しない。
// （代入 RHS はパス名展開の対象外で、配列要素の非引用展開だけが対象になることを実測した）
test("glob メタ文字を含むパスでも判定が cwd に依存しない", () => {
  expect(runGuard(bash("git worktree add -b feature/x '/tmp/wt[1]'")).stdout).not.toBe("");
  expect(runGuard(bash("git worktree add '/tmp/wt*' feature/x")).stdout).toBe("");
});

// 検出できることの確認: ラッパーのオプションを外すと元から検出できていた形に戻る。つまり
// 検出できるようになったのはオプション読み飛ばしを足したからで、検出の処理全体が
// 緩くなったからではない。同時に、ラッパーの無い `- ` 始まりの行が
// 誤ってコマンド位置と判定されていないことも押さえる（PR #236 レビュー）。
test("ラッパーのオプションを読み飛ばしても箇条書きをコマンドとして扱わない", () => {
  expect(runGuard(bash("time -p git worktree add -b feature/x /tmp/wt")).stdout).not.toBe("");
  expect(runGuard(bash("time git worktree add -b feature/x /tmp/wt")).stdout).not.toBe("");
  expect(runGuard(bash("- git worktree add -b feature/x /tmp/wt")).stdout).toBe("");
});

// Copilot の preToolUse 出力は permission 決定専用で additionalContext を持たないため、
// 通知は permissionDecision: "ask" + reason で出す。
// <https://docs.github.com/en/copilot/reference/hooks-reference>
test("Copilot の camelCase payload には ask で通知する", () => {
  const { status, stdout } = runGuard({
    sessionId: "s1",
    cwd: "/repo",
    toolName: "bash",
    toolArgs: { command: "git worktree add -b feature/x /tmp/wt" },
  });
  expect(status).toBe(0);
  const parsed = parseJsonAs<{
    permissionDecision: string;
    permissionDecisionReason: string;
    hookSpecificOutput?: unknown;
  }>(stdout);
  expect(parsed.permissionDecision).toBe("ask");
  expect(parsed.permissionDecisionReason).toContain("gh issue develop");
  expect(parsed.hookSpecificOutput).toBeUndefined();
});

// Antigravity CLI（agy）は、同梱の変換の処理（agy-hook-adapter.sh）で包んで呼ぶ。
// agy の PreToolUse には止めずに文を渡す欄が無いので、変換の処理は additionalContext を会話ごとのファイルに残し、
// 次にモデルを呼ぶ前（PreInvocation）に injectSteps で渡す。
// 入力の形は agy 1.5.26 で記録したもの（toolCall.name が run_command、コマンドは toolCall.args.CommandLine）に合わせる。
describe("Antigravity CLI から変換の処理で包んで呼んだとき", () => {
  const adapter = join(repoRoot, "skills/git-worktree/scripts/agy-hook-adapter.sh");
  const common = {
    conversationId: "conv-1",
    rootConversationId: "conv-1",
    cwd: "/work/cwd",
    workspacePaths: ["/work/cwd"],
    transcriptPath:
      "/home/u/.gemini/antigravity-cli/brain/conv-1/.system_generated/logs/transcript_full.jsonl",
  };
  function runAdapter(args: string[], input: unknown, tmp: string) {
    const result = spawnSync("bash", [adapter, ...args], {
      timeout: CHILD_TIMEOUT_MS,
      input: JSON.stringify(input),
      encoding: "utf8",
      env: { ...process.env, TMPDIR: tmp },
    });
    return { status: result.status, stdout: (result.stdout ?? "").trim() };
  }
  // PreToolUse の後に PreInvocation を呼び、それぞれの出力を返す。
  function runWrapped(command: string) {
    const tmp = makeTempDir("wt-agy-");
    const pre = runAdapter(
      ["PreToolUse", "--", "bash", script],
      {
        ...common,
        hookEventName: "PreToolUse",
        toolCall: { id: "call-1", name: "run_command", args: { CommandLine: command } },
        stepIdx: 3,
      },
      tmp,
    );
    const next = runAdapter(["PreInvocation"], { ...common, hookEventName: "PreInvocation" }, tmp);
    return { pre, next };
  }

  test("branch を作る git worktree add は止めずに通し、次の PreInvocation で通知の文を渡す", () => {
    const { pre, next } = runWrapped("git worktree add -b feature/1-x ../x");
    expect(pre).toEqual({ status: 0, stdout: "" });
    const parsed = parseJsonAs<{ injectSteps?: { systemMessage?: { systemMessage?: string } }[] }>(
      next.stdout,
    );
    expect(parsed.injectSteps?.[0]?.systemMessage?.systemMessage).toContain("gh issue develop");
  });

  test("branch を作らない git worktree add には、PreToolUse でも PreInvocation でも何も返さない", () => {
    const { pre, next } = runWrapped("git worktree add ../x feature/1-x");
    expect(pre).toEqual({ status: 0, stdout: "" });
    expect(next).toEqual({ status: 0, stdout: "" });
  });
});

// Copilot CLI は `.claude/settings.json` の Hook も実行する（Issue #858）。`.claude/settings.json` の登録として呼ばれたら
// 何もせずに exit 0 で終え、Copilot の通知は `.github/hooks/` の登録に任せる。
// 入力の形は Copilot CLI 1.0.105 で記録したものに合わせる。PascalCase の登録だけが hook_event_name を持ち、timestamp は文字列になる。
describe("Copilot が .claude/settings.json の登録として呼んだとき", () => {
  const command = "git worktree add -b feature/x /tmp/wt";
  const pascal = {
    hook_event_name: "PreToolUse",
    session_id: "cp-1",
    timestamp: "2026-11-02T11:47:41.710Z",
    cwd: "/repo",
    tool_name: "Bash",
    tool_input: { command },
  };
  const camel = {
    sessionId: "cp-1",
    timestamp: 1793620061710,
    cwd: "/repo",
    toolName: "bash",
    toolArgs: { command },
  };
  // python3 だけを置いた PATH。jq が無い環境の分岐を作る。bash の組み込み以外に使うのは jq と python3 だけである。
  // PATH を差し替えると bash も解決できなくなるので、bash は絶対パスで起動する。
  const which = (name: string) =>
    spawnSync("bash", ["-c", `command -v ${name}`], {
      timeout: CHILD_TIMEOUT_MS,
      encoding: "utf8",
    }).stdout.trim();
  const bashPath = which("bash");
  const python3 = which("python3");
  const hasPython3 = python3 !== "";
  const pythonOnlyPath = makeSharedTempDir("worktree-guard-python-only-");
  if (hasPython3) symlinkSync(python3, join(pythonOnlyPath, "python3"));

  function runAs(payload: unknown, copilotCli: string, path?: string) {
    const result = spawnSync(bashPath, [script], {
      timeout: CHILD_TIMEOUT_MS,
      input: JSON.stringify(payload),
      encoding: "utf8",
      env: { ...process.env, COPILOT_CLI: copilotCli, ...(path ? { PATH: path } : {}) },
    });
    return { status: result.status, stdout: (result.stdout ?? "").trim() };
  }

  test("PascalCase の登録の入力で COPILOT_CLI が空でなければ、通知せずに exit 0", () => {
    expect(runAs(pascal, "1")).toEqual({ status: 0, stdout: "" });
  });

  test("COPILOT_CLI が空（Claude Code が呼んだ）なら、additionalContext で通知する", () => {
    const { status, stdout } = runAs(pascal, "");
    expect(status).toBe(0);
    expect(stdout).toContain("additionalContext");
  });

  test("timestamp が無い（Copilot のシェルから起動した Claude Code）なら、通知する", () => {
    const { timestamp: _omit, ...withoutTimestamp } = pascal;
    expect(runAs(withoutTimestamp, "1").stdout).toContain("additionalContext");
  });

  test(".github/hooks の登録（camelCase。hook_event_name が無い）なら、ask で通知する", () => {
    expect(runAs(camel, "1").stdout).toContain('"permissionDecision":"ask"');
  });

  test.skipIf(!hasPython3)("jq が無く python3 だけでも、PascalCase の登録なら通知しない", () => {
    expect(runAs(pascal, "1", pythonOnlyPath)).toEqual({ status: 0, stdout: "" });
  });

  test.skipIf(!hasPython3)("jq が無く python3 だけでも、camelCase の登録なら通知する", () => {
    expect(runAs(camel, "1", pythonOnlyPath).stdout).toContain('"permissionDecision":"ask"');
  });
});

// jq も python3 も無い環境では、branch を作るかを判定できない。警告なしに何もしない状態を作らないように、
// 判定できないことを stderr とエージェントへの文で知らせる。bash 以外のコマンドを置かない PATH で起動する。
describe("jq も python3 も無いとき", () => {
  const bashPath = spawnSync("bash", ["-c", "command -v bash"], {
    timeout: CHILD_TIMEOUT_MS,
    encoding: "utf8",
  }).stdout.trim();
  const emptyPath = makeSharedTempDir("worktree-guard-no-parser-");
  function runWithoutParser(payload: unknown, copilotCli = "") {
    const result = spawnSync(bashPath, [script], {
      timeout: CHILD_TIMEOUT_MS,
      input: JSON.stringify(payload),
      encoding: "utf8",
      env: { ...process.env, PATH: emptyPath, COPILOT_CLI: copilotCli },
    });
    return {
      status: result.status,
      stdout: (result.stdout ?? "").trim(),
      stderr: result.stderr ?? "",
    };
  }

  test("worktree を含む呼び出しには、判定できないことを stderr と additionalContext で知らせる", () => {
    const { status, stdout, stderr } = runWithoutParser(
      bash("git worktree add -b feature/1-x ../x"),
    );
    expect(status).toBe(0);
    expect(stderr).toContain("jq も python3 も無い");
    const parsed = parseJsonAs<{ hookSpecificOutput: { additionalContext: string } }>(stdout);
    expect(parsed.hookSpecificOutput.additionalContext).toContain("jq も python3 も無い");
  });

  // Copilot の登録の形を見分けられないので、.claude/settings.json と .github/hooks/ のどちらの登録でも知らせる。
  test.each([
    {
      name: "camelCase の登録",
      payload: { toolName: "bash", toolArgs: { command: "git worktree add -b feature/1-x ../x" } },
    },
    {
      name: "PascalCase の登録",
      payload: {
        timestamp: "2026-12-09T00:00:00Z",
        ...bash("git worktree add -b feature/1-x ../x"),
      },
    },
  ])("Copilot（COPILOT_CLI あり）の $name でも、stderr で知らせる", ({ payload }) => {
    const { status, stdout, stderr } = runWithoutParser(payload, "1");
    expect(status).toBe(0);
    expect(stderr).toContain("jq も python3 も無い");
    expect(stdout).toContain("jq も python3 も無い");
  });

  test("worktree を含まない呼び出しには、何も出さない", () => {
    const { status, stdout, stderr } = runWithoutParser(bash("ls"));
    expect({ status, stdout, stderr }).toEqual({ status: 0, stdout: "", stderr: "" });
  });
});

// 事前の絞り込みは、Hook の入力のうちツールの名前と入力（`tool_name`・`tool_input`・Copilot の `toolArgs`）だけを見る（Issue #678）。
// 入力の全体を見ると、`.claude/worktrees/<name>` の中のセッションでは、`cwd` の語ですべての呼び出しが jq / python3 まで進む。
// 出力はどちらも空なので、jq と python3 を、起動を記録してから実体を実行するスクリプトに差し替えて、起動したかで確かめる。
function runGuardWithTrace(input: string) {
  const dir = makeTempDir("worktree-guard-trace-");
  const trace = join(dir, "trace");
  for (const tool of ["jq", "python3"]) {
    const real = spawnSync("bash", ["-c", `command -v ${tool}`], {
      timeout: CHILD_TIMEOUT_MS,
      encoding: "utf8",
    }).stdout.trim();
    expect(real, `${tool} が PATH に無い`).not.toBe("");
    writeFileSync(join(dir, tool), `#!/bin/sh\necho "${tool}" >>"${trace}"\nexec "${real}" "$@"\n`);
    chmodSync(join(dir, tool), 0o755);
  }
  const result = spawnSync("bash", [script], {
    timeout: CHILD_TIMEOUT_MS,
    input,
    encoding: "utf8",
    env: { ...process.env, PATH: `${dir}:${process.env.PATH ?? ""}` },
  });
  const lines = existsSync(trace) ? readFileSync(trace, "utf8").trim().split("\n") : [];
  return { status: result.status, stdout: (result.stdout ?? "").trim(), lines };
}

const wordyCwd = JSON.stringify("/home/u/repo/.claude/worktrees/678-x");
const wordyTranscript = JSON.stringify("/home/u/.claude/projects/repo--claude-worktrees-x/s.jsonl");

// jq / python3 まで進まないもの。語は cwd か transcript_path の値にだけある。
test.each([
  {
    name: "cwd だけに語がある",
    input: `{"session_id":"s","cwd":${wordyCwd},"tool_name":"Bash","tool_input":{"command":"ls -la"}}`,
  },
  {
    name: "transcript_path だけに語がある",
    input: `{"session_id":"s","transcript_path":${wordyTranscript},"tool_name":"Bash","tool_input":{"command":"ls -la"}}`,
  },
  {
    name: "cwd と transcript_path の両方に語がある",
    input: `{"transcript_path":${wordyTranscript},"cwd":${wordyCwd},"tool_name":"Bash","tool_input":{"command":"git status","description":"worktree の状態を見る"}}`,
  },
  {
    name: "Copilot の toolArgs（JSON の文字列）",
    input: `{"cwd":${wordyCwd},"toolName":"bash","toolArgs":${JSON.stringify(JSON.stringify({ command: "ls -la" }))}}`,
  },
])("事前の絞り込みで終える: $name", ({ input }) => {
  const { status, stdout, lines } = runGuardWithTrace(input);
  expect(status).toBe(0);
  expect(stdout).toBe("");
  expect(lines).toEqual([]);
});

// 次のステップに進むもの（上と同じ cwd を持つ）。
test("コマンドに語があれば次のステップに進み、branch を作らない形なら通知しない", () => {
  const { stdout, lines } = runGuardWithTrace(
    `{"cwd":${wordyCwd},"tool_name":"Bash","tool_input":{"command":"git worktree list"}}`,
  );
  expect(stdout).toBe("");
  expect(lines).toContain("jq");
});

test("EnterWorktree はツールの名前で次のステップに進み、cwd に語があっても通知する", () => {
  const { stdout, lines } = runGuardWithTrace(
    `{"cwd":${wordyCwd},"tool_name":"EnterWorktree","tool_input":{"name":"feature/x"}}`,
  );
  expect(stdout).toContain("gh issue develop");
  expect(lines).toContain("jq");
});

// JSON はキーも `\u` で書ける。絞り込みはそのキーを見つけられないが、jq はコマンドとして読む。
test("\\u を含む入力は、入力の全体で判定する", () => {
  const { stdout } = runGuardWithTrace(
    `{"cwd":${wordyCwd},"tool_name":"Bash","tool_input":{"comm\\u0061nd":"git worktree add -b x /tmp/wt"}}`,
  );
  expect(stdout).toContain("gh issue develop");
});

test("対象のキーが無い入力は、入力の全体で判定する", () => {
  const { status, lines } = runGuardWithTrace(`{"cwd":${wordyCwd},"other":"x"}`);
  expect(status).toBe(0);
  expect(lines).toContain("jq");
});

// Copilot の preToolUse は、非 0 終了を拒否（deny）として扱う。通知目的のフックが
// tool 呼び出しを落とすことがあってはならないので、解析できない入力でも exit 0 で抜ける。
test.each([
  { name: "空入力", input: "" },
  { name: "JSON でない入力", input: "worktree add -b x" },
  { name: "オブジェクトでない JSON", input: '["worktree"]' },
  {
    name: "tool_input が文字列",
    input: '{"tool_name":"Bash","tool_input":"git worktree add -b x /tmp/wt"}',
  },
])("形式の不正な入力でもブロックしない: $name", ({ input }) => {
  const result = spawnSync("bash", [script], {
    timeout: CHILD_TIMEOUT_MS,
    input,
    encoding: "utf8",
  });
  expect(result.status).toBe(0);
});
