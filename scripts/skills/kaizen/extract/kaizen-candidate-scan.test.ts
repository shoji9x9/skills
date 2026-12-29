import { afterEach, describe, expect, test } from "vitest";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  agyCompaction,
  agyEdit,
  agyWrite,
  agyPlanner,
  agyRecord,
  agySystemMessage,
  agyToolResult,
  agyUserInput,
} from "./agy-transcript-helpers.ts";
import {
  claudeAssistant,
  claudeEdit,
  claudeUser,
  fingerprintOf,
  fixturesDir,
  pathWith,
  realCommand,
  scan,
  transcript,
  workdir,
  workdirs,
} from "./kaizen-candidate-scan-helpers.ts";

// kaizen-candidate-scan.sh の終了コードの取り決め（スクリプトの冒頭）を、入力の状態ごとに確かめる。
//   exit 0: 候補あり / exit 1: 検証したうえで候補なし / exit 2: 判定できない
// コミット前のチェックは exit 1 だけを「抽出しなくてよい」として扱う。判定できない入力や
// 走査の失敗を exit 1 にすると、未抽出の学びを残したまま commit が通る。
// 走査の結果ごとの候補の判定（注入の形・補助レコードなど）は kaizen-precommit-gate.test.ts が確かめる。

afterEach(() => {
  for (const dir of workdirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("走査を始められない入力は判定できないとして扱う", () => {
  test.each([
    ["transcript を渡さない", () => []],
    ["transcript が存在しない", (dir: string) => [join(dir, "missing.jsonl")]],
  ])("%s なら exit 2", (_name, args) => {
    const res = scan(args(workdir()));
    expect(res.status).toBe(2);
    expect(res.stderr).toContain("transcript is missing or unreadable");
  });

  test("jq が無ければ exit 2（構造を確かめられないまま候補なしと答えない）", () => {
    const dir = workdir();
    const t = transcript(dir, [claudeUser("確認してください")]);
    const res = scan([t, join(dir, "no-checkpoint")], { PATH: pathWith(dir, { jq: null }) });
    expect(res.status).toBe(2);
    expect(res.stderr).toContain("jq is required");
  });

  test.each([
    ["jq が失敗する", "#!/bin/sh\nexit 5\n", "transcript JSONL could not be parsed"],
    [
      "jq が 1 件も記録を出さない",
      "#!/bin/sh\nexit 0\n",
      "no supported Claude Code, Codex or Antigravity CLI records were found",
    ],
  ])("%s なら exit 2", (_name, stub, message) => {
    const dir = workdir();
    const t = transcript(dir, [claudeUser("確認してください")]);
    const res = scan([t, join(dir, "no-checkpoint")], { PATH: pathWith(dir, { jq: stub }) });
    expect(res.status).toBe(2);
    expect(res.stderr).toContain(message);
  });

  // 一時ファイルを作れないときに set -e に任せると exit 1（候補なし）として扱われる。
  test.each([
    ["1 つ目", 1],
    ["2 つ目", 2],
  ])("%s の一時ファイルを作れなければ exit 2", (_name, failAt) => {
    const dir = workdir();
    const t = transcript(dir, [claudeUser("確認してください")]);
    const counter = join(dir, "mktemp-count");
    const stub = [
      "#!/bin/sh",
      `n=$(( $(cat '${counter}' 2>/dev/null || echo 0) + 1 ))`,
      `echo "$n" >'${counter}'`,
      `[ "$n" -ge ${failAt} ] && exit 1`,
      `exec '${realCommand("mktemp")}' "$@"`,
      "",
    ].join("\n");
    const res = scan([t, join(dir, "no-checkpoint")], { PATH: pathWith(dir, { mktemp: stub }) });
    expect(res.status).toBe(2);
    expect(res.stderr).toContain("could not create a temporary file");
    expect(readFileSync(counter, "utf8").trim()).toBe(String(failAt));
  });

  test("checkpoint の位置から transcript を読めなければ exit 2", () => {
    const dir = workdir();
    const t = transcript(dir, [claudeUser("確認してください")]);
    const res = scan([t, join(dir, "no-checkpoint")], {
      PATH: pathWith(dir, { tail: "#!/bin/sh\nexit 1\n" }),
    });
    expect(res.status).toBe(2);
    expect(res.stderr).toContain("could not read the transcript from the checkpoint offset");
  });
});

describe("エージェントの判定", () => {
  test("Claude Code と Codex のレコードが混在すれば exit 2", () => {
    const dir = workdir();
    const lines = ["claude-no-candidate.jsonl", "codex-no-candidate.jsonl"].flatMap((f) =>
      readFileSync(join(fixturesDir, f), "utf8").split("\n").filter(Boolean),
    );
    const res = scan([transcript(dir, lines), join(dir, "no-checkpoint")]);
    expect(res.status).toBe(2);
    expect(res.stderr).toContain("mixes records of more than one agent");
  });

  // 会話を運ばない補助レコードだけでは、どちらのエージェントか決められない。
  const auxOnly = ['{"type":"ai-title","title":"x"}'];

  test("補助レコードだけで checkpoint にもエージェントが無ければ exit 2", () => {
    const dir = workdir();
    const res = scan([transcript(dir, auxOnly), join(dir, "no-checkpoint")]);
    expect(res.status).toBe(2);
    expect(res.stderr).toContain("transcript agent could not be identified");
  });

  test("補助レコードだけでも、checkpoint が記録したエージェントで検証済みゼロにする", () => {
    const dir = workdir();
    const t = transcript(dir, auxOnly);
    const checkpoint = join(dir, "checkpoint");
    writeFileSync(checkpoint, `${t}\n0\nclaude-code\n0\n`);
    const res = scan([t, checkpoint]);
    expect(res.status, res.stderr).toBe(1);
    expect(res.stdout).toMatch(/^kaizen-candidate-scan: agent=claude-code$/m);
  });
});

describe("checkpoint からの差分", () => {
  const initial = [
    claudeUser("README を確認してください"),
    claudeAssistant([{ type: "text", text: "確認しました" }]),
  ];

  function withCheckpoint(lines: string[], record: (t: string, bytes: number) => string) {
    const dir = workdir();
    const t = transcript(dir, initial);
    const bytes = Buffer.byteLength(readFileSync(t));
    if (lines.length > 0) appendFileSync(t, `${lines.join("\n")}\n`);
    const checkpoint = join(dir, "checkpoint");
    writeFileSync(checkpoint, record(t, bytes));
    return scan([t, checkpoint]);
  }

  // 根拠の行番号は transcript の先頭からの行番号で出す。行数を持たない旧形式の checkpoint では
  // 処理済みの部分を数え直して起点にするので、行数を持つ checkpoint と同じ行番号になる。
  test.each([
    ["行数を持つ checkpoint", (t: string, b: number) => `${t}\n${b}\nclaude-code\n2\n`],
    ["行数を持たない旧形式の checkpoint", (t: string, b: number) => `${t}\n${b}\nclaude-code\n`],
  ])("%s でも、根拠の行番号は先頭から数える", (_name, record) => {
    const res = withCheckpoint([claudeUser("違う、やり直してください")], record);
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout).toMatch(/^user correction: transcript line 3$/m);
  });

  test("新しいレコードが無く、checkpoint にエージェントがあれば検証済みゼロ", () => {
    const res = withCheckpoint([], (t, b) => `${t}\n${b}\nclaude-code\n2\n`);
    expect(res.status, res.stderr).toBe(1);
    expect(res.stdout).toMatch(/^kaizen-candidate-scan: agent=claude-code$/m);
    expect(res.stdout).toMatch(/^kaizen-candidate-scan: scanned-lines=2$/m);
  });

  test("新しいレコードが無く、旧形式の checkpoint でエージェントも分からなければ exit 2", () => {
    const res = withCheckpoint([], (t, b) => `${t}\n${b}\n`);
    expect(res.status).toBe(2);
    expect(res.stderr).toContain("the agent is unknown (legacy checkpoint)");
  });

  test("後から空行だけが届いたときは、新しい活動なしとして検証済みゼロにする", () => {
    const res = withCheckpoint([""], (t, b) => `${t}\n${b}\nclaude-code\n2\n`);
    expect(res.status, res.stderr).toBe(1);
    expect(res.stdout).toMatch(/^kaizen-candidate-scan: agent=claude-code$/m);
  });
});

// Claude Code では、worktree へ移った後に同じセッションの transcript が別のディレクトリへ移る。
// session key の付いた処理位置は、パスではなく transcript のファイル名（session id）で照合する。
// key を持たない古い名前の処理位置は、セッションを見分けられないので、パスの一致だけを認める。
describe("処理位置の transcript の照合", () => {
  // 処理済みの範囲に候補（利用者の訂正）を置く。読み直すと exit 0、読み直さなければ exit 1 になる。
  const processed = [
    claudeUser("違う、やり直してください"),
    claudeAssistant([{ type: "text", text: "やり直しました" }]),
  ];

  function scanMoved(opts: {
    checkpointName: string;
    recordedName?: string;
    recordedPath?: (moved: string) => string;
    offsetDelta?: number;
  }) {
    const dir = workdir();
    const before = join(dir, "a");
    const after = join(dir, "b");
    mkdirSync(before);
    mkdirSync(after);
    const name = "0123abcd-session.jsonl";
    const moved = transcript(after, processed);
    renameSync(moved, join(after, name));
    const current = join(after, name);
    const bytes = Buffer.byteLength(readFileSync(current)) + (opts.offsetDelta ?? 0);
    const recorded = opts.recordedPath
      ? opts.recordedPath(current)
      : join(before, opts.recordedName ?? name);
    const checkpoint = join(dir, opts.checkpointName);
    writeFileSync(checkpoint, `${recorded}\n${bytes}\nclaude-code\n2\n`);
    return scan([current, checkpoint]);
  }

  test.each([
    [
      "key 付きで、移る前のパスでもファイル名が同じ",
      1,
      { checkpointName: ".extract-checkpoint.k1" },
    ],
    [
      "key 付きで、同じパス",
      1,
      { checkpointName: ".extract-checkpoint.k1", recordedPath: (c: string) => c },
    ],
    [
      "key 付きで、ファイル名が違う（別のセッション）",
      0,
      { checkpointName: ".extract-checkpoint.k1", recordedName: "other-session.jsonl" },
    ],
    [
      "key 付きで、ファイル名が前方で一致するだけ",
      0,
      { checkpointName: ".extract-checkpoint.k1", recordedName: "0123abcd-session.jsonl.bak" },
    ],
    [
      "key 付きで、1 行目が空",
      0,
      { checkpointName: ".extract-checkpoint.k1", recordedPath: () => "" },
    ],
    [
      "key 付きで、位置がファイルの大きさを超える",
      0,
      { checkpointName: ".extract-checkpoint.k1", offsetDelta: 1 },
    ],
    ["key の無い古い名前で、移る前のパス", 0, { checkpointName: ".extract-checkpoint" }],
    [
      "key の無い古い名前で、名前が key で終わらない",
      0,
      { checkpointName: ".extract-checkpoint." },
    ],
    ["処理位置の名前が別の形", 0, { checkpointName: "checkpoint" }],
    [
      "key の後に別の拡張子が続く制御ファイル",
      0,
      { checkpointName: ".extract-checkpoint.k1.foreign-scan" },
    ],
  ])("%s なら exit %i", (_name, expected, opts) => {
    const res = scanMoved(opts);
    expect(res.status, res.stderr + res.stdout).toBe(expected);
    if (expected === 1) expect(res.stderr).toContain("no new records since checkpoint");
    else expect(res.stdout).toMatch(/^user correction: transcript line 1$/m);
  });
});

// 処理位置の 5 行目は、記録したときの transcript の先頭の指紋（`<バイト数>:<cksum の CRC>`）である（Issue #902）。
// 入力の軸:
//   5 行目     無い（古い処理位置）／一致する／内容が違う／記録したバイト数より短いファイル／形の誤り。
//   ファイル   移った先（パスが違い、ファイル名が同じ）／同じパス（同じファイルなので指紋は比べない）。

describe("処理位置の transcript の指紋の照合", () => {
  const processed = [
    claudeUser("違う、やり直してください"),
    claudeAssistant([{ type: "text", text: "やり直しました" }]),
  ];

  /** 移った先の transcript と、移る前のパスを書いた処理位置を作って走査する。 */
  function scanWith(fifth: (current: string, bytes: number) => string | null, samePath = false) {
    const dir = workdir();
    const before = join(dir, "a");
    const after = join(dir, "b");
    mkdirSync(before);
    mkdirSync(after);
    const name = "0123abcd-session.jsonl";
    const moved = transcript(after, processed);
    const current = join(after, name);
    renameSync(moved, current);
    const bytes = readFileSync(current).length;
    const recorded = samePath ? current : join(before, name);
    const line5 = fifth(current, bytes);
    const checkpoint = join(dir, ".extract-checkpoint.k1");
    writeFileSync(
      checkpoint,
      `${recorded}\n${bytes}\nclaude-code\n2\n${line5 === null ? "" : `${line5}\n`}`,
    );
    return scan([current, checkpoint]);
  }

  test.for<[string, (current: string, bytes: number) => string | null, boolean, number]>([
    ["指紋が一致する（移った先）", (c, b) => fingerprintOf(c, b), false, 1],
    ["指紋が一致する（同じパス）", (c, b) => fingerprintOf(c, b), true, 1],
    ["5 行目が無い古い処理位置（移った先）", () => null, false, 1],
    ["5 行目が空", () => "", false, 1],
    [
      "指紋の CRC が違う（別の内容のファイル）",
      (c, b) => fingerprintOf(c, b).replace(/:\d+$/, ":1"),
      false,
      0,
    ],
    [
      "同じパスなら、指紋の CRC が違っても指紋を比べずに引き継ぐ",
      (c, b) => fingerprintOf(c, b).replace(/:\d+$/, ":1"),
      true,
      1,
    ],
    [
      "指紋のバイト数がファイルより長い",
      (c, b) => `${b + 1}:${fingerprintOf(c, b).split(":")[1]}`,
      false,
      0,
    ],
    ["指紋の形の誤り", () => "abc", false, 0],
    ["指紋のバイト数が無い", (c, b) => `:${fingerprintOf(c, b).split(":")[1]}`, false, 0],
  ])("%s", ([, fifth, samePath, expected]) => {
    const res = scanWith(fifth, samePath);
    expect(res.status, res.stderr + res.stdout).toBe(expected);
    if (expected === 1) expect(res.stderr).toContain("no new records since checkpoint");
    else expect(res.stdout).toMatch(/^user correction: transcript line 1$/m);
  });
});

// 同じパスの編集は 2 回までは正常に起きうる（Edit の一意性の制約）ので、3 回目から候補にする。
describe("同じパスの繰り返しの編集", () => {
  test.for<[string, string[], number, number | null]>([
    ["Claude Code で 3 回", [1, 2, 3].map(() => claudeEdit("/tmp/a.md")), 0, 3],
    ["Claude Code で 2 回", [1, 2].map(() => claudeEdit("/tmp/a.md")), 1, null],
    [
      "Claude Code で別々のパスを 2 回ずつ",
      ["/tmp/a.md", "/tmp/b.md", "/tmp/a.md", "/tmp/b.md"].map(claudeEdit),
      1,
      null,
    ],
  ])("%s", ([, lines, status, line]) => {
    const dir = workdir();
    const res = scan([transcript(dir, lines), join(dir, "no-checkpoint")]);
    expect(res.status, res.stderr).toBe(status);
    if (line === null) expect(res.stdout).not.toContain("repeated edit");
    else expect(res.stdout).toMatch(new RegExp(`^repeated edit: transcript line ${line}$`, "m"));
  });

  test.each([
    ["codex-repeated-edit.jsonl", 0, 4],
    ["codex-two-edits-no-candidate.jsonl", 1, null],
    // `a-b` と `a_b` を同じ名前に正規化すると、2 回ずつの編集が 3 回と数えられる。
    ["codex-colliding-paths-repeated-edit.jsonl", 0, 4],
  ])("Codex: %s", (fixture, status, line) => {
    const dir = workdir();
    const res = scan([join(fixturesDir, fixture), join(dir, "no-checkpoint")]);
    expect(res.status, res.stderr).toBe(status);
    expect(res.stdout).toMatch(/^kaizen-candidate-scan: agent=codex$/m);
    if (line === null) expect(res.stdout).not.toContain("repeated edit");
    else {
      const evidence = res.stdout.split("\n").filter((l) => l.startsWith("repeated edit:"));
      expect(evidence).toStrictEqual([`repeated edit: transcript line ${line}`]);
    }
  });
});

test("根拠は 5 件まで出し、候補の件数は全件を数える", () => {
  const dir = workdir();
  const lines = Array.from({ length: 6 }, (_, i) => claudeUser(`違う、やり直して ${i}`));
  const res = scan([transcript(dir, lines), join(dir, "no-checkpoint")]);
  expect(res.status, res.stderr).toBe(0);
  const evidence = res.stdout.split("\n").filter((l) => l.startsWith("user correction:"));
  expect(evidence).toStrictEqual(
    [1, 2, 3, 4, 5].map((n) => `user correction: transcript line ${n}`),
  );
  expect(res.stdout).toMatch(/^kaizen-candidate-scan: 6 candidate\(s\) found$/m);
});

// Antigravity CLI（agy）の transcript_full.jsonl（Issue #1248）。
// エージェントは環境変数ではなく、レコードの構造（step_index と、文字列の source・type）で見分ける。
// 入力の軸:
//   USER_INPUT        修正語が <USER_REQUEST> の中／<ADDITIONAL_METADATA> の中だけ／囲みが無い本文／本文が文字列でない。
//   GENERIC           status が ERROR／error が空でない／行頭の「Command exited with code <0 以外>.」／
//                     終了コード 0／行の途中の同じ文。
//   PLANNER_RESPONSE  edit_file・write_file の同じ Path が 3 回／2 回、ほかの名前のツール。
//   ほかの type       SYSTEM_MESSAGE と ERROR_MESSAGE（修正語や error を含んでも候補にしない）／知らない type で本文あり・本文なし。
//   CHECKPOINT        要約の引用だけに修正語がある／後に利用者の修正の指示が続く。
describe("Antigravity CLI の transcript", () => {
  const userTask = agyUserInput("README の表を整えてください");
  const readCall = agyPlanner(null, [{ name: "read_file", args: { Path: "/w/README.md" } }]);
  const commandOk = agyToolResult("Command exited with code 0.\n\nCommand output:\nok");
  const done = agyPlanner("整えました。");
  const apiRetry = agyRecord("ERROR_MESSAGE", "SYSTEM", {
    error: "API error (attempt 1): transport error (Unavailable, HTTP 503)",
  });

  function scanAgy(lines: string[]) {
    const dir = workdir();
    return scan([transcript(dir, lines), join(dir, "no-checkpoint")]);
  }

  test("候補の無い会話は、agent=agy の検証済みゼロにする", () => {
    const res = scanAgy([
      userTask,
      readCall,
      commandOk,
      apiRetry,
      agySystemMessage("Stop hook blocked termination: 違う形式で書き直してください"),
      done,
    ]);
    expect(res.status, res.stderr).toBe(1);
    expect(res.stdout).toMatch(/^kaizen-candidate-scan: agent=agy$/m);
    expect(res.stdout).toMatch(/^kaizen-candidate-scan: scanned-lines=6$/m);
  });

  test.for<[string, number, string]>([
    [
      "run_command が 0 以外で終わった（status は DONE のまま）",
      0,
      agyToolResult("Command exited with code 2.\n\nCommand output:\nls: cannot access"),
    ],
    [
      "status が ERROR",
      0,
      agyToolResult("Encountered error in step execution", {
        status: "ERROR",
        error: "tool call denied by pre-tool hook",
      }),
    ],
    [
      "status が ERROR で error が無い",
      0,
      agyToolResult("Encountered error in step execution", { status: "ERROR" }),
    ],
    [
      "status が DONE で error が空でない",
      0,
      agyToolResult("Encountered error in step execution", { error: "permission check failed" }),
    ],
    ["終了コードが 0", 1, commandOk],
    [
      "終了コードの文が行の途中にある（コマンドの出力の一部）",
      1,
      agyToolResult(
        "Command exited with code 0.\n\nCommand output:\necho Command exited with code 2.",
      ),
    ],
    [
      "終了コードの文が行の途中にある（Command output: の無いツールの結果）",
      1,
      agyRecord("GENERIC", "MODEL", {
        content: "File: /w/log.txt\n1: echo Command exited with code 2.",
      }),
    ],
    [
      "終了コードの文がコマンドの出力の行頭にある",
      1,
      agyToolResult("Command exited with code 0.\n\nCommand output:\nCommand exited with code 2."),
    ],
    ["error が空の文字列", 1, agyToolResult("Command exited with code 0.", { error: "" })],
  ])("ツールの結果: %s なら exit %i", ([, expected, result]) => {
    const res = scanAgy([userTask, readCall, result, done]);
    expect(res.status, res.stderr).toBe(expected);
    expect(res.stdout).toMatch(/^kaizen-candidate-scan: agent=agy$/m);
    if (expected === 0) expect(res.stdout).toMatch(/^tool error: transcript line 3$/m);
    else expect(res.stdout).not.toContain("tool error");
  });

  test.for<[string, number, string]>([
    ["修正語が <USER_REQUEST> の中にある", 0, agyUserInput("違う、やり直してください")],
    [
      "修正語が <ADDITIONAL_METADATA> の中だけにある",
      1,
      agyUserInput("続けてください", "The user said earlier: 違う、やり直して"),
    ],
    [
      "囲みの無い本文に修正語がある",
      0,
      agyRecord("USER_INPUT", "USER_EXPLICIT", { content: "違う、やり直してください" }),
    ],
    [
      "<USER_REQUEST> を閉じる印が無く、修正語がその後にある",
      0,
      agyRecord("USER_INPUT", "USER_EXPLICIT", {
        content: "<USER_REQUEST>\n違う、やり直してください",
      }),
    ],
    ["SYSTEM_MESSAGE だけに修正語がある", 1, agySystemMessage("違う、やり直してください")],
    ["CHECKPOINT の要約の引用だけに修正語がある", 1, agyCompaction("違う、やり直してください")],
  ])("利用者の指示: %s なら exit %i", ([, expected, record]) => {
    const res = scanAgy([userTask, done, record, done]);
    expect(res.status, res.stderr).toBe(expected);
    expect(res.stdout).toMatch(/^kaizen-candidate-scan: agent=agy$/m);
    if (expected === 0) expect(res.stdout).toMatch(/^user correction: transcript line 3$/m);
    else expect(res.stdout).not.toContain("user correction");
  });

  test("CHECKPOINT の後に利用者の修正の指示があれば、その指示だけを候補にする", () => {
    const res = scanAgy([
      userTask,
      done,
      agyCompaction("違う、やり直してください"),
      agyUserInput("見出しではなく表を直してください"),
      done,
    ]);
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout).toMatch(/^kaizen-candidate-scan: agent=agy$/m);
    expect(res.stdout).toMatch(/^user correction: transcript line 4$/m);
    expect(res.stdout).toMatch(/^kaizen-candidate-scan: 1 candidate\(s\) found$/m);
  });

  test.for<[string, number, string[]]>([
    ["同じ Path を 3 回編集", 0, [1, 2, 3].map(() => agyEdit("/w/a.md"))],
    ["同じ Path を 2 回編集", 1, [1, 2].map(() => agyEdit("/w/a.md"))],
    ["write_file で同じ Path を 3 回書く", 0, [1, 2, 3].map(() => agyWrite("/w/a.md"))],
    [
      "edit_file と write_file で同じ Path を合わせて 3 回",
      0,
      [agyEdit("/w/a.md"), agyWrite("/w/a.md"), agyEdit("/w/a.md")],
    ],
    [
      "read_file で同じ Path を 3 回読む",
      1,
      [1, 2, 3].map(() => agyPlanner(null, [{ name: "read_file", args: { Path: "/w/a.md" } }])),
    ],
  ])("編集: %s なら exit %i", ([, expected, edits]) => {
    const res = scanAgy([userTask, ...edits, done]);
    expect(res.status, res.stderr).toBe(expected);
    expect(res.stdout).toMatch(/^kaizen-candidate-scan: agent=agy$/m);
    if (expected === 0) expect(res.stdout).toMatch(/^repeated edit: transcript line 4$/m);
    else expect(res.stdout).not.toContain("repeated edit");
  });

  test.for<[string, number, string]>([
    ["知らない type が本文を持つ", 2, agyRecord("NEW_KIND", "MODEL", { content: "x" })],
    ["知らない type が error を持つ", 2, agyRecord("NEW_KIND", "SYSTEM", { error: "x" })],
    ["知らない type が本文を持たない", 1, agyRecord("NEW_KIND", "SYSTEM")],
    [
      "USER_INPUT の本文が文字列でない",
      2,
      agyRecord("USER_INPUT", "USER_EXPLICIT", { content: ["違う"] }),
    ],
  ])("%s なら exit %i", ([, expected, record]) => {
    const res = scanAgy([userTask, record, done]);
    expect(res.status, res.stderr).toBe(expected);
    if (expected === 2)
      expect(res.stderr).toContain("unsupported or malformed record (first at transcript line 2)");
  });

  test.each([
    ["Claude Code", "claude-no-candidate.jsonl"],
    ["Codex", "codex-no-candidate.jsonl"],
  ])("%s のレコードと混在すれば exit 2", (_name, fixture) => {
    const other = readFileSync(join(fixturesDir, fixture), "utf8").split("\n").filter(Boolean);
    const res = scanAgy([userTask, done, ...other]);
    expect(res.status).toBe(2);
    expect(res.stderr).toContain("mixes records of more than one agent");
  });

  test("新しいレコードが無く、checkpoint の 3 行目が agy なら検証済みゼロ", () => {
    const dir = workdir();
    const t = transcript(dir, [userTask, done]);
    const checkpoint = join(dir, ".extract-checkpoint.conv-1");
    writeFileSync(checkpoint, `${t}\n${Buffer.byteLength(readFileSync(t))}\nagy\n2\n`);
    const res = scan([t, checkpoint]);
    expect(res.status, res.stderr).toBe(1);
    expect(res.stdout).toMatch(/^kaizen-candidate-scan: agent=agy$/m);
    expect(res.stderr).toContain("no new records since checkpoint");
  });
});

describe("編集先パスの改行による N レコード偽造の防御", () => {
  test.for<[string, (path: string) => string]>([
    [
      "Claude Code の Edit",
      (p) =>
        JSON.stringify({
          type: "assistant",
          message: { content: [{ type: "tool_use", name: "Edit", input: { file_path: p } }] },
        }),
    ],
    ["Antigravity CLI の edit_file", (p) => agyEdit(p)],
    [
      "Codex の FileChange",
      (p) =>
        JSON.stringify({
          type: "event_msg",
          payload: {
            type: "item_completed",
            item: { type: "FileChange", changes: { [p]: { type: "update" } } },
          },
        }),
    ],
  ])("%s で改行と N レコードを含むパスを評価せず 1 行のパスとして扱う", ([, makeRec]) => {
    const dir = workdir();
    const marker = join(dir, "forged.marker");
    const forgedPath = `a.txt\nN\tbase_line[$(touch ${marker})]`;
    const t = transcript(dir, [makeRec(forgedPath)]);
    const res = scan([t, join(dir, "no-checkpoint")]);
    expect(res.status, res.stderr).toBe(1);
    expect(existsSync(marker)).toBe(false);

    // 同じパスを 3 回編集すると repeated edit として検出される
    const t3 = transcript(dir, [makeRec(forgedPath), makeRec(forgedPath), makeRec(forgedPath)]);
    const res3 = scan([t3, join(dir, "no-checkpoint")]);
    expect(res3.status, res3.stderr).toBe(0);
    expect(res3.stdout).toContain("repeated edit: transcript line 3");
    expect(existsSync(marker)).toBe(false);
  });
});
