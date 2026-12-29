// claude-execution-failure.ts（Claude Code の実行記録から失敗理由の語彙を取り出す）のテスト。
//
// | 軸 | 値 |
// | --- | --- |
// | 入力のファイル | 正常 / 無い / 空パス / JSON でない / 配列でない / result が無い |
// | is_error | true / false / 欠落 / 文字列 "true" |
// | api_error / status | usage_limit_reached + 429 / usage_limit_reached + なし / usage_limit_reached + 500 / 429 + なし / 429 + rate_limit / 429 + rate_limit_error / 429 + 未知の値 / 500 + 未知の値 |
// | 複数の result | 最後が上限（検出）/ 途中が上限で最後が成功（null） |
// | 機密の文字列 | result 本文・未知の api_error に秘密文字列があっても出力しない |
// | CLI | 引数 1 つ（検出・非検出）/ 引数 0・2（exit 2） |
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
  classifyClaudeExecutionFailure,
  classifyClaudeExecutionFailureFile,
  main,
} from "./claude-execution-failure.ts";
import { makeTempDir } from "../lib/testing/test-tmpdir.ts";

describe("classifyClaudeExecutionFailure", () => {
  test.each([
    [
      "is_error=true・429・usage_limit_reached",
      "usage_limit_reached",
      [{ type: "result", is_error: true, api_error_status: 429, api_error: "usage_limit_reached" }],
    ],
    [
      "is_error=true・usage_limit_reached（status なし）",
      "usage_limit_reached",
      [{ type: "result", is_error: true, api_error: "usage_limit_reached" }],
    ],
    [
      "is_error=true・429（api_error なし）",
      "rate_limit",
      [{ type: "result", is_error: true, api_error_status: 429 }],
    ],
    [
      "is_error=true・429・rate_limit_error",
      "rate_limit",
      [{ type: "result", is_error: true, api_error_status: 429, api_error: "rate_limit_error" }],
    ],
    [
      "is_error=true・429・rate_limit",
      "rate_limit",
      [{ type: "result", is_error: true, api_error_status: 429, api_error: "rate_limit" }],
    ],
    [
      "途中が成功で最後の result が上限",
      "usage_limit_reached",
      [
        { type: "assistant", message: { content: "hi" } },
        { type: "result", is_error: false },
        { type: "result", is_error: true, api_error_status: 429, api_error: "usage_limit_reached" },
      ],
    ],
  ])("%s を %s と判定する", (_label, expected, input) => {
    expect(classifyClaudeExecutionFailure(input)).toBe(expected);
  });

  test.each([
    ["配列でない", { type: "result", is_error: true, api_error_status: 429 }],
    ["空の配列", []],
    ["result が無い", [{ type: "assistant" }]],
    [
      "is_error が false",
      [
        {
          type: "result",
          is_error: false,
          api_error_status: 429,
          api_error: "usage_limit_reached",
        },
      ],
    ],
    [
      "is_error が無い",
      [{ type: "result", api_error_status: 429, api_error: "usage_limit_reached" }],
    ],
    [
      "is_error が文字列",
      [
        {
          type: "result",
          is_error: "true",
          api_error_status: 429,
          api_error: "usage_limit_reached",
        },
      ],
    ],
    [
      "usage_limit_reached だが status が 500",
      [{ type: "result", is_error: true, api_error_status: 500, api_error: "usage_limit_reached" }],
    ],
    [
      "429 だが知らない api_error",
      [{ type: "result", is_error: true, api_error_status: 429, api_error: "secret_token_xyz" }],
    ],
    [
      "500 のエラー",
      [{ type: "result", is_error: true, api_error_status: 500, api_error: "internal_error" }],
    ],
    [
      "途中が上限だが最後の result はエラーでない",
      [
        { type: "result", is_error: true, api_error_status: 429, api_error: "usage_limit_reached" },
        { type: "result", is_error: false },
      ],
    ],
  ])("%s は null を返す", (_label, input) => {
    expect(classifyClaudeExecutionFailure(input)).toBeNull();
  });
});

describe("classifyClaudeExecutionFailureFile と CLI", () => {
  test("ファイルが無い・空パス・JSON でないときは null を返す", () => {
    const dir = makeTempDir("claude-exec-fail-");
    const broken = join(dir, "broken.json");
    writeFileSync(broken, "{not json");
    expect(classifyClaudeExecutionFailureFile("")).toBeNull();
    expect(classifyClaudeExecutionFailureFile(join(dir, "missing.json"))).toBeNull();
    expect(classifyClaudeExecutionFailureFile(broken)).toBeNull();
  });

  test("CLI は決まった語彙だけを出力し、result 本文や未知の文字列を出さない", () => {
    const dir = makeTempDir("claude-exec-fail-cli-");
    const limitFile = join(dir, "limit.json");
    writeFileSync(
      limitFile,
      JSON.stringify([
        {
          type: "result",
          is_error: true,
          api_error_status: 429,
          api_error: "usage_limit_reached",
          result: "SECRET_INTERNAL_DETAIL",
        },
      ]),
    );
    const unknownFile = join(dir, "unknown.json");
    writeFileSync(
      unknownFile,
      JSON.stringify([
        {
          type: "result",
          is_error: true,
          api_error_status: 429,
          api_error: "SECRET_ERROR_NAME",
          result: "SECRET_BODY",
        },
      ]),
    );

    const out: string[] = [];
    const origLog = console.log;
    console.log = (line: string) => out.push(line);
    try {
      expect(main([limitFile])).toBe(0);
      expect(main([unknownFile])).toBe(0);
      expect(main([join(dir, "none.json")])).toBe(0);
    } finally {
      console.log = origLog;
    }
    expect(out).toEqual(["usage_limit_reached"]);
    expect(out.join("\n")).not.toContain("SECRET");
  });

  test("引数の数が 1 でなければ exit 2", () => {
    const origErr = console.error;
    console.error = () => {};
    try {
      expect(main([])).toBe(2);
      expect(main(["a", "b"])).toBe(2);
    } finally {
      console.error = origErr;
    }
  });
});
