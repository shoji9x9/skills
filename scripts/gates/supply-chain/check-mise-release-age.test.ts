// check-mise-release-age の判定を、mise と gh の偽物で確かめる。
// 期待値は Issue #1235 の仕様から決める。範囲で書いたツールは、公開の時刻から minimum_release_age の期間がたっていなければ失敗する。
// 公開の時刻が日付だけ（0 時ちょうど）なら、GitHub Release の公開時刻で数え直す。
//
// 挙げた入力の状態は次のとおりである。
// - 宣言は、範囲（node = "26"）・厳密なバージョン（pnpm = "12.25.1"）・解決できていない範囲・範囲のツールが 0 件の 4 つ。
// - 公開の時刻は、時刻あり（期間の前・ちょうど・後）・日付だけ・無い・文字列でない・読めない値の 5 つ。
// - 日付だけのときの取得先は、一覧にある（期間の前・後）、一覧に無い、返した値を読めない、の 3 つ。
// - ls-remote の出力は、配列、配列でない、バージョンの行が無い、の 3 つ。
// - 期間は、7d・36h・90m・30s と、単位の無い値・空・語で書いた値。
import { expect, test } from "vitest";
import { spawnSync } from "node:child_process";
import { chmodSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkMiseReleaseAge, parseAge, type Sources } from "./check-mise-release-age.ts";
import { makeTempDir } from "../../lib/testing/test-tmpdir.ts";
import { REPO_ROOT } from "../../lib/testing/repo-file.ts";
import { CHILD_TIMEOUT_MS } from "../../lib/testing/child-timeout.ts";

const NOW = new Date("2026-12-07T03:00:00Z");

/** mise.toml を置いたリポジトリと、その宣言を返す mise ls の偽物。tools は [名前, 宣言, 解決したバージョン]。 */
function repo(tools: [string, string, string][]) {
  const root = makeTempDir("mise-release-age-");
  writeFileSync(join(root, "mise.toml"), "[tools]\n");
  const listed = Object.fromEntries(
    tools.map(([name, requested, version]) => [
      name,
      [
        {
          version,
          requested_version: requested,
          source: { type: "mise.toml", path: join(root, "mise.toml") },
        },
      ],
    ]),
  );
  return { root, miseList: () => JSON.stringify(listed) };
}

/** 偽物の情報源。remote はツールごとの ls-remote の出力、releases は `repo@tag` ごとの公開時刻。 */
function sources(
  miseList: () => string,
  remote: Record<string, unknown>,
  { releases = {}, age = "7d" }: { releases?: Record<string, string>; age?: string } = {},
): Sources & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    miseList,
    minimumReleaseAge: () => age,
    listRemote: (tool) => {
      asked.push(tool);
      if (!(tool in remote)) throw new Error(`偽物に ${tool} が無い`);
      return JSON.stringify(remote[tool]);
    },
    releasePublishedAt: (r, tag) => {
      const v = releases[`${r}@${tag}`];
      if (v === undefined) throw new Error(`偽物に ${r}@${tag} が無い`);
      return `${v}\n`;
    },
  };
}

const shfmt = (created_at: unknown) => ({ shfmt: [{ version: "3.14.1", created_at }] });

test.each([
  ["期間より前の公開は通る", "2026-11-29T22:40:44.0Z", 0],
  ["期間ちょうどの公開は通る", "2026-11-30T03:00:00.0Z", 0],
  ["期間より後の公開は失敗する", "2026-11-30T03:00:01.0Z", 1],
])("時刻のある公開: %s", (_name, created, failures) => {
  const { root, miseList } = repo([["shfmt", "3", "3.14.1"]]);
  const result = checkMiseReleaseAge(root, sources(miseList, shfmt(created)), NOW);
  expect(result.checked).toBe(1);
  expect(result.failures).toHaveLength(failures);
});

test("日付だけの node は GitHub Release の公開時刻で数え、7 日たっていなければ失敗する", () => {
  // nodejs.org の日付（11-30 の 0 時）なら 7 日たっているが、実際の公開は 23:07 で 7 日に満たない。
  const { root, miseList } = repo([["node", "26", "26.14.0"]]);
  const src = sources(
    miseList,
    { node: [{ version: "26.14.0", created_at: "2026-11-30T00:00:00.0Z" }] },
    { releases: { "nodejs/node@v26.14.0": "2026-11-30T23:07:33Z" } },
  );
  const result = checkMiseReleaseAge(root, src, NOW);
  expect(result.failures).toEqual([
    "node 26.14.0: 公開は 2026-11-30T23:07:33.000Z。2026-12-07T23:07:33.000Z まで採れない",
  ]);
});

test("日付だけの node も、GitHub Release の公開から 7 日たっていれば通る", () => {
  const { root, miseList } = repo([["node", "26", "26.13.1"]]);
  const src = sources(
    miseList,
    { node: [{ version: "26.13.1", created_at: "2026-11-10T00:00:00Z" }] },
    { releases: { "nodejs/node@v26.13.1": "2026-11-10T18:00:00Z" } },
  );
  expect(checkMiseReleaseAge(root, src, NOW).failures).toEqual([]);
});

test("厳密なバージョンで書いたツールは、公開の時刻を問い合わせずに外す", () => {
  const { root, miseList } = repo([
    ["pnpm", "12.25.1", "12.25.1"],
    ["shfmt", "3", "3.14.1"],
  ]);
  const src = sources(miseList, shfmt("2026-09-06T15:02:21.0Z"));
  const result = checkMiseReleaseAge(root, src, NOW);
  expect(result.checked).toBe(1);
  expect(src.asked).toEqual(["shfmt"]);
});

const SHFMT: [string, string, string][] = [["shfmt", "3", "3.14.1"]];
test.each([
  {
    name: "範囲の宣言を mise.lock のバージョンに解決できていない",
    tools: [["node", "26", "26"]],
    remote: {},
    error: /解決できていない/,
  },
  {
    name: "範囲で書いたツールが 0 件",
    tools: [["pnpm", "12.25.1", "12.25.1"]],
    remote: {},
    error: /1 件も無い/,
  },
  {
    name: "ls-remote の出力が配列でない",
    tools: SHFMT,
    remote: { shfmt: {} },
    error: /配列でない/,
  },
  {
    name: "ls-remote の行に created_at が無い",
    tools: SHFMT,
    remote: shfmt(undefined),
    error: /公開の時刻が無い/,
  },
  {
    name: "ls-remote の created_at が文字列でない",
    tools: SHFMT,
    remote: { shfmt: [{ version: "3.14.1", created_at: 1 }] },
    error: /公開の時刻が無い/,
  },
  {
    name: "ls-remote にそのバージョンの行が無い",
    tools: SHFMT,
    remote: { shfmt: [{ version: "3.14.0", created_at: "2026-01-01T00:00:01Z" }] },
    error: /公開の時刻が無い/,
  },
  { name: "created_at を読めない", tools: SHFMT, remote: shfmt("昨日"), error: /読めない/ },
  {
    name: "日付だけで、時刻を取得する先が一覧に無い",
    tools: SHFMT,
    remote: shfmt("2026-09-06T00:00:00.0Z"),
    error: /DATE_ONLY_SOURCES に無い/,
  },
] satisfies {
  name: string;
  tools: [string, string, string][];
  remote: Record<string, unknown>;
  error: RegExp;
}[])("判定できないときは例外にする: $name", ({ tools, remote, error }) => {
  const { root, miseList } = repo(tools);
  expect(() => checkMiseReleaseAge(root, sources(miseList, remote), NOW)).toThrow(error);
});

test("日付だけの node で、GitHub Release の公開時刻を読めなければ例外にする", () => {
  const { root, miseList } = repo([["node", "26", "26.14.0"]]);
  const src = sources(
    miseList,
    { node: [{ version: "26.14.0", created_at: "2026-11-30T00:00:00.0Z" }] },
    { releases: { "nodejs/node@v26.14.0": "null" } },
  );
  expect(() => checkMiseReleaseAge(root, src, NOW)).toThrow(
    /nodejs\/node の v26.14.0 の公開の時刻/,
  );
});

test.each([
  ["7d", 7 * 86_400_000],
  ["36h", 36 * 3_600_000],
  ["90m", 90 * 60_000],
  ["30s", 30_000],
  [" 7d\n", 7 * 86_400_000],
])("期間 %j を読む", (age, ms) => {
  expect(parseAge(age)).toBe(ms);
});

test.each(["7", "", "7 days", "1w", "-1d"])("期間 %j は読めないので例外にする", (age) => {
  expect(() => parseAge(age)).toThrow(/読めない/);
});

test("期間を読めなければ、ツールを問い合わせる前に例外にする", () => {
  const { root, miseList } = repo([["shfmt", "3", "3.14.1"]]);
  const src = sources(miseList, shfmt("2026-09-06T15:02:21.0Z"), { age: "1w" });
  expect(() => checkMiseReleaseAge(root, src, NOW)).toThrow(/minimum_release_age/);
  expect(src.asked).toEqual([]);
});

// CLI: mise と gh の偽物を PATH の先頭に置いて起動する。偽物は STUB_DIR のファイルを返す。
const script = join(REPO_ROOT, "scripts/gates/supply-chain/check-mise-release-age.ts");
const MISE_STUB = `#!/bin/sh
[ -n "$STUB_FAIL" ] && { echo "stub failure" >&2; exit 1; }
case "$1" in
  ls) cat "$STUB_DIR/ls.json" ;;
  settings) echo 7d ;;
  ls-remote) cat "$STUB_DIR/remote-$5.json" ;;
  *) exit 64 ;;
esac
`;
const GH_STUB = `#!/bin/sh
cat "$STUB_DIR/release.txt"
`;

function runCli(node: { created_at: string; published_at: string }, fail = false) {
  const dir = makeTempDir("mise-release-age-cli-");
  for (const [name, body] of [
    ["mise", MISE_STUB],
    ["gh", GH_STUB],
  ]) {
    writeFileSync(join(dir, name), body);
    chmodSync(join(dir, name), 0o755);
  }
  const own = realpathSync(join(REPO_ROOT, "mise.toml"));
  const entry = {
    version: "26.14.0",
    requested_version: "26",
    source: { type: "mise.toml", path: own },
  };
  writeFileSync(join(dir, "ls.json"), JSON.stringify({ node: [entry] }));
  writeFileSync(
    join(dir, "remote-node.json"),
    JSON.stringify([{ version: "26.14.0", created_at: node.created_at }]),
  );
  writeFileSync(join(dir, "release.txt"), `${node.published_at}\n`);
  return spawnSync(process.execPath, [script], {
    encoding: "utf8",
    timeout: CHILD_TIMEOUT_MS,
    env: {
      ...process.env,
      PATH: `${dir}:${process.env.PATH ?? ""}`,
      STUB_DIR: dir,
      ...(fail ? { STUB_FAIL: "1" } : {}),
    },
  });
}

test("CLI: 期間を満たせば exit 0", () => {
  const r = runCli({ created_at: "2020-01-01T00:00:00.0Z", published_at: "2020-01-01T12:00:00Z" });
  expect(r.stderr).toBe("");
  expect(r.stdout).toContain("mise-release-age: OK（1 件）");
  expect(r.status).toBe(0);
});

test("CLI: 期間を満たさなければ、採れる時刻を添えて exit 1", () => {
  const future = new Date(Date.now() + 86_400_000).toISOString();
  const r = runCli({ created_at: "2020-01-01T00:00:00.0Z", published_at: future });
  expect(r.stderr).toContain("node 26.14.0: 公開は");
  expect(r.stderr).toContain("Fix:");
  expect(r.status).toBe(1);
});

test("CLI: mise が失敗したら、判定できないとして exit 2", () => {
  const r = runCli(
    { created_at: "2020-01-01T00:00:00.0Z", published_at: "2020-01-01T12:00:00Z" },
    true,
  );
  expect(r.stderr).toContain("mise-release-age: チェックできない");
  expect(r.stderr).toContain("stub failure");
  expect(r.status).toBe(2);
});
