import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { assert, describe, expect, test } from "vitest";

import { makeTempDir } from "../../lib/testing/test-tmpdir.ts";

import {
  buildSkillContentIndex,
  buildSkillUsage,
  codexContaminationSurface,
  loadSkillContentIndex,
  metadataSplitOf,
  normalizeTrace,
  parseAgyTrace,
  parseClaudeTrace,
  parseCodexTrace,
  type SkillContentIndex,
} from "./normalize-skill-eval-result.ts";

function claudeStream(events: unknown[]): string {
  return `${events
    .flat()
    .map((event) => JSON.stringify(event))
    .join("\n")}\n`;
}

const RESULT_EVENT = {
  type: "result",
  subtype: "success",
  result: "claude response",
  is_error: false,
  num_turns: 2,
  usage: { input_tokens: 1, output_tokens: 1 },
};

let toolUseSeq = 0;

// A call plus the result that came back for it. Evidence only counts once the result
// arrives without an error, so the default pair is a successful call; `outcome` covers
// the failing and never-completed cases.
type Outcome = "ok" | "error" | "no-result" | { content: unknown };

type ToolUseEvent = {
  type: string;
  message: {
    content: { type: string; id: string; name: string; input: Record<string, unknown> }[];
  };
};

function assistantToolUse(
  name: string,
  input: Record<string, unknown>,
  outcome: Outcome = "ok",
): [ToolUseEvent, ...object[]] {
  toolUseSeq += 1;
  const id = `toolu_${toolUseSeq}`;
  const call: ToolUseEvent = {
    type: "assistant",
    message: { content: [{ type: "tool_use", id, name, input }] },
  };
  if (outcome === "no-result") {
    return [call];
  }
  return [call, toolResult(id, outcome)];
}

// `outcome` is "ok", "error", or `{ content }` for a successful call whose output
// matters (the Bash tool reports a cwd reset there).
function toolResult(id: string, outcome: Exclude<Outcome, "no-result"> = "ok") {
  let content: unknown = outcome === "error" ? "command failed" : "ok";
  if (typeof outcome === "object") {
    content = outcome.content;
  }
  return {
    type: "user",
    message: {
      content: [
        {
          type: "tool_result",
          tool_use_id: id,
          ...(outcome === "error" ? { is_error: true } : {}),
          content,
        },
      ],
    },
  };
}

describe("skill eval result normalization", () => {
  test("normalizes Claude Code final JSON and cache token fields", () => {
    const parsed = parseClaudeTrace(
      JSON.stringify({
        result: "claude response",
        is_error: false,
        num_turns: 2,
        usage: {
          input_tokens: 100,
          cache_creation_input_tokens: 20,
          cache_read_input_tokens: 30,
          output_tokens: 40,
        },
      }),
    );

    expect(parsed.finalResponse).toBe("claude response");
    expect(parsed.usage).toEqual({
      input_tokens: 100,
      cached_input_tokens: 30,
      cache_write_input_tokens: 20,
      output_tokens: 40,
      reasoning_output_tokens: 0,
      total_tokens: 190,
    });
    expect(parsed.totalSteps).toBe(2);
    expect(parsed.toolCalls).toBeNull();
    expect(parsed.totalToolCalls).toBeNull();
  });

  describe("claude-code のツールの失敗の数え方", () => {
    const normalizeClaude = (events: unknown[]) =>
      normalizeTrace({
        executor: "claude-code",
        rawText: claudeStream(events),
        exitCode: 0,
        durationMs: 100,
      });
    const failedBash = () => assistantToolUse("Bash", { command: "ls missing" }, "error");
    // 読んだ証拠を待たない種類のツール。Bash や Read と別の分岐を通る。
    const failedEdit = () => assistantToolUse("Edit", { file_path: "/tmp/a.md" }, "error");

    test("途中のツールの失敗を errors_encountered に数え、run は成功のままにする", () => {
      const normalized = normalizeClaude([
        failedBash(),
        failedEdit(),
        assistantToolUse("Bash", { command: "ls" }),
        RESULT_EVENT,
      ]);

      expect(normalized.metrics.errors_encountered).toBe(2);
      expect(normalized.metrics.total_tool_calls).toBe(3);
      expect(normalized.result.status).toBe("succeeded");
      expect(normalized.normalizationError).toBeNull();
    });

    test("ツールの失敗が無い run では errors_encountered を 0 にする", () => {
      const normalized = normalizeClaude([
        assistantToolUse("Bash", { command: "ls" }),
        RESULT_EVENT,
      ]);

      expect(normalized.metrics.errors_encountered).toBe(0);
      expect(normalized.result.status).toBe("succeeded");
    });

    test("最後の result が失敗なら、途中の失敗に 1 を足し、run を失敗として扱う", () => {
      const normalized = normalizeClaude([failedBash(), { ...RESULT_EVENT, is_error: true }]);

      expect(normalized.metrics.errors_encountered).toBe(2);
      expect(normalized.result.status).toBe("failed");
      expect(normalized.normalizationError).toBe("executor trace reported 1 fatal error item(s)");
    });
  });

  test("normalizes Codex JSONL, retaining the last agent message and usage", () => {
    const parsed = parseCodexTrace(
      [
        { type: "thread.started", thread_id: "thread-1" },
        { type: "item.completed", item: { type: "agent_message", text: "progress" } },
        {
          type: "item.completed",
          item: { type: "command_execution", command: "true", exit_code: 0 },
        },
        { type: "item.completed", item: { type: "agent_message", text: "codex response" } },
        {
          type: "turn.completed",
          usage: {
            input_tokens: 100,
            cached_input_tokens: 60,
            cache_write_input_tokens: 5,
            output_tokens: 40,
            reasoning_output_tokens: 10,
          },
        },
      ]
        .map((event) => JSON.stringify(event))
        .join("\n"),
    );

    expect(parsed.finalResponse).toBe("codex response");
    expect(parsed.usage.total_tokens).toBe(215);
    expect(parsed.usage.cached_input_tokens).toBe(60);
    expect(parsed.toolCalls).toEqual({ command_execution: 1 });
    expect(parsed.totalToolCalls).toBe(1);
  });

  test("reads the same final fields from a stream-json trace as from the legacy object", () => {
    const parsed = parseClaudeTrace(
      claudeStream([
        { type: "system", subtype: "init", skills: ["box"] },
        assistantToolUse("Read", { file_path: "/tmp/p/.claude/skills/box/references/api.md" }),
        RESULT_EVENT,
      ]),
    );

    expect(parsed.finalResponse).toBe("claude response");
    expect(parsed.totalSteps).toBe(2);
    expect(parsed.totalToolCalls).toBe(1);
    expect(parsed.toolCalls).toEqual({ Read: 1 });
    expect(parsed.skillEvidence.visibleSkills).toEqual(["box"]);
  });

  test("rejects a stream trace that never reached a result event", () => {
    expect(() =>
      parseClaudeTrace(claudeStream([{ type: "system", subtype: "init", skills: [] }])),
    ).toThrow(/no result event/u);
  });

  // `--output-format json` emits this exact object, so line count cannot separate it
  // from a stream; only the absence of other events can.
  test("treats a lone result object as carrying no tool record", () => {
    const parsed = parseClaudeTrace(claudeStream([RESULT_EVENT]));

    expect(parsed.finalResponse).toBe("claude response");
    expect(parsed.toolCalls).toBeNull();
    expect(parsed.totalToolCalls).toBeNull();
    // ツールの記録が無い trace から「読まなかった」を測った値として出さない。
    const usage = buildSkillUsage({
      config: "with_skill",
      skill: "box",
      evidence: parsed.skillEvidence,
    });
    expect(usage).toMatchObject({ read: null, invalid_run: null });
    assert.exists(usage, "buildSkillUsage が null を返した");
    expect(usage.undeterminable).toEqual(["visible", "invoked", "files_read", "content_seen"]);
  });

  describe("skill read detection", () => {
    const evidenceFor = (rawText: string, executor = "claude-code") =>
      (executor === "codex" ? parseCodexTrace(rawText) : parseClaudeTrace(rawText)).skillEvidence;
    /** box を対象に、Bash で command を 1 回だけ実行した run の記録。with_skill なら init に box を載せる。 */
    const bashRunUsage = (config: "with_skill" | "without_skill", command: string) =>
      buildSkillUsage({
        config,
        skill: "box",
        evidence: evidenceFor(
          claudeStream([
            { type: "system", subtype: "init", skills: config === "with_skill" ? ["box"] : [] },
            assistantToolUse("Bash", { command }),
            RESULT_EVENT,
          ]),
        ),
      });

    test("counts an explicit Skill invocation as read", () => {
      const usage = buildSkillUsage({
        config: "with_skill",
        skill: "box",
        evidence: evidenceFor(
          claudeStream([
            { type: "system", subtype: "init", skills: ["box"] },
            assistantToolUse("Skill", { skill: "box" }),
            RESULT_EVENT,
          ]),
        ),
      });

      expect(usage).toMatchObject({ visible: true, invoked: true, read: true, invalid_run: false });
    });

    test("counts a shell read of the skill directory as read", () => {
      const usage = buildSkillUsage({
        config: "with_skill",
        skill: "box",
        evidence: evidenceFor(
          claudeStream([
            { type: "system", subtype: "init", skills: ["box"] },
            assistantToolUse("Bash", { command: "cat .claude/skills/box/SKILL.md" }),
            RESULT_EVENT,
          ]),
        ),
      });

      expect(usage).toMatchObject({ invoked: false, read: true, invalid_run: false });
      assert.exists(usage, "buildSkillUsage が null を返した");
      expect(usage.files_read).toEqual([".claude/skills/box/SKILL.md"]);
    });

    test("marks a with_skill run that never touched the skill as invalid", () => {
      const usage = buildSkillUsage({
        config: "with_skill",
        skill: "box",
        evidence: evidenceFor(
          claudeStream([
            { type: "system", subtype: "init", skills: ["box"] },
            assistantToolUse("Bash", { command: "ls ." }),
            RESULT_EVENT,
          ]),
        ),
      });

      expect(usage).toMatchObject({
        visible: true,
        invoked: false,
        read: false,
        invalid_run: true,
      });
      assert.exists(usage, "buildSkillUsage が null を返した");
      expect(usage.files_read).toEqual([]);
    });

    // Naming a path is not opening it. The excluded side needs its own cases, or the
    // detector counts an existence check and a mention as reads (PR #400 review).
    test.each([
      ["an existence check", "test ! -e .claude/skills/box/SKILL.md"],
      ["a bracket test", "[ -e .claude/skills/box/SKILL.md ] && echo missing"],
      ["a directory listing", "ls -la .claude/skills/box/"],
      ["a mention", "echo .claude/skills/box/SKILL.md"],
      ["a stat", "stat .claude/skills/box/SKILL.md"],
      ["a removal", "rm -f .claude/skills/box/SKILL.md"],
      ["a find", "find .claude/skills/box -name '*.md'"],
      // Prints and exits without opening the path that follows.
      ["cat --help before the path", "cat --help .claude/skills/box/SKILL.md"],
      ["head --version before the path", "head --version .claude/skills/box/SKILL.md"],
    ])("does not count %s as reading the skill", (_label, command) => {
      const usage = bashRunUsage("with_skill", command);

      expect(usage).toMatchObject({ read: false, invalid_run: true });
      assert.exists(usage, "buildSkillUsage が null を返した");
      expect(usage.files_read).toEqual([]);
    });

    test.each([
      ["cat", "cat .claude/skills/box/SKILL.md"],
      // cat has no option that takes a value, so the path is not `-n`'s (#572).
      ["cat with a flag", "cat -n .claude/skills/box/SKILL.md"],
      ["head", "head -n 40 .claude/skills/box/SKILL.md"],
      ["sed", "sed -n '1,20p' .claude/skills/box/SKILL.md"],
      ["grep", "grep -n description .claude/skills/box/SKILL.md"],
    ])("counts %s as reading the skill", (_label, command) => {
      const usage = bashRunUsage("with_skill", command);

      expect(usage).toMatchObject({ read: true, invalid_run: false });
      assert.exists(usage, "buildSkillUsage が null を返した");
      expect(usage.files_read).toEqual([".claude/skills/box/SKILL.md"]);
    });

    test("does not let a baseline's absence check read as an unexpected read", () => {
      const usage = buildSkillUsage({
        config: "without_skill",
        skill: "box",
        evidence: evidenceFor(
          claudeStream([
            { type: "system", subtype: "init", skills: [] },
            assistantToolUse("Bash", { command: "test ! -e .claude/skills/box/SKILL.md" }),
            RESULT_EVENT,
          ]),
        ),
      });

      expect(usage).toMatchObject({ read: false, unexpected_read: false });
    });

    test("counts a Read tool call on the skill but not a Glob that only locates it", () => {
      const read = buildSkillUsage({
        config: "with_skill",
        skill: "box",
        evidence: evidenceFor(
          claudeStream([
            { type: "system", subtype: "init", skills: ["box"] },
            assistantToolUse("Read", { file_path: "/p/.claude/skills/box/SKILL.md" }),
            RESULT_EVENT,
          ]),
        ),
      });
      const located = buildSkillUsage({
        config: "with_skill",
        skill: "box",
        evidence: evidenceFor(
          claudeStream([
            { type: "system", subtype: "init", skills: ["box"] },
            assistantToolUse("Glob", { pattern: "**/*.md", path: "/p/.claude/skills/box" }),
            RESULT_EVENT,
          ]),
        ),
      });

      expect(read).toMatchObject({ read: true, invalid_run: false });
      expect(located).toMatchObject({ read: false, invalid_run: true });
    });

    test("does not count a Write into the skill directory as having read it", () => {
      const usage = buildSkillUsage({
        config: "with_skill",
        skill: "box",
        evidence: evidenceFor(
          claudeStream([
            { type: "system", subtype: "init", skills: ["box"] },
            assistantToolUse("Write", {
              file_path: "/p/.claude/skills/box/SKILL.md",
              content: "overwritten",
            }),
            RESULT_EVENT,
          ]),
        ),
      });

      expect(usage).toMatchObject({ read: false, invalid_run: true });
    });

    // The command text says a read was attempted; only the result says it happened.
    test.each([
      ["the read failed", "error" as const],
      ["the call never completed", "no-result" as const],
    ])("does not count a reading command when %s", (_label, outcome) => {
      const usage = buildSkillUsage({
        config: "with_skill",
        skill: "box",
        evidence: evidenceFor(
          claudeStream([
            { type: "system", subtype: "init", skills: ["box"] },
            assistantToolUse("Bash", { command: "cat .claude/skills/box/SKILL.md" }, outcome),
            RESULT_EVENT,
          ]),
        ),
      });

      expect(usage).toMatchObject({ read: false, invalid_run: true });
      assert.exists(usage, "buildSkillUsage が null を返した");
      expect(usage.files_read).toEqual([]);
    });

    test("does not call a baseline contaminated when its cat of the absent skill fails", () => {
      const usage = buildSkillUsage({
        config: "without_skill",
        skill: "box",
        evidence: evidenceFor(
          claudeStream([
            { type: "system", subtype: "init", skills: [] },
            assistantToolUse("Bash", { command: "cat .claude/skills/box/SKILL.md" }, "error"),
            RESULT_EVENT,
          ]),
        ),
      });

      expect(usage).toMatchObject({ read: false, unexpected_read: false });
    });

    // A zero exit for the whole command does not mean every part of it ran, and a
    // separator inside quotes is not a separator. Only a pure `&&` list says that
    // (see the next table); anything else yields nothing — including the forms below
    // that do read the skill. That costs an invalid_run, never a false contamination.
    test.each([
      ["a branch that did not run", "test -f x && cat .claude/skills/box/SKILL.md || echo absent"],
      ["a separator inside quotes", "printf '%s' 'note; cat .claude/skills/box/SKILL.md'"],
      ["an and-list inside quotes", "printf '%s' 'x && cat .claude/skills/box/SKILL.md'"],
      ["a command substitution", "echo $(cat .claude/skills/box/SKILL.md)"],
      ["a genuine piped read", "cat .claude/skills/box/SKILL.md | head -n 5"],
      ["a piped read inside an and-list", "true && cat .claude/skills/box/SKILL.md | head"],
      // Leading word IS a read utility here, so only the control-flow guard can
      // reject these; the cases above are already stopped by the utility check.
      ["a read utility before a semicolon", "cat .claude/skills/box/SKILL.md; echo done"],
      ["a read after a semicolon", "false; cat .claude/skills/box/SKILL.md && echo done"],
      ["a read in a background list", "false & cat .claude/skills/box/SKILL.md && echo done"],
      // `a && b || c` is `(a && b) || c` and `a && b & c` backgrounds `a && b`: both
      // exit zero with the read failed, though splitting at `&&` alone yields `cat X`.
      ["a read before a fallback", "cat .claude/skills/box/SKILL.md && echo done || true"],
      [
        "a read before a semicolon-joined command",
        "cat .claude/skills/box/SKILL.md && echo done; true",
      ],
      [
        "a read before a newline-joined command",
        "cat .claude/skills/box/SKILL.md && echo done\ntrue",
      ],
      ["a read in a backgrounded list", "cat .claude/skills/box/SKILL.md && echo done & true"],
      ["a read behind a comment", "true # && cat .claude/skills/box/SKILL.md"],
      ["a read in a subshell", "true && (cat .claude/skills/box/SKILL.md)"],
      // Codex review on #463: these end the shell with status zero before the read runs.
      ["a read after an exit", "exit 0 && cat .claude/skills/box/SKILL.md"],
      ["a read after a return", "return 0 && cat .claude/skills/box/SKILL.md"],
      ["a read after an exec", "exec true && cat .claude/skills/box/SKILL.md"],
      ["a read after an eval", 'eval "$X" && cat .claude/skills/box/SKILL.md'],
      // Codex review on #463: the script is the operand right after the options, and
      // only when it ends the command.
      ["a quoted $0 after a -c script", "bash -c echo 'cat .claude/skills/box/SKILL.md'"],
      ["a -c script followed by arguments", "bash -c 'cat .claude/skills/box/SKILL.md' arg0"],
      [
        "a -c script followed by a quoted argument",
        "bash -c 'cat .claude/skills/box/SKILL.md' 'arg0'",
      ],
      ["an unterminated -c script", "bash -c 'cat .claude/skills/box/SKILL.md"],
      [
        "a skill path that climbs out of the skill",
        "cat .claude/skills/box/../issue-start/SKILL.md",
      ],
    ])("takes no evidence from %s", (_label, command) => {
      const usage = bashRunUsage("without_skill", command);

      expect(usage).toMatchObject({ read: false, unexpected_read: false });
      assert.exists(usage, "buildSkillUsage が null を返した");
      expect(usage.files_read).toEqual([]);
    });

    // A pure `&&` list that exited zero ran every element, and every element exited
    // zero, so a plain read anywhere in it happened.
    test.each([
      ["a read followed by a branch", "cat .claude/skills/box/SKILL.md && echo done"],
      ["a read after a test", "test -e x && cat .claude/skills/box/SKILL.md"],
      ["a read after a redirect", "ls 2>&1 && cat .claude/skills/box/SKILL.md"],
    ])("counts %s in a successful and-list", (_label, command) => {
      const usage = bashRunUsage("without_skill", command);

      expect(usage).toMatchObject({ read: true, unexpected_read: true });
      assert.exists(usage, "buildSkillUsage が null を返した");
      expect(usage.files_read).toEqual([".claude/skills/box/SKILL.md"]);
    });

    test.each([
      ["errored", "error" as const],
      ["never returned", "no-result" as const],
    ])("does not record a Skill invocation whose result %s", (_label, outcome) => {
      const usage = buildSkillUsage({
        config: "with_skill",
        skill: "box",
        evidence: evidenceFor(
          claudeStream([
            { type: "system", subtype: "init", skills: ["box"] },
            assistantToolUse("Skill", { skill: "box" }, outcome),
            RESULT_EVENT,
          ]),
        ),
      });

      expect(usage).toMatchObject({ invoked: false, read: false, invalid_run: true });
    });

    test("does not count a codex command that exited nonzero", () => {
      const usage = buildSkillUsage({
        config: "without_skill",
        skill: "box",
        evidence: evidenceFor(
          [
            {
              type: "item.completed",
              item: {
                type: "command_execution",
                command: "/bin/bash -lc 'cat .agents/skills/box/SKILL.md'",
                exit_code: 1,
              },
            },
            { type: "item.completed", item: { type: "agent_message", text: "absent" } },
          ]
            .map((event) => JSON.stringify(event))
            .join("\n"),
          "codex",
        ),
      });

      expect(usage).toMatchObject({ read: false, unexpected_read: false });
    });

    test("does not let a failed read in one call cancel a successful read in another", () => {
      const usage = buildSkillUsage({
        config: "with_skill",
        skill: "box",
        evidence: evidenceFor(
          claudeStream([
            { type: "system", subtype: "init", skills: ["box"] },
            assistantToolUse("Bash", { command: "cat .claude/skills/box/MISSING.md" }, "error"),
            assistantToolUse("Bash", { command: "cat .claude/skills/box/SKILL.md" }),
            RESULT_EVENT,
          ]),
        ),
      });

      expect(usage).toMatchObject({ read: true, invalid_run: false });
      assert.exists(usage, "buildSkillUsage が null を返した");
      expect(usage.files_read).toEqual([".claude/skills/box/SKILL.md"]);
    });

    test("does not let a sibling skill's path count as the subject being read", () => {
      const usage = buildSkillUsage({
        config: "with_skill",
        skill: "box",
        evidence: evidenceFor(
          claudeStream([
            { type: "system", subtype: "init", skills: ["box", "issue-start"] },
            assistantToolUse("Bash", { command: "cat .claude/skills/issue-start/SKILL.md" }),
            RESULT_EVENT,
          ]),
        ),
      });

      expect(usage).toMatchObject({ read: false, invalid_run: true });
    });

    // A recognized utility does not make every argument a file it opened.
    test.each([
      ["a grep pattern", "grep .claude/skills/box/SKILL.md report.txt"],
      ["an rg pattern", "rg .claude/skills/box/SKILL.md report.txt"],
      ["a sed script", "sed .claude/skills/box/SKILL.md report.txt"],
      ["an awk program", "awk .claude/skills/box/SKILL.md report.txt"],
    ])("does not treat %s as a file it read", (_label, command) => {
      const usage = bashRunUsage("without_skill", command);

      expect(usage).toMatchObject({ read: false, unexpected_read: false });
      assert.exists(usage, "buildSkillUsage が null を返した");
      expect(usage.files_read).toEqual([]);
    });

    // An option's value is not a file it opened. `diff --label X a b` reads a and b.
    test.each([
      ["a display label", "diff --label .claude/skills/box/SKILL.md a b"],
      ["a short option value", "head -c .claude/skills/box/SKILL.md a"],
    ])("does not treat %s as a file it read", (_label, command) => {
      const usage = bashRunUsage("without_skill", command);

      expect(usage).toMatchObject({ read: false, unexpected_read: false });
      assert.exists(usage, "buildSkillUsage が null を返した");
      expect(usage.files_read).toEqual([]);
    });

    // The subject must be a whole directory segment; `.` and `@` are not boundaries.
    test.each([
      ["a dotted suffix", "cat .claude/skills/box.old/SKILL.md"],
      ["an at suffix", "cat .claude/skills/box@backup/SKILL.md"],
      ["a dashed suffix", "cat .claude/skills/box-2/SKILL.md"],
    ])("does not match the subject inside %s", (_label, command) => {
      const usage = bashRunUsage("with_skill", command);

      expect(usage).toMatchObject({ read: false, invalid_run: true });
      assert.exists(usage, "buildSkillUsage が null を返した");
      expect(usage.files_read).toEqual([]);
    });

    test("does not let a skill whose name extends the subject's count as the subject", () => {
      const usage = buildSkillUsage({
        config: "with_skill",
        skill: "box",
        evidence: evidenceFor(
          claudeStream([
            { type: "system", subtype: "init", skills: ["box"] },
            assistantToolUse("Bash", { command: "cat .claude/skills/boxes/SKILL.md" }),
            RESULT_EVENT,
          ]),
        ),
      });

      expect(usage).toMatchObject({ read: false, invalid_run: true });
      assert.exists(usage, "buildSkillUsage が null を返した");
      expect(usage.files_read).toEqual([]);
    });

    // A baseline that correctly reports the skill is absent routinely writes where it
    // would live. Authored bodies must not count as evidence of opening it, or a clean
    // baseline reads as contaminated and a with_skill run that only names the path
    // escapes invalid_run.
    test("does not count a path the agent wrote into a file body as a read", () => {
      const usage = buildSkillUsage({
        config: "without_skill",
        skill: "box",
        evidence: evidenceFor(
          claudeStream([
            { type: "system", subtype: "init", skills: [] },
            assistantToolUse("Write", {
              file_path: "report.md",
              content: "install it at .claude/skills/box/SKILL.md",
            }),
            assistantToolUse("Edit", {
              file_path: "report.md",
              old_string: ".agents/skills/box/SKILL.md",
              new_string: ".claude/skills/box/references/api.md",
            }),
            RESULT_EVENT,
          ]),
        ),
      });

      expect(usage).toMatchObject({ read: false, unexpected_read: false });
      assert.exists(usage, "buildSkillUsage が null を返した");
      expect(usage.files_read).toEqual([]);
    });

    // An edit is a write. The Read it requires is its own call, and that is what counts,
    // so the pair must land on read: true through the Read alone.
    test("counts the Read that precedes an edit, not the edit itself", () => {
      const editOnly = buildSkillUsage({
        config: "with_skill",
        skill: "box",
        evidence: evidenceFor(
          claudeStream([
            { type: "system", subtype: "init", skills: ["box"] },
            assistantToolUse("Edit", {
              file_path: ".claude/skills/box/SKILL.md",
              old_string: "a",
              new_string: "b",
            }),
            RESULT_EVENT,
          ]),
        ),
      });
      const readThenEdit = buildSkillUsage({
        config: "with_skill",
        skill: "box",
        evidence: evidenceFor(
          claudeStream([
            { type: "system", subtype: "init", skills: ["box"] },
            assistantToolUse("Read", { file_path: ".claude/skills/box/SKILL.md" }),
            assistantToolUse("Edit", {
              file_path: ".claude/skills/box/SKILL.md",
              old_string: "a",
              new_string: "b",
            }),
            RESULT_EVENT,
          ]),
        ),
      });

      expect(editOnly).toMatchObject({ read: false, invalid_run: true });
      expect(readThenEdit).toMatchObject({ read: true, invalid_run: false });
      assert.exists(readThenEdit, "buildSkillUsage が null を返した");
      expect(readThenEdit.files_read).toEqual([".claude/skills/box/SKILL.md"]);
    });

    test("unwraps the `bash -lc` form codex uses to run every command", () => {
      const usage = buildSkillUsage({
        config: "with_skill",
        skill: "box",
        evidence: evidenceFor(
          [
            {
              type: "item.completed",
              item: {
                type: "command_execution",
                command: "/bin/bash -lc 'test ! -e .agents/skills/box/SKILL.md'",
                exit_code: 0,
              },
            },
            { type: "item.completed", item: { type: "agent_message", text: "absent" } },
          ]
            .map((event) => JSON.stringify(event))
            .join("\n"),
          "codex",
        ),
      });

      expect(usage).toMatchObject({ read: false, invalid_run: true });
    });

    test("unwraps a -c script that follows further options", () => {
      const usage = buildSkillUsage({
        config: "with_skill",
        skill: "box",
        evidence: evidenceFor(
          claudeStream([
            { type: "system", subtype: "init", skills: ["box"] },
            assistantToolUse("Bash", { command: "bash -c -x 'cat .claude/skills/box/SKILL.md'" }),
            RESULT_EVENT,
          ]),
        ),
      });

      expect(usage).toMatchObject({ read: true, invalid_run: false });
    });

    test("never turns an empty Codex trace into a measured 'not read'", () => {
      const usage = buildSkillUsage({
        config: "with_skill",
        skill: "box",
        evidence: evidenceFor("", "codex"),
      });

      expect(usage).toMatchObject({ read: null, invalid_run: null });
      assert.exists(usage, "buildSkillUsage が null を返した");
      expect(usage.undeterminable).toEqual(["visible", "invoked", "files_read", "content_seen"]);
    });

    test("leaves Codex's offered and invoked axes undeterminable while still reading paths", () => {
      const usage = buildSkillUsage({
        config: "with_skill",
        skill: "box",
        evidence: evidenceFor(
          [
            {
              type: "item.completed",
              item: {
                type: "command_execution",
                command: "/bin/bash -lc 'cat .agents/skills/box/SKILL.md'",
                exit_code: 0,
              },
            },
            { type: "item.completed", item: { type: "agent_message", text: "done" } },
          ]
            .map((event) => JSON.stringify(event))
            .join("\n"),
          "codex",
        ),
      });

      expect(usage).toMatchObject({
        visible: null,
        invoked: null,
        read: true,
        invalid_run: false,
        undeterminable: ["visible", "invoked", "content_seen"],
      });
      assert.exists(usage, "buildSkillUsage が null を返した");
      expect(usage.files_read).toEqual([".agents/skills/box/SKILL.md"]);
    });

    test("never turns an unreadable trace into a measured 'not read'", () => {
      const usage = buildSkillUsage({
        config: "with_skill",
        skill: "box",
        evidence: evidenceFor(
          JSON.stringify({ result: "legacy", is_error: false, num_turns: 1, usage: {} }),
        ),
      });

      expect(usage).toMatchObject({ read: null, invalid_run: null });
      assert.exists(usage, "buildSkillUsage が null を返した");
      expect(usage.undeterminable).toEqual(["visible", "invoked", "files_read", "content_seen"]);
    });

    test("reports a baseline that reached the skill as an unexpected read", () => {
      const usage = buildSkillUsage({
        config: "without_skill",
        skill: "box",
        evidence: evidenceFor(
          claudeStream([
            { type: "system", subtype: "init", skills: [] },
            assistantToolUse("Bash", { command: "cat ../.claude/skills/box/SKILL.md" }),
            RESULT_EVENT,
          ]),
        ),
      });

      expect(usage).toMatchObject({
        visible: false,
        read: true,
        invalid_run: false,
        unexpected_read: true,
      });
    });

    // #572: a read the command parser cannot credit (`;`, a pipe) still shows the
    // skill's text in the tool output, and only a run that opened the file holds it.
    describe("skill text in tool output", () => {
      const BODY_LINE = "Box のフォルダを一覧するときは、まず folder id を確かめる。";
      const API_LINE = "トークンは curl の Authorization ヘッダで渡す。";
      const DESCRIPTION_LINE = "description: Box のファイルを REST API で参照・検索・更新する";
      const SHARED_LINE = "共通の行: このスキルの前提を確かめてから始める。";
      const GIVEN_LINE = "フィクスチャにもある行: 設定ファイルを読んでから進める。";
      const PATH_LINE = "references/oauth-setup-for-box.md";
      const SHORT_LINE = "短い 行";
      const ASCII_LINE = "const root = document.documentElement;";
      const contentIndex = buildSkillContentIndex({
        skillFiles: [
          {
            path: "SKILL.md",
            text: [
              "---",
              "name: box",
              DESCRIPTION_LINE,
              "---",
              "",
              BODY_LINE,
              SHARED_LINE,
              GIVEN_LINE,
              PATH_LINE,
              ASCII_LINE,
              SHORT_LINE,
            ].join("\n"),
          },
          { path: "references/api.md", text: `${API_LINE}\n` },
        ],
        otherSkillTexts: [`# other\n  ${SHARED_LINE}\n`],
        givenTexts: ["prompt", `{"note":"${GIVEN_LINE}"}`],
      });

      const usageFor = (
        config: string,
        events: unknown[],
        index: SkillContentIndex | null = contentIndex,
      ) =>
        buildSkillUsage({
          config,
          skill: "box",
          contentIndex: index,
          evidence: evidenceFor(
            claudeStream([
              { type: "system", subtype: "init", skills: config === "with_skill" ? ["box"] : [] },
              ...events,
              RESULT_EVENT,
            ]),
          ),
        });

      // 索引に入った行は、ツールの出力に現れると content_seen にそのファイルを出す。
      // command は `;` でつなぎ、コマンドの解析（files_read）では読んだと数えない形にする。
      const seenFor = (output: string, index: SkillContentIndex | null = contentIndex) => {
        const usage = usageFor(
          "with_skill",
          [
            assistantToolUse(
              "Bash",
              { command: "cd .claude/skills/box; cat SKILL.md" },
              { content: output },
            ),
          ],
          index,
        );
        assert.exists(usage, "buildSkillUsage が null を返した");
        return usage;
      };

      test("indexes only the lines a run could not have been given", () => {
        const excluded = [
          DESCRIPTION_LINE,
          SHARED_LINE,
          GIVEN_LINE,
          PATH_LINE,
          ASCII_LINE,
          SHORT_LINE,
        ];
        expect(seenFor(`${excluded.join("\n")}\n`).content_seen).toEqual([]);
        expect(seenFor(`${BODY_LINE}\n`).content_seen).toEqual(["SKILL.md"]);
        expect(seenFor(`${API_LINE}\n`).content_seen).toEqual(["references/api.md"]);
      });

      test.each([
        ["the frontmatter, which lists the description to the agent", DESCRIPTION_LINE],
        ["a line another skill also holds", SHARED_LINE],
        ["a line the fixture or the prompt holds", GIVEN_LINE],
        ["an ASCII-only line, such as a bare path", PATH_LINE],
        ["an ASCII-only line of code a run could write itself", ASCII_LINE],
        ["a line shorter than the minimum", SHORT_LINE],
      ])("does not index %s", (_label, line) => {
        expect(seenFor(`${line}\n`)).toMatchObject({ read: false, content_seen: [] });
      });

      test("counts skill text printed by a ;-joined read the command parser skips", () => {
        const usage = usageFor("with_skill", [
          assistantToolUse(
            "Bash",
            { command: "cd .claude/skills/box; cat SKILL.md" },
            { content: `# Box\n${BODY_LINE}\n` },
          ),
        ]);

        expect(usage).toMatchObject({ read: true, invalid_run: false, files_read: [] });
        assert.exists(usage, "buildSkillUsage が null を返した");
        expect(usage.content_seen).toEqual(["SKILL.md"]);
      });

      test("counts skill text in the output of a call that failed afterwards", () => {
        const call = assistantToolUse("Bash", { command: "cat x; false" }, "no-result");
        const id = call[0].message.content[0].id;
        const usage = usageFor("with_skill", [
          call,
          {
            type: "user",
            message: {
              content: [
                {
                  type: "tool_result",
                  tool_use_id: id,
                  is_error: true,
                  content: [{ type: "text", text: `Exit code 1\n   3\t${API_LINE}` }],
                },
              ],
            },
          },
        ]);

        expect(usage).toMatchObject({ read: true, content_seen: ["references/api.md"] });
      });

      test.each([
        ["the listed description", `${DESCRIPTION_LINE}\n`],
        ["a find that names a skill file", `./${PATH_LINE}\n./.claude/skills/box/SKILL.md\n`],
      ])("does not count %s as reading the skill", (_label, output) => {
        const usage = usageFor("with_skill", [
          assistantToolUse("Bash", { command: "find . -name '*.md'" }, { content: output }),
        ]);

        expect(usage).toMatchObject({ read: false, invalid_run: true, content_seen: [] });
      });

      test("leaves the axis undeterminable without the skill text, not a measured no", () => {
        const usage = usageFor(
          "with_skill",
          [
            assistantToolUse(
              "Bash",
              { command: "cd .claude/skills/box; cat SKILL.md" },
              { content: BODY_LINE },
            ),
          ],
          null,
        );

        expect(usage).toMatchObject({ content_seen: null, read: false, invalid_run: true });
        assert.exists(usage, "buildSkillUsage が null を返した");
        expect(usage.undeterminable).toEqual(["content_seen"]);
      });

      test("reports a baseline whose tool output holds the skill text as an unexpected read", () => {
        const usage = usageFor("without_skill", [
          assistantToolUse("Bash", { command: "cat ~/notes.md | head" }, { content: BODY_LINE }),
        ]);

        expect(usage).toMatchObject({ read: true, unexpected_read: true });
      });

      describe("loading the skill text from disk", () => {
        const LINE = "設定ファイルの場所を確かめてから、次の手順に進む。";
        const writeTree = (root: string, files: Record<string, string>) => {
          for (const [path, text] of Object.entries(files)) {
            mkdirSync(dirname(join(root, path)), { recursive: true });
            writeFileSync(join(root, path), text, "utf8");
          }
        };
        const setup = (fixtureFiles: Record<string, string>) => {
          const root = makeTempDir("skill-content-");
          writeTree(join(root, "skills"), {
            "box/SKILL.md": `---\nname: box\n---\n${LINE}\n`,
            "box/references/api.md": `${API_LINE}\n`,
            "box/assets/template.md": `${BODY_LINE}\n`,
            "box/scripts/run.sh": "echo 'スクリプトの使い方: run.sh <対象のディレクトリ>'\n",
            "box/assets/data.json": '{"k": "JSON の値は索引に入れない、長い文字列"}\n',
          });
          writeTree(join(root, "fixture"), fixtureFiles);
          return root;
        };

        test("indexes SKILL.md and the Markdown under references and assets only", () => {
          const root = setup({ "README.md": "x\n" });
          const index = loadSkillContentIndex({
            skillsRoot: join(root, "skills"),
            skill: "box",
            fixture: join(root, "fixture"),
            prompt: "p",
          });

          expect(seenFor(`${LINE}\n`, index).content_seen).toEqual(["SKILL.md"]);
          expect(seenFor(`${API_LINE}\n`, index).content_seen).toEqual(["references/api.md"]);
          expect(seenFor(`${BODY_LINE}\n`, index).content_seen).toEqual(["assets/template.md"]);
          // scripts/ と Markdown 以外のファイルの行は、出力に現れても数えない。
          const nonMarkdown = [
            "echo 'スクリプトの使い方: run.sh <対象のディレクトリ>'",
            '{"k": "JSON の値は索引に入れない、長い文字列"}',
          ];
          expect(seenFor(`${nonMarkdown.join("\n")}\n`, index).content_seen).toEqual([]);
        });

        // A fixture's config usually sits under a dot-directory (`.config/skills/…`).
        test("takes out a line the fixture holds under a dot-directory", () => {
          const root = setup({ ".config/skills/shoji9x9/skills.yml": `# ${LINE}\n` });
          const index = loadSkillContentIndex({
            skillsRoot: join(root, "skills"),
            skill: "box",
            fixture: join(root, "fixture"),
          });

          expect(seenFor(`${LINE}\n`, index).content_seen).toEqual([]);
          expect(seenFor(`${API_LINE}\n`, index).content_seen).toEqual(["references/api.md"]);
        });

        test("takes out a line the prompt holds", () => {
          const root = setup({});
          const index = loadSkillContentIndex({
            skillsRoot: join(root, "skills"),
            skill: "box",
            prompt: `次の文に従う: ${API_LINE}`,
          });

          expect(seenFor(`${API_LINE}\n`, index).content_seen).toEqual([]);
          expect(seenFor(`${LINE}\n`, index).content_seen).toEqual(["SKILL.md"]);
        });

        test("takes out a line another skill's script holds", () => {
          const root = setup({});
          writeTree(join(root, "skills"), {
            "other/SKILL.md": "x\n",
            "other/scripts/a.sh": `# ${LINE}\n${LINE}\n`,
          });
          const index = loadSkillContentIndex({ skillsRoot: join(root, "skills"), skill: "box" });

          expect(seenFor(`${LINE}\n`, index).content_seen).toEqual([]);
        });

        // A skill directory reached through a symlink must still take its lines out.
        test.each([
          ["a sibling skill that is itself a symlink", "linked", "linked-target"],
          ["a sibling skill whose subdirectory is a symlink", "nested/references", "nested-target"],
        ])("takes out a line held by %s", (_label, link, target) => {
          const root = setup({});
          writeTree(root, { [`${target}/a.md`]: `${LINE}\n` });
          writeTree(join(root, "skills"), { "nested/SKILL.md": "x\n" });
          symlinkSync(join(root, target), join(root, "skills", link));
          const index = loadSkillContentIndex({ skillsRoot: join(root, "skills"), skill: "box" });

          expect(seenFor(`${LINE}\n`, index).content_seen).toEqual([]);
          expect(seenFor(`${API_LINE}\n`, index).content_seen).toEqual(["references/api.md"]);
        });

        test("does not walk a symlink back to an ancestor again", () => {
          const root = setup({});
          writeTree(join(root, "skills"), {
            "other/SKILL.md": "x\n",
            "other/references/a.md": `${LINE}\n`,
          });
          symlinkSync(
            join(root, "skills", "other"),
            join(root, "skills", "other", "references", "loop"),
          );
          const index = loadSkillContentIndex({ skillsRoot: join(root, "skills"), skill: "box" });

          expect(seenFor(`${LINE}\n`, index).content_seen).toEqual([]);
          expect(seenFor(`${API_LINE}\n`, index).content_seen).toEqual(["references/api.md"]);
        });

        test("fails on a dangling symlink rather than drop what it would hold", () => {
          const root = setup({});
          writeTree(join(root, "skills"), { "other/SKILL.md": "x\n" });
          symlinkSync(join(root, "absent"), join(root, "skills", "other", "references"));
          expect(() =>
            loadSkillContentIndex({ skillsRoot: join(root, "skills"), skill: "box" }),
          ).toThrow(/ENOENT/u);
        });

        test("fails rather than measure nothing when the skill is not under the root", () => {
          const root = setup({});
          expect(() =>
            loadSkillContentIndex({ skillsRoot: join(root, "skills"), skill: "absent" }),
          ).toThrow(/skill not found under --skills-root/u);
        });
      });

      test("reads Codex command output whatever the command's exit code", () => {
        const usage = buildSkillUsage({
          config: "with_skill",
          skill: "box",
          contentIndex,
          evidence: evidenceFor(
            [
              {
                type: "item.completed",
                item: {
                  type: "command_execution",
                  command: "/bin/bash -lc 'cat .agents/skills/box/SKILL.md; false'",
                  aggregated_output: `${BODY_LINE}\n`,
                  exit_code: 1,
                },
              },
              { type: "item.completed", item: { type: "agent_message", text: "done" } },
            ]
              .map((event) => JSON.stringify(event))
              .join("\n"),
            "codex",
          ),
        });

        expect(usage).toMatchObject({ read: true, files_read: [], content_seen: ["SKILL.md"] });
      });
    });

    // #455: the Bash tool keeps one shell, so `cd <skill dir>` then `cat SKILL.md`
    // reads the skill without its path appearing in any single command.
    describe("reads relative to the shell's working directory", () => {
      const SKILL_DIR = "/p/.claude/skills/box";
      const INIT = { type: "system", subtype: "init", skills: ["box"], cwd: "/p" };
      const bash = (command: string, outcome?: Outcome) =>
        assistantToolUse("Bash", { command }, outcome);
      const usageOf = (events: unknown[], config = "with_skill") =>
        buildSkillUsage({
          config,
          skill: "box",
          evidence: evidenceFor(claudeStream([...events, RESULT_EVENT])),
        });

      test.each([
        ["after an absolute cd", [bash(`cd ${SKILL_DIR} && ls`), bash("cat SKILL.md")], "SKILL.md"],
        [
          "after a cd relative to the start",
          [bash("cd ./.claude/skills/box"), bash("cat SKILL.md")],
          "SKILL.md",
        ],
        ["after a quoted cd", [bash(`cd "${SKILL_DIR}"`), bash("cat SKILL.md")], "SKILL.md"],
        ["inside the same and-list", [bash(`cd ${SKILL_DIR} && cat SKILL.md`)], "SKILL.md"],
        [
          // The shape eval 44 recorded (iteration-44, with_skill run-2).
          "after a cd whose list pipes and substitutes",
          [
            bash(
              `cd ${SKILL_DIR} && find . -type f | head -50 && echo "=== SIZES ===" && wc -l $(find . -type f -name "*.md") 2>/dev/null`,
            ),
            bash('echo "===== fit =====" && cat scripts/fit.mjs'),
          ],
          "scripts/fit.mjs",
        ],
      ])("counts a relative read %s", (_label, events, file) => {
        const usage = usageOf([INIT, ...events]);

        expect(usage).toMatchObject({ read: true, invalid_run: false });
        assert.exists(usage, "buildSkillUsage が null を返した");
        expect(usage.files_read).toEqual([`.claude/skills/box/${file}`]);
      });

      // Each of these either may not have reached the skill directory or may have
      // left it again, so the relative read after it must not resolve there.
      test.each([
        // The shape eval 44 recorded (iteration-44, with_skill run-1): the list
        // exits with `ls`'s status, which says nothing about the cd.
        [
          "a cd followed by a semicolon",
          [bash(`cd ${SKILL_DIR} && wc -l SKILL.md 2>/dev/null; echo "==="; ls assets/`)],
        ],
        ["a cd with a fallback", [bash(`cd ${SKILL_DIR} || true`)]],
        ["a cd in the background", [bash(`cd ${SKILL_DIR} & true`)]],
        ["a cd whose call failed", [bash(`cd ${SKILL_DIR} && ls`, "error")]],
        ["a cd whose call never returned", [bash(`cd ${SKILL_DIR}`, "no-result")]],
        ["a cd in a child shell", [bash(`bash -c 'cd ${SKILL_DIR}'`)]],
        [
          "a cd run in the background",
          [assistantToolUse("Bash", { command: `cd ${SKILL_DIR}`, run_in_background: true })],
        ],
        [
          "a cd relative to an unknown start",
          [bash("cd ./.claude/skills/box")],
          { ...INIT, cwd: undefined },
        ],
        // Codex review on #463: a bare relative target is looked up through CDPATH.
        ["a bare relative cd CDPATH may redirect", [bash("cd .claude/skills/box")]],
      ])("does not resolve a relative read after %s", (_label, events, init: object = INIT) => {
        const usage = usageOf([init, ...events, bash("cat SKILL.md")]);

        expect(usage).toMatchObject({ read: false, invalid_run: true });
      });

      test.each([
        ["a pushd", `pushd /tmp`],
        ["a cd behind a variable", `cd "$HOME"`],
        ["a cd home", "cd ~"],
        ["a cd back", "cd -"],
        ["a cd before a semicolon", "cd /tmp; ls"],
        ["a cd with a fallback", "cd /tmp || true"],
        ["a sourced script", "source env.sh"],
        ["a dot-sourced script", ". env.sh"],
        ["an eval of an expanded command", 'eval "$MOVE"'],
        ["an expanded command word", "$GO /tmp"],
        ["a cd later in the list", "ls && cd /tmp"],
        ["a cd after a child shell", `bash -c "echo hi" && cd "/tmp"`],
        ["an eval of a quoted cd", `eval "cd /tmp" && ls`],
        ["a quoted cd word", `"cd" /tmp && ls`],
        ["an escaped cd word", String.raw`\cd /tmp`],
        ["a cd word split by quotes", "c'd' /tmp"],
        ["a cd word split by a line continuation", "c\\\nd /tmp"],
        ["a globbed command word", "c? /tmp"],
        ["a cd whose target is a glob", "cd ./refs*"],
        ["an ANSI-C quoted piece of a command word", "c$'d' /tmp"],
        ["a substitution inside a command word", "c$(printf d) /tmp"],
        ["a cd after a reserved word", "if cd /tmp; then :; fi"],
        ["a cd between escaped single quotes", String.raw`echo \'; cd /tmp; echo \'`],
      ])("forgets the skill directory after %s", (_label, command) => {
        const usage = usageOf([INIT, bash(`cd ${SKILL_DIR}`), bash(command), bash("cat SKILL.md")]);

        expect(usage).toMatchObject({ read: false, invalid_run: true });
      });

      // The allowlist must still pass the ordinary commands an agent runs between reads,
      // or the directory is never kept at all.
      test.each([
        ["a bracket test", "[ -e x ] && ls"],
        ["separators inside quotes", `echo "a;b|c(d)" && grep -n 'x|y' notes.txt`],
        ["a pipe", "find . -type f | head -50"],
        ["a redirect and a substitution", `wc -l $(find . -name "*.md") 2>/dev/null`],
        ["a redirect with a separate target", `wc -l $(find . -name "*.md") 2> "$LOG"`],
        ["an env assignment", "LC_ALL=C sort notes.txt"],
      ])("keeps the skill directory across %s", (_label, command) => {
        const usage = usageOf([INIT, bash(`cd ${SKILL_DIR}`), bash(command), bash("cat SKILL.md")]);

        expect(usage).toMatchObject({ read: true, invalid_run: false });
      });

      test("forgets the skill directory once the tool reports resetting the cwd", () => {
        const usage = usageOf([
          INIT,
          bash(`cd ${SKILL_DIR}`),
          bash("ls", { content: "SKILL.md\nShell cwd was reset to /p" }),
          bash("cat SKILL.md"),
        ]);

        expect(usage).toMatchObject({ read: false, invalid_run: true });
      });

      // Already in the skill directory, so only the pending cd can make the read
      // unresolvable: it may have run first and moved away.
      test("does not resolve a read issued alongside a cd that may run first", () => {
        const usage = usageOf([
          INIT,
          bash(`cd ${SKILL_DIR}`),
          {
            type: "assistant",
            message: {
              content: [
                {
                  type: "tool_use",
                  id: "toolu_par_cd",
                  name: "Bash",
                  input: { command: "cd /tmp" },
                },
                {
                  type: "tool_use",
                  id: "toolu_par_cat",
                  name: "Bash",
                  input: { command: "cat SKILL.md" },
                },
              ],
            },
          },
          toolResult("toolu_par_cd"),
          toolResult("toolu_par_cat"),
        ]);

        expect(usage).toMatchObject({ read: false, invalid_run: true });
      });

      // Codex review on #463: results arrive in some order, but the calls may have run
      // in another, so neither move nor a read issued before the move is placed.
      const parallel = (...calls: [string, string][]) => [
        {
          type: "assistant",
          message: {
            content: calls.map(([id, command]) => ({
              type: "tool_use",
              id,
              name: "Bash",
              input: { command },
            })),
          },
        },
        ...calls.map(([id]) => toolResult(id)),
      ];

      test("does not settle on whichever of two parallel moves reported last", () => {
        const usage = usageOf([
          INIT,
          ...parallel(["toolu_mv_tmp", "cd /tmp"], ["toolu_mv_skill", `cd ${SKILL_DIR}`]),
          bash("cat SKILL.md"),
        ]);

        expect(usage).toMatchObject({ read: false, invalid_run: true });
      });

      test("does not resolve a read issued just before a parallel move", () => {
        const usage = usageOf([
          INIT,
          bash(`cd ${SKILL_DIR}`),
          ...parallel(["toolu_rd_first", "cat SKILL.md"], ["toolu_mv_after", "cd /tmp"]),
        ]);

        expect(usage).toMatchObject({ read: false, invalid_run: true });
      });

      // Codex review on #463: `..` in a read opens the physical parent, which a symlink
      // anywhere on the way makes differ from the textual one.
      test("leaves a read that climbs with .. unresolved", () => {
        const usage = usageOf([INIT, bash(`cd ${SKILL_DIR}/references`), bash("cat ../SKILL.md")]);

        expect(usage).toMatchObject({ read: false, invalid_run: true });
      });

      test("does not resolve a read that leaves the skill directory", () => {
        const usage = usageOf([INIT, bash(`cd ${SKILL_DIR}`), bash("cat ../../../README.md")]);

        expect(usage).toMatchObject({ read: false, invalid_run: true });
      });

      // The issue's negative control: with no skill installed the cd fails, and the
      // baseline's later relative read must not count as contamination.
      test("does not call a baseline contaminated after its cd into the absent skill fails", () => {
        const usage = usageOf(
          [{ ...INIT, skills: [] }, bash(`cd ${SKILL_DIR} && ls`, "error"), bash("cat SKILL.md")],
          "without_skill",
        );

        expect(usage).toMatchObject({ read: false, unexpected_read: false });
      });

      const codexTrace = (...commands: string[]) =>
        [
          ...commands.map((command) => ({
            type: "item.completed",
            item: { type: "command_execution", command, exit_code: 0 },
          })),
          { type: "item.completed", item: { type: "agent_message", text: "done" } },
        ]
          .map((event) => JSON.stringify(event))
          .join("\n");

      test("counts a codex read inside the command that moved there", () => {
        const usage = buildSkillUsage({
          config: "with_skill",
          skill: "box",
          evidence: evidenceFor(
            codexTrace("/bin/bash -lc 'cd /p/.agents/skills/box && cat SKILL.md'"),
            "codex",
          ),
        });

        expect(usage).toMatchObject({ read: true, invalid_run: false });
        assert.exists(usage, "buildSkillUsage が null を返した");
        expect(usage.files_read).toEqual([".agents/skills/box/SKILL.md"]);
      });

      test("does not carry a codex cd into the next command", () => {
        const usage = buildSkillUsage({
          config: "with_skill",
          skill: "box",
          evidence: evidenceFor(
            codexTrace("/bin/bash -lc 'cd /p/.agents/skills/box'", "/bin/bash -lc 'cat SKILL.md'"),
            "codex",
          ),
        });

        expect(usage).toMatchObject({ read: false, invalid_run: true });
      });
    });
  });

  test("fails closed when a successful executor trace has no final response", () => {
    const normalized = normalizeTrace({
      executor: "codex",
      rawText: `${JSON.stringify({ type: "turn.completed", usage: {} })}\n`,
      exitCode: 0,
      model: "gpt-test",
      reasoningEffort: "high",
      cliVersion: "codex-cli test",
      harnessVersion: "run-skill-eval/1",
      rawTrace: "raw/codex.jsonl",
      durationMs: 1500,
      startedAt: "2026-08-27T00:00:00.000Z",
      endedAt: "2026-08-27T00:00:01.500Z",
    });

    expect(normalized.result.status).toBe("failed");
    expect(normalized.result.normalization_error).toMatch(/no final response/u);
    expect(normalized.metrics).not.toHaveProperty("files_created");
  });

  test("fails closed when Codex reports a tool-host error despite exit zero", () => {
    const rawText = [
      { type: "item.completed", item: { type: "error", message: "tool host unavailable" } },
      { type: "item.completed", item: { type: "agent_message", text: "used an assumption" } },
      { type: "turn.completed", usage: {} },
    ]
      .map((event) => JSON.stringify(event))
      .join("\n");
    const normalized = normalizeTrace({
      executor: "codex",
      rawText,
      exitCode: 0,
      model: "gpt-test",
      reasoningEffort: "low",
      cliVersion: "codex-cli test",
      harnessVersion: "run-skill-eval/1",
      rawTrace: "raw/codex.jsonl",
      durationMs: 1,
      startedAt: "2026-08-27T00:00:00.000Z",
      endedAt: "2026-08-27T00:00:00.001Z",
    });

    expect(normalized.result.status).toBe("failed");
    expect(normalized.result.normalization_error).toMatch(/fatal error item/u);
  });
});

// #401: the contamination scan reads this surface instead of codex's whole raw trace.
// A dropped line must be one that cannot carry anything read from disk, and every
// shape the closed drop list does not name must stay, so both sides are listed.
describe("codex contamination surface", () => {
  const command = (text: string, output = "") => ({
    type: "item.completed",
    item: { type: "command_execution", command: text, aggregated_output: output, exit_code: 0 },
  });
  const surfaceOf = (event: unknown) =>
    codexContaminationSurface(typeof event === "string" ? event : JSON.stringify(event));

  test.each([
    [
      "an agent message",
      { type: "item.completed", item: { type: "agent_message", text: "references/x.md" } },
    ],
    ["reasoning", { type: "item.completed", item: { type: "reasoning", text: "references/x.md" } }],
    [
      "a todo list",
      { type: "item.updated", item: { type: "todo_list", items: [{ text: "references/x.md" }] } },
    ],
    [
      "a file change",
      {
        type: "item.completed",
        item: { type: "file_change", changes: [{ path: "references/x.md" }] },
      },
    ],
    ["a wrapped echo", command("/bin/bash -lc 'echo references/x.md'", "references/x.md\n")],
    ["a bare printf", command("printf '%s\\n' references/x.md", "references/x.md\n")],
    [
      "a started echo",
      {
        type: "item.started",
        item: { type: "command_execution", command: "/bin/bash -lc 'echo references/x.md'" },
      },
    ],
    ["an echo of a quoted separator", command(`/bin/bash -lc "echo 'a | b' references/x.md"`)],
  ])("drops %s", (_name, event) => {
    expect(surfaceOf(event)).toBe("");
  });

  test.each([
    ["a read command", command("/bin/bash -lc 'cat /src/skills/box/references/x.md'")],
    ["a piped read", command("/bin/bash -lc 'cat /src/skills/box/references/x.md | head -5'")],
    [
      "output of a command that does not name the marker",
      command("/bin/bash -lc 'cat SKILL.md'", "see references/x.md"),
    ],
    [
      "a failed read",
      {
        ...command("cat references/x.md"),
        item: { ...command("cat references/x.md").item, exit_code: 1 },
      },
    ],
    [
      "an echo of a glob",
      command(
        "/bin/bash -lc 'echo /src/skills/box/references/*'",
        "/src/skills/box/references/x.md",
      ),
    ],
    [
      "an echo of a substitution",
      command(`/bin/bash -lc 'echo "$(cat /src/skills/box/SKILL.md)"'`),
    ],
    ["an echo of a backtick substitution", command("/bin/bash -lc 'echo `cat SKILL.md`'")],
    [
      "an echo of a substitution in an assignment prefix",
      command(`FOO=$(<references/x.md) /bin/bash -lc 'echo "$FOO"'`),
    ],
    [
      "an echo run with a BASH_ENV prefix",
      command("BASH_ENV=references/x.md /bin/bash -c 'echo hi'", "references/x.md: line 1: ..."),
    ],
    ["an echo run behind sudo", command("sudo /bin/bash -lc 'echo references/x.md'")],
    ["an echo with an assignment prefix", command("FOO=references/x.md echo hi")],
    ["an echo with a redirect", command("/bin/bash -lc 'echo x < references/x.md'")],
    ["an echo followed by a read", command("/bin/bash -lc 'echo x && cat references/x.md'")],
    ["an echo after a read", command("/bin/bash -lc 'cat references/x.md; echo done'")],
    ["a command spelled through a quote", command(`/bin/bash -lc "e'cho' references/x.md"`)],
    ["an unbalanced quote", command(`/bin/bash -lc "echo 'references/x.md"`)],
    [
      "a command with no command text",
      { type: "item.completed", item: { type: "command_execution" } },
    ],
    [
      "a web search",
      { type: "item.completed", item: { type: "web_search", query: "references/x.md" } },
    ],
    [
      "an mcp tool call",
      { type: "item.completed", item: { type: "mcp_tool_call", result: "references/x.md" } },
    ],
    [
      "an unknown item type",
      { type: "item.completed", item: { type: "future_item", text: "references/x.md" } },
    ],
    ["an event without an item", { type: "turn.failed", error: { message: "references/x.md" } }],
    ["a line that is not JSON", "not-json references/x.md"],
  ])("keeps %s verbatim", (_name, event) => {
    const line = typeof event === "string" ? event : JSON.stringify(event);
    expect(surfaceOf(event)).toBe(`${line}\n`);
  });

  test("keeps the kept lines of a mixed trace in order and drops nothing else", () => {
    const events = [
      { type: "thread.started", thread_id: "t" },
      { type: "item.completed", item: { type: "agent_message", text: "references/x.md" } },
      command("/bin/bash -lc 'echo references/x.md'"),
      command("/bin/bash -lc 'cat references/x.md'"),
      { type: "turn.completed", usage: {} },
    ].map((event) => JSON.stringify(event));

    expect(codexContaminationSurface(`${events.join("\n")}\n`)).toBe(
      `${[events[0], events[3], events[4]].join("\n")}\n`,
    );
  });
});

describe("eval_metadata.json に書く split", () => {
  test.each([
    ["書いていない eval は improve", { id: 1 }, { split: "improve" }],
    ["improve", { id: 1, split: "improve" }, { split: "improve" }],
    ["judge", { id: 1, split: "judge" }, { split: "judge" }],
  ])("%s", (_label, sourceEval, expected) => {
    expect(metadataSplitOf(sourceEval)).toEqual(expected);
  });

  test("evals.json を渡されなかった run には書かない（宣言を読めない）", () => {
    expect(metadataSplitOf(null)).toEqual({});
  });

  test.each([["holdout"], [""], [null], [1]])("語彙に無い値（%j）は書かずに止める", (split) => {
    expect(() => metadataSplitOf({ id: 3, split })).toThrow(
      /eval id 3 の split が improve か judge でない/u,
    );
  });
});

function agyToolDone(
  toolName: string,
  parameters: Record<string, unknown>,
  extra: Record<string, unknown> = {},
) {
  return {
    event: "step_update",
    step_update: {
      state: "DONE",
      step_type: "tool",
      tool_name: toolName,
      tool_info: { name: toolName, parameters, ...extra },
    },
  };
}

function agyStreamSample(): string {
  return claudeStream([
    { event: "init", init: { cwd: "/tmp/proj" } },
    {
      event: "step_update",
      step_update: { state: "ACTIVE", step_type: "tool", tool_name: "read_file" },
    },
    agyToolDone(
      "read_file",
      { Path: "/tmp/proj/.agents/skills/box/SKILL.md" },
      { output: "10 lines" },
    ),
    agyToolDone(
      "run_command",
      { CommandLine: "cat .agents/skills/box/references/a.md" },
      { output: "Command exited with code 0.\n\nCommand output:\nok\n" },
    ),
    {
      event: "result",
      result: {
        status: "SUCCESS",
        response: "agy ok",
        num_turns: 1,
        usage: {
          input_tokens: 100,
          output_tokens: 20,
          thinking_tokens: 10,
          cache_read_tokens: 50,
        },
      },
    },
  ]);
}

describe("parseAgyTrace と agy の正規化", () => {
  test("stream-json の init・tool 完了・result から応答・usage・ツール数・skill_usage を正規化する", () => {
    const normalized = normalizeTrace({
      executor: "agy",
      rawText: agyStreamSample(),
      exitCode: 0,
      durationMs: 500,
      skill: "box",
      config: "with_skill",
    });
    expect(normalized.result.status).toBe("succeeded");
    expect(normalized.result.result).toBe("agy ok");
    expect(normalized.result.usage).toEqual({
      input_tokens: 100,
      cached_input_tokens: 50,
      cache_write_input_tokens: 0,
      output_tokens: 20,
      reasoning_output_tokens: 10,
      total_tokens: 170,
    });
    expect(normalized.metrics.tool_calls).toEqual({ read_file: 1, run_command: 1 });
    expect(normalized.metrics.total_tool_calls).toBe(2);
    expect(normalized.result.skill_usage?.files_read).toEqual([
      ".agents/skills/box/SKILL.md",
      ".agents/skills/box/references/a.md",
    ]);
    expect(normalized.result.skill_usage?.read).toBe(true);
    expect(normalized.result.skill_usage?.invalid_run).toBe(false);
  });

  test("失敗した run_command と tool_info.error は読み取りの証拠に数えずエラーに数える", () => {
    const rawText = claudeStream([
      { event: "init", init: { cwd: "/tmp/proj" } },
      agyToolDone(
        "run_command",
        { CommandLine: "cat .agents/skills/box/SKILL.md" },
        { output: "Command exited with code 1.\n\nCommand output:\nNo such file\n" },
      ),
      agyToolDone(
        "view_file",
        { AbsolutePath: "/tmp/proj/.agents/skills/box/SKILL.md" },
        { error: "not found" },
      ),
      {
        event: "result",
        result: {
          status: "SUCCESS",
          response: "done",
          usage: { input_tokens: 5, output_tokens: 2 },
        },
      },
    ]);
    const normalized = normalizeTrace({
      executor: "agy",
      rawText,
      exitCode: 0,
      durationMs: 100,
      skill: "box",
      config: "without_skill",
    });
    expect(normalized.result.skill_usage?.files_read).toEqual([]);
    expect(normalized.result.skill_usage?.unexpected_read).toBe(false);
    expect(normalized.metrics.errors_encountered).toBe(2);
  });

  test("切り詰めヘッダ付きの run_command 終了コード 0 と空の tool_info.error は正常読み取りとして扱う", () => {
    const truncated =
      "The tool's output was truncated due to being too long.\n\nHere is a preview with the middle of the output truncated:\nCommand exited with code 0.\n\nCommand output:\nbody\n";
    const rawText = claudeStream([
      { event: "init", init: {} },
      agyToolDone(
        "run_command",
        { CommandLine: "cat .agents/skills/box/SKILL.md" },
        { output: truncated, error: null },
      ),
      agyToolDone(
        "grep_search",
        { SearchPath: ".agents/skills/box/references/a.md" },
        { output: "hit", error: "" },
      ),
      { event: "result", result: { status: "SUCCESS", response: "ok", usage: {} } },
    ]);
    const normalized = normalizeTrace({
      executor: "agy",
      rawText,
      exitCode: 0,
      durationMs: 50,
      skill: "box",
      config: "with_skill",
    });
    expect(normalized.metrics.errors_encountered).toBe(0);
    expect(normalized.result.skill_usage?.files_read).toEqual([
      ".agents/skills/box/SKILL.md",
      ".agents/skills/box/references/a.md",
    ]);
  });

  test("単一 JSON 出力では tool_calls を省き skill_usage の判定軸を null にする", () => {
    const rawText = `${JSON.stringify({
      conversation_id: "c1",
      status: "SUCCESS",
      response: "single json",
      num_turns: 1,
      usage: { input_tokens: 10, output_tokens: 5, cache_read_tokens: 2, thinking_tokens: 1 },
    })}\n`;
    const normalized = normalizeTrace({
      executor: "agy",
      rawText,
      exitCode: 0,
      durationMs: 100,
      skill: "box",
      config: "with_skill",
    });
    expect(normalized.result.status).toBe("succeeded");
    expect(normalized.metrics.tool_calls).toBeUndefined();
    expect(normalized.result.skill_usage?.read).toBeNull();
  });

  test("status が SUCCESS 以外なら exit 0 でも失敗として扱う", () => {
    const rawText = `${JSON.stringify({ event: "result", result: { status: "ERROR", response: "err" } })}\n`;
    const normalized = normalizeTrace({ executor: "agy", rawText, exitCode: 0, durationMs: 10 });
    expect(normalized.result.status).toBe("failed");
    expect(normalized.normalizationError).toMatch(/fatal error/u);
  });

  test.each([
    ["空のトレース", "", /Agy trace is empty/u],
    ["JSON でない行", "not-json\n", /Agy trace line 1 is not JSON/u],
    [
      "result が無い",
      `${JSON.stringify({ event: "init", init: { cwd: "/tmp" } })}\n`,
      /no result event/u,
    ],
  ])("%s で例外を投げる", (_label, rawText, pattern) => {
    expect(() => parseAgyTrace(rawText)).toThrow(pattern);
  });
});
