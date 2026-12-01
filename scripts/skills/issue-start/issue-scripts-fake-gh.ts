// issue-start に同梱するシェルのスクリプト（scripts/*.sh）のテストが使う、偽の gh と起動の補助。
//
// 偽の gh は、引数から応答のファイルを選び、引数の --jq を本物の jq に渡して、gh と同じ出力（文字列はそのまま）を作る。
// 応答のファイルは、テストが一時ディレクトリに置く。<名前>.fail があれば、その呼び出しは exit 1 で失敗する。
//
// | 呼び出し                                         | 応答のファイル                                     |
// | ------------------------------------------------ | -------------------------------------------------- |
// | gh api user                                      | user.json                                          |
// | gh api ... repos/<o>/<r>/issues/<n>/timeline     | timeline.json                                      |
// | gh api ... repos/<o>/<r>/issues/<n>/comments     | comments-<o>-<r>-<n>.json                          |
// | gh api ... repos/<o>/<r>/issues/<n>              | issue-<o>-<r>-<n>.json                             |
// | gh api graphql（式の語で選ぶ）                    | statuses.json・issue-status.json・set.json・html.json |
// | gh issue view <n> --json assignees               | assignees-<k>.json（k は 1 から数える呼び出しの回数）|
// | gh issue view <n> --json number,...              | issue.json                                         |
// | gh issue edit                                    | edited の印を書く                                  |
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "../../lib/testing/test-tmpdir.ts";
import { CHILD_TIMEOUT_MS } from "../../lib/testing/child-timeout.ts";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

// jq はユーザーのグローバル設定の mise から入ることがある。実体のパスを先に取得し、偽物と同じディレクトリにリンクを置く。
const JQ = spawnSync("bash", ["-c", "mise which jq 2>/dev/null || command -v jq"], {
  cwd: repoRoot,
  encoding: "utf8",
  timeout: CHILD_TIMEOUT_MS,
}).stdout.trim();

const FAKE_GH = `#!/usr/bin/env bash
set -u
dir="$FAKE_GH_DIR"
printf '%s\\n' "$*" >>"$dir/calls.log"
jq_expr=""
query=""
endpoint=""
args=("$@")
for ((i = 0; i < \${#args[@]}; i++)); do
  case "\${args[i]}" in
  --jq) jq_expr="\${args[i + 1]}" ;;
  query=*) query="\${args[i]}" ;;
  repos/*) endpoint="\${args[i]}" ;;
  esac
done
respond() {
  [ -f "$dir/$1.fail" ] && { echo "fake gh: $1 は失敗する" >&2; exit 1; }
  [ -f "$dir/$1.json" ] || { echo "fake gh: 応答が無い: $1" >&2; exit 3; }
  if [ -n "$jq_expr" ]; then jq -r "$jq_expr" "$dir/$1.json"; else cat "$dir/$1.json"; fi
}
if [ "$1" = api ] && [ "$2" = user ]; then
  respond user
elif [ "$1" = api ] && [ "$2" = graphql ]; then
  case "$query" in
  *planningStatuses*) respond statuses ;;
  *setIssueStatus*) printf '%s\\n' "$*" >>"$dir/set.log"; respond set ;;
  *viewerCanSetStatus*) respond issue-status ;;
  *bodyHTML*) respond html ;;
  *) echo "fake gh: 想定していない graphql: $query" >&2; exit 3 ;;
  esac
elif [ "$1" = api ]; then
  case "$endpoint" in
  */timeline) respond timeline ;;
  */comments) e=\${endpoint#repos/}; e=\${e%/comments}; respond "comments-\${e//\\//-}" ;;
  */issues/*) e=\${endpoint#repos/}; respond "issue-\${e//\\//-}" ;;
  *) echo "fake gh: 想定していない api: $*" >&2; exit 3 ;;
  esac
elif [ "$1" = issue ] && [ "$2" = view ]; then
  case "$*" in
  *"--json assignees"*)
    n=$(($(cat "$dir/views" 2>/dev/null || echo 0) + 1))
    echo "$n" >"$dir/views"
    f="assignees-$n"
    [ -f "$dir/$f.json" ] || [ -f "$dir/$f.fail" ] || f="assignees-1"
    respond "$f"
    ;;
  *) respond issue ;;
  esac
elif [ "$1" = issue ] && [ "$2" = edit ]; then
  [ -f "$dir/edit.fail" ] && { echo "HTTP 403" >&2; exit 1; }
  echo "$*" >>"$dir/edited"
else
  echo "fake gh: 想定していない呼び出し: $*" >&2
  exit 3
fi
`;

// 偽の gh を置いた一時ディレクトリを作り、応答のファイル（名前 → JSON の値）を書く。fail に挙げた名前は失敗させる
export function setupFakeGh(
  prefix: string,
  responses: Record<string, unknown>,
  fail: string[] = [],
) {
  const dir = makeTempDir(prefix);
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "gh"), FAKE_GH);
  chmodSync(join(bin, "gh"), 0o755);
  if (JQ) symlinkSync(JQ, join(bin, "jq"));
  for (const [name, value] of Object.entries(responses)) {
    writeFileSync(join(dir, `${name}.json`), JSON.stringify(value));
  }
  for (const name of fail) writeFileSync(join(dir, `${name}.fail`), "");
  return dir;
}

// 同梱のスクリプト（原本の skills/issue-start/scripts/<name>）を、偽の gh を PATH の先頭に置いて dir で起動する
export function runScript(name: string, dir: string, args: string[]) {
  return runScriptAt({ name, dir, args, cwd: dir });
}

// runScript と同じだが、cwd を dir と別に決める（git のリポジトリの中で起動するとき）
export function runScriptAt({
  name,
  dir,
  args,
  cwd,
}: {
  name: string;
  dir: string;
  args: string[];
  cwd: string;
}) {
  const r = spawnSync("bash", [join(repoRoot, "skills/issue-start/scripts", name), ...args], {
    encoding: "utf8",
    cwd,
    timeout: CHILD_TIMEOUT_MS,
    env: {
      PATH: `${join(dir, "bin")}:${process.env.PATH}`,
      HOME: dir,
      FAKE_GH_DIR: dir,
      GIT_CONFIG_NOSYSTEM: "1",
    },
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}
