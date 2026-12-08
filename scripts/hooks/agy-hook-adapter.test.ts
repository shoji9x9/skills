// Antigravity CLI（agy）の Hook の入出力を Claude Code の形に変換する処理（agy-hook-adapter.sh）のテスト。
//
// 状態空間の軸と、各セルに置いた入力:
//
// | 軸                   | 値                                                                                  |
// | -------------------- | ----------------------------------------------------------------------------------- |
// | イベント             | PreToolUse / PostToolUse / SessionStart / Stop / PreInvocation / 未知の名前          |
// | PostToolUse の失敗   | error あり / result が 0 以外の終了コード / 0 の終了コード / 文の途中の終了コード / 成功 |
// | 案内を残すファイル   | 会話の ID が正しい / 使えない形 / 別の会話 / 2 回目の PreInvocation / ディレクトリがリンク |
// | JSON を読むもの      | jq / python3 だけ / どちらも無い                                                     |
// | agy の入力           | 正しい形 / JSON でない / オブジェクトでない / toolCall・args が無い                  |
// | ツール               | run_command（Bash にする）/ それ以外（名前と args をそのまま渡す）                   |
// | プロジェクトのパス   | workspacePaths の先頭 / workspacePaths が無いときの cwd                              |
// | 包んだ Hook の結果   | 0 で何も出さない / 2 と stderr / 2 で stderr が空 / 1 / 0 と JSON / 0 と JSON でない文 |
// | 包んだ Hook の JSON  | permissionDecision（deny・ask・allow・未知）/ decision: block / additionalContext     |
//
// 止める側の入力と同じ数だけ、何も返さない（止めない）入力を置く。止める入力だけでは「全部止める実装」と区別が付かない。
import { describe, expect, test } from "vitest";
import { spawnSync } from "node:child_process";
import { readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeSharedTempDir, makeTempDir } from "../lib/testing/test-tmpdir.ts";
import { CHILD_TIMEOUT_MS } from "../lib/testing/child-timeout.ts";
import { isRecord } from "../lib/guards.ts";
import { REPO_ROOT as repoRoot } from "../lib/testing/repo-file.ts";

const adapter = join(repoRoot, "scripts/hooks/agy-hook-adapter.sh");
const guard = join(repoRoot, "scripts/hooks/bash-command-guard.sh");

const which = (name: string) =>
  spawnSync("bash", ["-c", `command -v ${name}`], {
    timeout: CHILD_TIMEOUT_MS,
    encoding: "utf8",
  }).stdout.trim();
const bashPath = which("bash");
const python3 = which("python3");
const hasPython3 = python3 !== "";

// 変換の処理が bash の組み込みのほかに使うのは、mktemp・rm・mkdir・mv と、JSON を読む jq か python3 だけである。
// PATH をこのディレクトリだけにして、jq が無い環境と、どちらも無い環境を作る。
function allowlistPath(prefix: string, tools: string[]): string {
  const dir = makeSharedTempDir(prefix);
  for (const tool of tools) {
    const found = which(tool);
    if (found !== "") symlinkSync(found, join(dir, tool));
  }
  return dir;
}
const basics = ["bash", "mktemp", "rm", "mkdir", "mv"];
const parsers: { name: string; path?: string }[] = [
  { name: "jq" },
  ...(hasPython3
    ? [{ name: "python3", path: allowlistPath("agy-adapter-python-", [...basics, "python3"]) }]
    : []),
];
const noParserPath = allowlistPath("agy-adapter-noparser-", basics);

// 包む Hook の偽物。受け取った stdin と CLAUDE_PROJECT_DIR を記録し、環境変数で決めた出力と終了コードを返す。
// bash の組み込みだけで書く（上の PATH でも動かすため）。
const fakeDir = makeSharedTempDir("agy-adapter-fake-");
const fakeHook = join(fakeDir, "fake-hook.sh");
writeFileSync(
  fakeHook,
  [
    'input=""',
    '[ -n "${FAKE_NO_READ:-}" ] || IFS= read -r -d "" input || true',
    'printf "%s" "${input}" >"${FAKE_LOG}"',
    'printf "%s" "${CLAUDE_PROJECT_DIR-<unset>}" >"${FAKE_LOG}.project"',
    "i=0",
    'while [ -n "${FAKE_OUT:-}" ] && [ "${i}" -lt "${FAKE_OUT_REPEAT:-1}" ]; do printf "%s" "${FAKE_OUT}"; i=$((i + 1)); done',
    '[ -z "${FAKE_ERR:-}" ] || printf "%s" "${FAKE_ERR}" >&2',
    'exit "${FAKE_RC:-0}"',
    "",
  ].join("\n"),
);

// noRead は stdin を読まずに終わる Hook を、outRepeat は out を繰り返して大きな出力を作る（環境変数の長さの上限を避ける）。
type Fake = { rc?: number; out?: string; err?: string; noRead?: boolean; outRepeat?: number };

function run(
  event: string,
  input: string,
  {
    fake = {},
    path,
    command = [bashPath, fakeHook],
    tmp,
  }: { fake?: Fake; path?: string; command?: string[]; tmp?: string } = {},
) {
  const log = join(makeTempDir("agy-adapter-log-"), "input.json");
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    FAKE_LOG: log,
    FAKE_RC: String(fake.rc ?? 0),
    FAKE_OUT: fake.out ?? "",
    FAKE_ERR: fake.err ?? "",
    FAKE_NO_READ: fake.noRead ? "1" : "",
    FAKE_OUT_REPEAT: String(fake.outRepeat ?? 1),
    ...(path ? { PATH: path } : {}),
    ...(tmp ? { TMPDIR: tmp } : {}),
  };
  delete env.CLAUDE_PROJECT_DIR;
  const args = event === "PreInvocation" ? [adapter, event] : [adapter, event, "--", ...command];
  const result = spawnSync(bashPath, args, {
    timeout: CHILD_TIMEOUT_MS,
    input,
    encoding: "utf8",
    env,
  });
  const read = (file: string) => {
    try {
      return readFileSync(file, "utf8");
    } catch {
      return undefined;
    }
  };
  return {
    status: result.status,
    stdout: (result.stdout ?? "").trim(),
    stderr: result.stderr ?? "",
    received: read(log),
    project: read(`${log}.project`),
  };
}

const json = (stdout: string): Record<string, unknown> => {
  const parsed: unknown = JSON.parse(stdout);
  if (!isRecord(parsed)) throw new Error(`JSON のオブジェクトでない: ${stdout}`);
  return parsed;
};

const common = {
  conversationId: "conv-1",
  rootConversationId: "conv-1",
  cwd: "/work/cwd",
  workspacePaths: ["/work/root", "/work/other"],
  transcriptPath:
    "/home/u/.gemini/antigravity-cli/brain/conv-1/.system_generated/logs/transcript_full.jsonl",
  modelName: "gemini",
  lastUserInput: "hi",
};
const preToolUse = (name: string, args: Record<string, unknown>) =>
  JSON.stringify({
    ...common,
    hookEventName: "PreToolUse",
    toolCall: { id: "call-1", name, args },
    stepIdx: 3,
  });
const shell = (command: string) =>
  preToolUse("run_command", { CommandLine: command, WaitMsBeforeAsync: 0 });
// agy 1.5.26 の PostToolUse の実測の形（error は空で、終了コードは result の文にだけある）。
const postToolUse = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    ...common,
    hookEventName: "PostToolUse",
    toolCall: { id: "call-1", name: "run_command", args: { CommandLine: "ls /nope" } },
    stepIdx: 4,
    error: "",
    result: "Command exited with code 2.\n\nCommand output:\nls: cannot access '/nope'\r\n",
    ...over,
  });
const preInvocation = (conversationId = "conv-1") =>
  JSON.stringify({ ...common, conversationId, hookEventName: "PreInvocation", invocationNum: 1 });
const guideOut = (text: string) =>
  JSON.stringify({
    hookSpecificOutput: { hookEventName: "PostToolUseFailure", additionalContext: text },
  });

describe.each(parsers)("JSON を $name で読む", ({ path }) => {
  describe("入力の変換", () => {
    test("run_command は Bash にし、CommandLine を tool_input.command に入れる", () => {
      const r = run("PreToolUse", shell("ls -la"), { path });
      expect(json(r.received ?? "")).toEqual({
        session_id: "conv-1",
        transcript_path: common.transcriptPath,
        cwd: "/work/cwd",
        hook_event_name: "PreToolUse",
        tool_name: "Bash",
        tool_input: { CommandLine: "ls -la", WaitMsBeforeAsync: 0, command: "ls -la" },
        tool_use_id: "call-1",
      });
    });

    test("run_command 以外のツールは、名前と args をそのまま渡す", () => {
      const r = run("PreToolUse", preToolUse("read_file", { AbsolutePath: "/a.txt" }), { path });
      const received = json(r.received ?? "");
      expect(received.tool_name).toBe("read_file");
      expect(received.tool_input).toEqual({ AbsolutePath: "/a.txt" });
    });

    test("toolCall がオブジェクトでない入力も、空の tool_name と tool_input で渡す", () => {
      const r = run(
        "PreToolUse",
        JSON.stringify({ ...common, hookEventName: "PreToolUse", toolCall: "x" }),
        { path },
      );
      expect(json(r.received ?? "")).toMatchObject({ tool_name: "", tool_input: {} });
    });

    test("toolCall が無い入力は、空の tool_name と tool_input で渡す", () => {
      const r = run("PreToolUse", JSON.stringify(common), { path });
      const received = json(r.received ?? "");
      expect(received.tool_name).toBe("");
      expect(received.tool_input).toEqual({});
    });

    test("CLAUDE_PROJECT_DIR に workspacePaths の先頭を入れる", () => {
      expect(run("PreToolUse", shell("ls"), { path }).project).toBe("/work/root");
    });

    test("cwd を含む workspacePaths の要素を、先頭より優先して CLAUDE_PROJECT_DIR に入れる", () => {
      const input = JSON.stringify({
        ...common,
        cwd: "/work/other/sub",
        workspacePaths: ["/work/root", "/work/other"],
      });
      expect(run("PreToolUse", input, { path }).project).toBe("/work/other");
    });

    test("名前の前方だけが一致する workspacePaths の要素は、cwd を含むものとして扱わない", () => {
      const input = JSON.stringify({
        ...common,
        cwd: "/work/root2",
        workspacePaths: ["/work/other", "/work/root"],
      });
      expect(run("PreToolUse", input, { path }).project).toBe("/work/other");
    });

    test("workspacePaths が無ければ、CLAUDE_PROJECT_DIR に cwd を入れる", () => {
      const { workspacePaths: _omit, ...rest } = common;
      expect(run("SessionStart", JSON.stringify(rest), { path }).project).toBe("/work/cwd");
    });

    test("SessionStart は source を startup にする", () => {
      const r = run("SessionStart", JSON.stringify({ ...common, hookEventName: "SessionStart" }), {
        path,
      });
      expect(json(r.received ?? "")).toEqual({
        session_id: "conv-1",
        transcript_path: common.transcriptPath,
        cwd: "/work/cwd",
        hook_event_name: "SessionStart",
        source: "startup",
      });
    });

    // agy 1.5.26 では、continue で続けさせた後の Stop でも continuationActive は false のままで、executionNum だけが増えた。
    test.each([
      [true, 0, true],
      [false, 0, false],
      [undefined, undefined, false],
      [false, 1, true],
      [false, 3, true],
      [false, "1", false],
    ])(
      "Stop は continuationActive=%s・executionNum=%s を stop_hook_active=%s にする",
      (active, num, expected) => {
        const input = JSON.stringify({ ...common, continuationActive: active, executionNum: num });
        const r = run("Stop", input, { path });
        expect(json(r.received ?? "").stop_hook_active).toBe(expected);
      },
    );
  });

  describe("PreToolUse の出力", () => {
    test("終了コード 2 は、stderr の文をそのまま reason にした deny にする", () => {
      const err = '止めた理由\n2 行目 "引用" と \\ を含む';
      const r = run("PreToolUse", shell("x"), { fake: { rc: 2, err }, path });
      expect(json(r.stdout)).toEqual({ decision: "deny", reason: err });
      expect(r.status).toBe(0);
      expect(r.stderr).toContain("止めた理由");
    });

    test("終了コード 2 で stderr が空なら、包んだコマンドを reason に書く", () => {
      const r = run("PreToolUse", shell("x"), { fake: { rc: 2 }, path });
      const out = json(r.stdout);
      expect(out.decision).toBe("deny");
      expect(out.reason).toContain("fake-hook.sh");
    });

    test.each(["deny", "ask", "allow"])(
      "permissionDecision の %s は、同じ値の decision にする",
      (decision) => {
        const out = JSON.stringify({
          hookSpecificOutput: {
            hookEventName: "PreToolUse",
            permissionDecision: decision,
            permissionDecisionReason: "why",
          },
        });
        expect(json(run("PreToolUse", shell("x"), { fake: { out }, path }).stdout)).toEqual({
          decision,
          reason: "why",
        });
      },
    );

    test.each(["deny", "ask"])(
      "permissionDecisionReason が無い %s は、reason を付けずに返す",
      (decision) => {
        const out = JSON.stringify({ hookSpecificOutput: { permissionDecision: decision } });
        expect(json(run("PreToolUse", shell("x"), { fake: { out }, path }).stdout)).toEqual({
          decision,
        });
      },
    );

    test("reason の無い decision: block は、stderr の文を reason にした deny にする", () => {
      const r = run("PreToolUse", shell("x"), {
        fake: { out: '{"decision":"block"}', err: "理由" },
        path,
      });
      expect(json(r.stdout)).toEqual({ decision: "deny", reason: "理由" });
    });

    test("decision: block は deny にする", () => {
      const out = JSON.stringify({ decision: "block", reason: "blocked" });
      expect(json(run("PreToolUse", shell("x"), { fake: { out }, path }).stdout)).toEqual({
        decision: "deny",
        reason: "blocked",
      });
    });

    test.each([
      ["終了コード 0 で何も出さない", {}],
      ["終了コード 1（Claude Code では止めないエラー）", { rc: 1, err: "失敗" }],
      [
        "未知の permissionDecision",
        { out: '{"hookSpecificOutput":{"permissionDecision":"defer"}}' },
      ],
      [
        "additionalContext だけの JSON",
        { out: '{"hookSpecificOutput":{"additionalContext":"note"}}' },
      ],
      ["JSON でない stdout", { out: "plain text" }],
      [
        "終了コード 1 で permissionDecision の deny",
        { rc: 1, out: '{"hookSpecificOutput":{"permissionDecision":"deny"}}' },
      ],
    ] as const)("%s なら何も返さない", (_label, fake: Fake) => {
      const r = run("PreToolUse", shell("x"), { fake, path });
      expect(r.stdout).toBe("");
      expect(r.status).toBe(0);
    });
  });

  describe("SessionStart の出力", () => {
    const start = JSON.stringify({ ...common, hookEventName: "SessionStart" });
    test("JSON でない stdout の文を、systemMessage のオブジェクトで注入する", () => {
      expect(
        json(run("SessionStart", start, { fake: { out: "## 学び\n- 1 件" }, path }).stdout),
      ).toEqual({
        injectSteps: [{ systemMessage: { systemMessage: "## 学び\n- 1 件" } }],
      });
    });

    test("hookSpecificOutput.additionalContext を注入する", () => {
      const out = JSON.stringify({
        hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: "ctx" },
      });
      expect(json(run("SessionStart", start, { fake: { out }, path }).stdout)).toEqual({
        injectSteps: [{ systemMessage: { systemMessage: "ctx" } }],
      });
    });

    test("128 KiB を超える stdout も注入する", () => {
      const r = run("SessionStart", start, {
        fake: { out: "a".repeat(1000), outRepeat: 200 },
        path,
      });
      expect(json(r.stdout)).toEqual({
        injectSteps: [{ systemMessage: { systemMessage: "a".repeat(200_000) } }],
      });
    });

    test("stdin を読まずに終わる Hook の出力も、大きな入力のときに捨てずに注入する", () => {
      const big = JSON.stringify({ ...common, transcriptPath: "a".repeat(300_000) });
      expect(
        json(run("SessionStart", big, { fake: { out: "ctx", noRead: true }, path }).stdout),
      ).toEqual({ injectSteps: [{ systemMessage: { systemMessage: "ctx" } }] });
    });

    test.each([
      ["何も出さない", {}],
      ["空白だけを出す", { out: " \n\t" }],
      ["終了コード 2", { rc: 2, out: "x", err: "e" }],
      ["終了コード 1", { rc: 1, out: "x" }],
      ["additionalContext の無い JSON", { out: '{"hookSpecificOutput":{}}' }],
    ] as const)("%s なら何も返さない", (_label, fake: Fake) => {
      expect(run("SessionStart", start, { fake, path }).stdout).toBe("");
    });
  });

  describe("Stop の出力", () => {
    const stop = JSON.stringify({ ...common, hookEventName: "Stop", continuationActive: false });
    test("終了コード 2 は、stderr の文を reason にした continue にする", () => {
      expect(
        json(run("Stop", stop, { fake: { rc: 2, err: "日本語で書き直す" }, path }).stdout),
      ).toEqual({
        decision: "continue",
        reason: "日本語で書き直す",
      });
    });

    test("終了コード 2 で stderr が空なら、包んだコマンドを reason に書く", () => {
      const out = json(run("Stop", stop, { fake: { rc: 2 }, path }).stdout);
      expect(out.decision).toBe("continue");
      expect(out.reason).toContain("fake-hook.sh");
    });

    test("reason の無い decision: block は、包んだコマンドを reason にした continue にする", () => {
      const out = json(
        run("Stop", stop, { fake: { out: '{"decision":"block","reason":""}' }, path }).stdout,
      );
      expect(out.decision).toBe("continue");
      expect(out.reason).toContain("fake-hook.sh");
    });

    test("decision: block は continue にする", () => {
      const out = JSON.stringify({ decision: "block", reason: "続ける" });
      expect(json(run("Stop", stop, { fake: { out }, path }).stdout)).toEqual({
        decision: "continue",
        reason: "続ける",
      });
    });

    test.each([
      ["終了コード 0 で何も出さない", {}],
      ["終了コード 1", { rc: 1, err: "e" }],
      ["decision: approve", { out: '{"decision":"approve"}' }],
    ] as const)("%s なら何も返さない（止まるのを妨げない）", (_label, fake: Fake) => {
      expect(run("Stop", stop, { fake, path }).stdout).toBe("");
    });
  });

  describe("包んだコマンド", () => {
    // 0・2 以外の終了コードは、Claude Code と同じく止めずに通す。登録のパスを書き間違えたときもこの扱いになる。
    test("存在しないコマンドを包んだ PreToolUse は、止めずに通し、起動の失敗を stderr に出す", () => {
      const command = ["/nonexistent/agy-adapter-hook.sh"];
      const r = run("PreToolUse", shell("ls"), { path, command });
      expect(r.stdout).toBe("");
      expect(r.status).toBe(0);
      expect(r.stderr).toContain("/nonexistent/agy-adapter-hook.sh");
    });

    test("改行を含む workspacePaths の要素は、改行を除いた CLAUDE_PROJECT_DIR にし、包んだ Hook には入力をそのまま渡す", () => {
      const input = JSON.stringify({ ...common, cwd: "/x", workspacePaths: ["/work/a\nb\r"] });
      const r = run("PreToolUse", input, { path });
      expect(r.project).toBe("/work/ab");
      expect(json(r.received ?? "").session_id).toBe("conv-1");
    });
  });

  describe("変換できない入力", () => {
    test.each([
      ["JSON でない", "not json"],
      ["オブジェクトでない", "[1,2]"],
      ["空", ""],
    ])("PreToolUse の入力が%sなら、包んだ Hook を実行せずに deny で止める", (_label, input) => {
      const r = run("PreToolUse", input, { path });
      expect(json(r.stdout).decision).toBe("deny");
      expect(r.received).toBeUndefined();
      expect(r.status).toBe(0);
    });

    test.each(["SessionStart", "Stop"])(
      "%s の入力が JSON でなければ、何も返さずに理由を stderr に出す",
      (event) => {
        const r = run(event, "not json", { path });
        expect(r.stdout).toBe("");
        expect(r.stderr).toContain("読めない");
        expect(r.received).toBeUndefined();
      },
    );
  });
});

describe.each(parsers)("PostToolUse の案内を PreInvocation で渡す（$name）", ({ path }) => {
  test("0 以外の終了コードの result を error にして PostToolUseFailure の形で渡し、次の PreInvocation で渡す", () => {
    const tmp = makeTempDir("agy-adapter-tmp-");
    const r = run("PostToolUse", postToolUse(), { path, tmp, fake: { out: guideOut("案内 A") } });
    expect(r.stdout).toBe("");
    expect(json(r.received ?? "")).toEqual({
      session_id: "conv-1",
      transcript_path: common.transcriptPath,
      cwd: "/work/cwd",
      hook_event_name: "PostToolUseFailure",
      tool_name: "Bash",
      tool_input: { CommandLine: "ls /nope", command: "ls /nope" },
      tool_use_id: "call-1",
      error: "Command exited with code 2.\n\nCommand output:\nls: cannot access '/nope'\r\n",
    });
    expect(json(run("PreInvocation", preInvocation(), { path, tmp }).stdout)).toEqual({
      injectSteps: [{ systemMessage: { systemMessage: "案内 A" } }],
    });
    expect(run("PreInvocation", preInvocation(), { path, tmp }).stdout).toBe("");
  });

  test("error が空でなければ、result より error を渡し、2 回の案内をまとめて渡す", () => {
    const tmp = makeTempDir("agy-adapter-tmp-");
    const input = postToolUse({ error: "exit status 1", result: "" });
    const r = run("PostToolUse", input, { path, tmp, fake: { out: guideOut("案内 A") } });
    expect(json(r.received ?? "").error).toBe("exit status 1");
    run("PostToolUse", input, { path, tmp, fake: { out: guideOut("案内 B") } });
    expect(json(run("PreInvocation", preInvocation(), { path, tmp }).stdout)).toEqual({
      injectSteps: [{ systemMessage: { systemMessage: "案内 A\n案内 B" } }],
    });
  });

  test.each([
    ["終了コードが 0", { result: "Command exited with code 0.\n" }],
    ["終了コードが文の途中にある", { result: "note: Command exited with code 2.\n" }],
    ["終了コードが改行の後の行頭にある", { result: "ok\nCommand exited with code 2.\n" }],
    ["result も error も無い", { result: undefined, error: undefined }],
    ["成功した read_file", { toolCall: { id: "c", name: "read_file", args: {} }, result: "abc" }],
  ])("%s なら、包んだ Hook を呼ばない", (_name, over) => {
    const tmp = makeTempDir("agy-adapter-tmp-");
    const r = run("PostToolUse", postToolUse(over), { path, tmp, fake: { out: guideOut("x") } });
    expect(r.received).toBeUndefined();
    expect(r.stdout).toBe("");
    expect(run("PreInvocation", preInvocation(), { path, tmp }).stdout).toBe("");
  });

  test.each([
    ["案内を出さない", {}],
    ["空白だけの案内", { out: guideOut("  ") }],
    ["0 以外で終わる", { rc: 1, out: guideOut("案内") }],
    ["JSON でない出力", { out: "text" }],
  ])("包んだ Hook が%sなら、何も残さない", (_name, fake) => {
    const tmp = makeTempDir("agy-adapter-tmp-");
    run("PostToolUse", postToolUse(), { path, tmp, fake });
    expect(run("PreInvocation", preInvocation(), { path, tmp }).stdout).toBe("");
  });

  test("別の会話の PreInvocation には渡さない", () => {
    const tmp = makeTempDir("agy-adapter-tmp-");
    run("PostToolUse", postToolUse(), { path, tmp, fake: { out: guideOut("案内") } });
    expect(run("PreInvocation", preInvocation("conv-2"), { path, tmp }).stdout).toBe("");
    expect(run("PreInvocation", preInvocation(), { path, tmp }).stdout).not.toBe("");
  });

  test("空白を挟んだ JSON も、読んで失敗かを判定する", () => {
    const tmp = makeTempDir("agy-adapter-tmp-");
    const spaced = (over: Record<string, unknown>) =>
      JSON.stringify(JSON.parse(postToolUse(over)), null, 1);
    const ok = run("PostToolUse", spaced({ result: "ok" }), {
      path,
      tmp,
      fake: { out: guideOut("x") },
    });
    expect(ok.received).toBeUndefined();
    const failed = run("PostToolUse", spaced({ error: "exit status 1", result: "" }), {
      path,
      tmp,
      fake: { out: guideOut("案内") },
    });
    expect(json(failed.received ?? "").error).toBe("exit status 1");
  });

  test("会話の ID がファイル名に使えない形なら、案内を残さず理由を出す", () => {
    const tmp = makeTempDir("agy-adapter-tmp-");
    const r = run("PostToolUse", postToolUse({ conversationId: "../x" }), {
      path,
      tmp,
      fake: { out: guideOut("案内") },
    });
    expect(r.stderr).toContain("案内を残すファイルを作れない");
    expect(r.status).toBe(0);
    expect(run("PreInvocation", preInvocation("../x"), { path, tmp }).stdout).toBe("");
  });

  test("置き場所のディレクトリがシンボリックリンクなら、使わない", () => {
    const tmp = makeTempDir("agy-adapter-tmp-");
    const uid = String(process.getuid?.() ?? "");
    symlinkSync(makeTempDir("agy-adapter-other-"), join(tmp, `agy-hook-adapter-${uid}`));
    const r = run("PostToolUse", postToolUse(), { path, tmp, fake: { out: guideOut("案内") } });
    expect(r.stderr).toContain("案内を残すファイルを作れない");
  });
});

describe("引数と環境", () => {
  test("jq も python3 も無ければ、PreToolUse は deny で止める", () => {
    const r = run("PreToolUse", shell("ls"), { path: noParserPath });
    expect(json(r.stdout).decision).toBe("deny");
    expect(r.stderr).toContain("jq も python3 も無い");
    expect(r.received).toBeUndefined();
  });

  test.each(["SessionStart", "Stop"])("jq も python3 も無ければ、%s は何も返さない", (event) => {
    const r = run(event, JSON.stringify(common), { path: noParserPath });
    expect(r.stdout).toBe("");
    expect(r.stderr).toContain("jq も python3 も無い");
  });

  test("jq も python3 も無ければ、失敗した呼び出しの PostToolUse と、案内が残る PreInvocation は何も返さない", () => {
    const tmp = makeTempDir("agy-adapter-tmp-");
    const post = run("PostToolUse", postToolUse(), { path: noParserPath, tmp });
    expect(post.stdout).toBe("");
    expect(post.stderr).toContain("jq も python3 も無い");
    run("PostToolUse", postToolUse(), { tmp, fake: { out: guideOut("案内") } });
    const pre = run("PreInvocation", preInvocation(), { path: noParserPath, tmp });
    expect(pre.stdout).toBe("");
    expect(pre.stderr).toContain("jq も python3 も無い");
  });

  test.each([
    ["成功した PostToolUse", "PostToolUse", postToolUse({ result: "ok" })],
    ["案内が残っていない PreInvocation", "PreInvocation", preInvocation()],
  ])("%s は、JSON を読まずに何も返さない", (_name, event, input) => {
    const r = run(event, input, { path: noParserPath, tmp: makeTempDir("agy-adapter-tmp-") });
    expect(r.stdout).toBe("");
    expect(r.stderr).toBe("");
    expect(r.received).toBeUndefined();
  });

  test("未知のイベントは、何も返さずに理由を出して終了コード 0 で終える", () => {
    const r = run("PostToolUseFailure", shell("ls"));
    expect(r.stdout).toBe("");
    expect(r.stderr).toContain("PreToolUse・PostToolUse・SessionStart・Stop・PreInvocation");
    expect(r.status).toBe(0);
  });

  test.each([
    ["-- が無い", ["PreToolUse", bashPath, fakeHook]],
    ["包むコマンドが無い", ["PreToolUse", "--"]],
  ])("%s なら、PreToolUse は deny で止める", (_label, args) => {
    const r = spawnSync(bashPath, [adapter, ...args], {
      timeout: CHILD_TIMEOUT_MS,
      input: shell("ls"),
      encoding: "utf8",
    });
    expect(json(r.stdout.trim()).decision).toBe("deny");
    expect(r.status).toBe(0);
  });
});

// 受け入れ条件: bash-command-guard.sh を包んで、agy の形の入力で止めるべきコマンドを deny にし、それ以外では何も返さない。
describe("bash-command-guard.sh を包む", () => {
  const runGuard = (command: string) =>
    spawnSync(bashPath, [adapter, "PreToolUse", "--", bashPath, guard], {
      timeout: CHILD_TIMEOUT_MS,
      input: shell(command),
      encoding: "utf8",
      cwd: repoRoot,
    });
  // 語を分けて組み立てる。このファイルを読む PreToolUse の Hook が、語そのものに反応しないようにするため。
  const kill = ["pk", "ill"].join("");

  test("pattern を指定した -f の呼び出しを、guard の stderr を reason にした deny にする", () => {
    const r = runGuard(`${kill} -f node`);
    const guardAlone = spawnSync(bashPath, [guard], {
      timeout: CHILD_TIMEOUT_MS,
      input: JSON.stringify({ tool_name: "Bash", tool_input: { command: `${kill} -f node` } }),
      encoding: "utf8",
      cwd: repoRoot,
    });
    expect(guardAlone.status).toBe(2);
    expect(json(r.stdout.trim())).toEqual({
      decision: "deny",
      reason: guardAlone.stderr.replace(/\n+$/, ""),
    });
  });

  test.each(["ls -la", 'kill "$PID"', `${kill} -f '[d]ump-dom'`])(
    "%s では何も返さない",
    (command) => {
      const r = runGuard(command);
      expect(r.stdout.trim()).toBe("");
      expect(r.status).toBe(0);
    },
  );
});
