// PR の CI の必須チェック `Mutation proof (PR)`（ci.yml の集約ジョブ）が、測るべき変異を測らないまま成功しないこと（Issue #1321）。
// シャードを起動しない場合（スキップ）を成功として扱うので、その条件を広げる誤りは、CI が成功のまま変異を測らなくなる形で現れる。
//
// | 計画の結果                 | shards                | シャードの結果               | 期待 |
// | -------------------------- | --------------------- | ---------------------------- | ---- |
// | success                    | []                    | skipped                      | 成功 |
// | success                    | 1 件以上              | success                      | 成功 |
// | success                    | 1 件以上              | failure・cancelled・skipped  | 失敗 |
// | success                    | 空文字（出力が無い）  | skipped                      | 失敗 |
// | success                    | []                    | failure・cancelled           | 失敗 |
// | failure・cancelled・skipped | 何でも                | 何でも                       | 失敗 |
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { CHILD_TIMEOUT_MS } from "../lib/testing/child-timeout.ts";
import { REPO_ROOT } from "../lib/testing/repo-file.ts";
import { loadYamlAs } from "../lib/text/yaml-as.ts";

type Job = {
  name?: string;
  if?: string;
  needs?: string[];
  steps?: { env?: Record<string, string>; run?: string }[];
};
const { jobs } = loadYamlAs<{ jobs: Record<string, Job | undefined> }>(
  readFileSync(join(REPO_ROOT, ".github/workflows/ci.yml"), "utf8"),
);
const gate = jobs["mutation-proof"];
const step = gate?.steps?.[0];

function runGate(plan: string, shards: string, result: string) {
  // GitHub Actions の `shell: bash` と同じ起動のしかた。
  const res = spawnSync(
    "bash",
    ["--noprofile", "--norc", "-eo", "pipefail", "-c", step?.run ?? "exit 99"],
    {
      env: { PATH: process.env.PATH, PLAN_RESULT: plan, SHARDS: shards, RESULT: result },
      encoding: "utf8",
      timeout: CHILD_TIMEOUT_MS,
    },
  );
  return res.status;
}

describe("PR の CI の Mutation proof (PR)", () => {
  test("必須チェックの名前を保ち、前のジョブが失敗しても実行し、両方のジョブの結果を読む", () => {
    expect(gate?.name).toBe("Mutation proof (PR)");
    expect(gate?.if).toContain("always()");
    expect(gate?.needs).toEqual(["mutation-proof-plan", "mutation-proof-shard"]);
    expect(step?.env).toEqual({
      PLAN_RESULT: "${{ needs.mutation-proof-plan.result }}",
      SHARDS: "${{ needs.mutation-proof-plan.outputs.shards }}",
      RESULT: "${{ needs.mutation-proof-shard.result }}",
    });
  });

  test.each([
    ["success", "[]", "skipped"],
    ["success", "[1]", "success"],
    ["success", "[1,2]", "success"],
  ])("計画 %s・shards %s・シャード %s なら成功", (plan, shards, result) => {
    expect(runGate(plan, shards, result)).toBe(0);
  });

  test.each([
    ["success", "[1]", "failure"],
    ["success", "[1]", "cancelled"],
    ["success", "[1]", "skipped"],
    ["success", "", "skipped"],
    ["success", "[]", "failure"],
    ["success", "[]", "cancelled"],
    ["failure", "", "skipped"],
    ["failure", "[]", "skipped"],
    ["failure", "[1]", "success"],
    ["cancelled", "", "skipped"],
    ["skipped", "", "skipped"],
  ])("計画 %s・shards %s・シャード %s なら失敗", (plan, shards, result) => {
    expect(runGate(plan, shards, result)).toBe(1);
  });
});
