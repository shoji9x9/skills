// mise-audit.ts（mise のツールの advisory の検出）のテスト。
//
// | 軸 | 値 |
// | --- | --- |
// | 起動 | 成功 / 起動できない（error）/ シグナルで止まった（status が null） |
// | 終了コード | 0 / 1 / 0 と 1 以外 |
// | 出力 | JSON / 空（照合の失敗）/ JSON でない / object でない |
// | vulnerabilities | 0 件 / 1 件 / 複数（並び順）/ 配列でない / 要素が object でない / 同じ advisory が 2 回 / 識別子に空白 |
// | advisory の値 | tool・version・id が無い・空 / severity が null・文字列・数値 / fixed が空・複数・配列でない・文字列でない要素 / summary が無い・`|` を含む |
// | 終了コードと件数 | 0 と 0 件 / 1 と 1 件以上 / 0 と 1 件以上 / 1 と 0 件 |
// | unchecked | 0 件 / 1 件以上 / 配列でない / 要素に tool が無い |
// | 前回の本文 | 目印なし / 識別子あり（継続・解消）/ 読めない目印 |
// | CLI の引数 | 正しい / --previous つき / 足りない |
import { describe, expect, test } from "vitest";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  formatBody,
  formatComment,
  main,
  parseAudit,
  previousKeys,
  type Advisory,
  type RunResult,
} from "./mise-audit.ts";
import { makeTempDir } from "../lib/testing/test-tmpdir.ts";
import { CHILD_TIMEOUT_MS } from "../lib/testing/child-timeout.ts";

const PY: Advisory = {
  tool: "python",
  version: "3.15.2",
  id: "CVE-2026-124249",
  severity: null,
  fixed: [],
  summary: "`http.cookiejar` applies expired cookies",
};
const GL: Advisory = {
  tool: "gitleaks",
  version: "8.30.1",
  id: "CVE-2026-124039",
  severity: "HIGH",
  fixed: ["8.30.2", "8.31.0"],
  summary: "report files | world-readable",
};

/** mise audit --json の出力の形（実測した出力と同じキー）。 */
const report = (vulnerabilities: unknown, unchecked: unknown = []) =>
  JSON.stringify({ vulnerabilities, unchecked });
const raw = (a: Advisory) => ({ ...a, aliases: [], url: `https://osv.dev/vulnerability/${a.id}` });
const ran = (status: number | null, stdout: string, stderr = ""): RunResult => ({
  status,
  stdout,
  stderr,
});

describe("mise audit の結果を読む", () => {
  test("終了コード 0 で advisory が 0 件なら、advisory なしとして読む", () => {
    expect(parseAudit(ran(0, report([])))).toEqual({ advisories: [], unchecked: [] });
  });

  test("終了コード 1 で advisory があれば、ツールとバージョンの順に並べて読む", () => {
    const result = parseAudit(ran(1, report([raw(PY), raw(GL)])));
    expect(result.advisories).toEqual([GL, PY]);
  });

  test("照合できなかったツールを読む", () => {
    const unchecked = [{ tool: "ruby", version: "3.3.0" }];
    expect(parseAudit(ran(0, report([], unchecked))).unchecked).toEqual(unchecked);
  });

  // 3 つ目は、その不備を判定した分岐のメッセージ。前の分岐や別の TypeError で落ちても通らないように確かめる。
  test.each<[string, RunResult, string]>([
    ["起動できない", { ...ran(null, ""), error: new Error("spawn mise ENOENT") }, "起動できない"],
    ["シグナルで止まった", ran(null, ""), "null で終わった"],
    ["0 と 1 以外で終わった", ran(2, report([])), "2 で終わった"],
    [
      "照合に失敗して出力が空",
      ran(1, "", "mise ERROR looking up packages on OSV.dev"),
      "JSON でない",
    ],
    ["出力が JSON でない", ran(0, "not json"), "JSON でない"],
    ["出力が object でない", ran(0, "[]"), "object でない"],
    [
      "vulnerabilities が配列でない",
      ran(0, JSON.stringify({ unchecked: [] })),
      "vulnerabilities が配列でない",
    ],
    [
      "unchecked が配列でない",
      ran(0, JSON.stringify({ vulnerabilities: [] })),
      "unchecked が配列でない",
    ],
    ["advisory が object でない", ran(1, report([null])), "vulnerabilities[0] が object でない"],
    [
      "tool が無い",
      ran(1, report([{ ...raw(PY), tool: undefined }])),
      "tool が空でない文字列でない",
    ],
    [
      "version が空",
      ran(1, report([{ ...raw(PY), version: "" }])),
      "version が空でない文字列でない",
    ],
    ["id が無い", ran(1, report([{ ...raw(PY), id: undefined }])), "id が空でない文字列でない"],
    ["severity が数値", ran(1, report([{ ...raw(PY), severity: 7 }])), "severity が"],
    ["fixed が配列でない", ran(1, report([{ ...raw(PY), fixed: "8.30.2" }])), "fixed が"],
    ["fixed に文字列でない要素", ran(1, report([{ ...raw(PY), fixed: [1] }])), "fixed が"],
    ["summary が無い", ran(1, report([{ ...raw(PY), summary: undefined }])), "summary が"],
    [
      "unchecked の要素に tool が無い",
      ran(0, report([], [{ version: "1" }])),
      "unchecked[0] の tool",
    ],
    ["終了コード 0 なのに advisory がある", ran(0, report([raw(PY)])), "食い違う"],
    ["終了コード 1 なのに advisory が無い", ran(1, report([])), "食い違う"],
    ["同じ advisory が 2 回ある", ran(1, report([raw(PY), raw(PY)])), "2 回ある"],
    [
      "識別子の材料に空白がある",
      ran(1, report([{ ...raw(PY), id: "CVE 2026" }])),
      "識別子に空白がある",
    ],
  ])("確かめられないときは例外にする: %s", (_name, result, message) => {
    expect(() => parseAudit(result)).toThrow(message);
  });
});

describe("追跡 Issue の本文とコメント", () => {
  test("advisory の表に、severity・修正版・前回からの状態を書く", () => {
    const body = formatBody({ advisories: [GL, PY], unchecked: [] }, [
      "python@3.15.2 CVE-2026-124249",
    ]);
    expect(body).toContain(
      "| gitleaks | 8.30.1 | [CVE-2026-124039](https://osv.dev/vulnerability/CVE-2026-124039) | HIGH | 8.30.2、8.31.0 | report files \\| world-readable | 新規 |",
    );
    expect(body).toContain(
      "| python | 3.15.2 | [CVE-2026-124249](https://osv.dev/vulnerability/CVE-2026-124249) | 不明 | なし |",
    );
    expect(body).toMatch(/\| 継続 \|$/m);
    expect(body).toContain("照合できなかったツール: なし");
  });

  test("照合できなかったツールと、前回から解消したものを書く", () => {
    const body = formatBody({ advisories: [], unchecked: [{ tool: "ruby", version: "3.3.0" }] }, [
      "python@3.15.1 CVE-2026-1",
    ]);
    expect(body).toContain(
      "照合できなかったツール（advisory の有無を確かめていない）: `ruby@3.3.0`",
    );
    expect(body).toContain("前回から解消したもの: python@3.15.1 CVE-2026-1");
    expect(body).not.toContain("| ツール |");
  });

  test("本文に埋めた識別子を、次の実行が前回の識別子として読む", () => {
    const body = formatBody({ advisories: [GL, PY], unchecked: [] });
    expect(previousKeys(body)).toEqual([
      "gitleaks@8.30.1 CVE-2026-124039",
      "python@3.15.2 CVE-2026-124249",
    ]);
    expect(previousKeys("目印の無い本文")).toEqual([]);
  });

  test("コメントに、新規・継続・解消の件数を書く", () => {
    const comment = formatComment([GL, PY], ["python@3.15.2 CVE-2026-124249", "node@26.1.0 X-1"]);
    expect(comment).toContain("advisory: 2 件（新規 1 件・継続 1 件・前回から解消 1 件）");
  });
});

describe("CLI", () => {
  const paths = () => {
    const dir = makeTempDir("mise-audit-");
    return { dir, out: join(dir, "body.md"), comment: join(dir, "comment.md") };
  };
  const capture = (fn: () => number) => {
    const logs: string[] = [];
    const errors: string[] = [];
    const log = console.log;
    const error = console.error;
    console.log = (...a: unknown[]) => void logs.push(a.join(" "));
    console.error = (...a: unknown[]) => void errors.push(a.join(" "));
    try {
      return { code: fn(), logs, errors };
    } finally {
      console.log = log;
      console.error = error;
    }
  };

  test("advisory の件数を最後の行に出し、照合できなかったツールを警告に出す", () => {
    const { out, comment } = paths();
    const run = () => ran(1, report([raw(PY)], [{ tool: "ruby", version: "3.3.0" }]));
    const r = capture(() => main(["--out", out, "--comment-out", comment], run));
    expect(r.code, r.errors.join("\n")).toBe(0);
    expect(r.logs.at(-1)).toBe("due=1");
    expect(r.logs).toContain(
      "::warning::mise audit が照合できなかったツール（advisory の有無を確かめていない）: ruby@3.3.0",
    );
    expect(readFileSync(out, "utf8")).toContain("CVE-2026-124249");
    expect(readFileSync(comment, "utf8")).toContain("新規 1 件");
  });

  test("advisory が無く、照合できなかったツールも無ければ、due=0 だけを出す", () => {
    const { out, comment } = paths();
    const r = capture(() =>
      main(["--out", out, "--comment-out", comment], () => ran(0, report([]))),
    );
    expect(r.code).toBe(0);
    expect(r.logs).toEqual(["due=0"]);
  });

  test("前回の本文を渡すと、前回との差分を書く", () => {
    const { dir, out, comment } = paths();
    const previous = join(dir, "previous.md");
    writeFileSync(previous, formatBody({ advisories: [PY], unchecked: [] }));
    const run = () => ran(1, report([raw(PY)]));
    const r = capture(() =>
      main(["--out", out, "--comment-out", comment, "--previous", previous], run),
    );
    expect(r.code, r.errors.join("\n")).toBe(0);
    expect(readFileSync(comment, "utf8")).toContain("継続 1 件");
  });

  test.each([
    ["照合に失敗した", () => ran(1, "", "mise ERROR looking up packages on OSV.dev")],
    ["終了コード 1 なのに advisory が無い", () => ran(1, report([]))],
  ])("確かめられないときは 1 で終わり、本文を書かない: %s", (_name, run) => {
    const { out, comment } = paths();
    const r = capture(() => main(["--out", out, "--comment-out", comment], run));
    expect(r.code).toBe(1);
    expect(r.errors.join("\n")).toContain("確かめられない");
    expect(r.logs.some((l) => l.startsWith("due="))).toBe(false);
    expect(existsSync(out)).toBe(false);
  });

  test("前回の本文の目印を読めないときは 1 で終わる", () => {
    const { dir, out, comment } = paths();
    const previous = join(dir, "previous.md");
    writeFileSync(previous, '<!-- mise-audit:keys ["形の違う識別子"] -->\n');
    const r = capture(() =>
      main(["--out", out, "--comment-out", comment, "--previous", previous], () =>
        ran(0, report([])),
      ),
    );
    expect(r.code).toBe(1);
  });

  test("引数が足りないときは 2 で終わる", () => {
    const r = capture(() => main(["--out", "x"], () => ran(0, report([]))));
    expect(r.code).toBe(2);
    expect(r.errors.join("\n")).toContain("使い方");
  });
});

describe("子プロセスとして起動する", () => {
  const script = join(dirname(fileURLToPath(import.meta.url)), "mise-audit.ts");
  /** PATH の先頭に、決まった出力と終了コードを返す偽の mise を置いて起動する。 */
  const spawn = (stdout: string, status: number) => {
    const dir = makeTempDir("mise-audit-cli-");
    const bin = join(dir, "bin");
    mkdirSync(bin);
    writeFileSync(join(dir, "out.json"), stdout);
    writeFileSync(
      join(bin, "mise"),
      `#!/usr/bin/env bash\n[ "$*" = "audit --json" ] || exit 64\ncat ${JSON.stringify(join(dir, "out.json"))}\nexit ${status}\n`,
    );
    chmodSync(join(bin, "mise"), 0o755);
    const out = join(dir, "body.md");
    const res = spawnSync(
      process.execPath,
      [script, "--out", out, "--comment-out", join(dir, "comment.md")],
      {
        encoding: "utf8",
        timeout: CHILD_TIMEOUT_MS,
        env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}` },
      },
    );
    return { ...res, out };
  };

  test("advisory があれば、本文を書いて due を出し、0 で終わる", () => {
    const res = spawn(report([raw(PY)]), 1);
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout.trim().split("\n").at(-1)).toBe("due=1");
    expect(readFileSync(res.out, "utf8")).toContain("CVE-2026-124249");
  });

  test("照合に失敗したら、1 で終わり、本文を書かない", () => {
    const res = spawn("", 1);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("確かめられない");
    expect(existsSync(res.out)).toBe(false);
  });

  test("引数が足りなければ 2 で終わる", () => {
    const res = spawnSync(process.execPath, [script], {
      encoding: "utf8",
      timeout: CHILD_TIMEOUT_MS,
    });
    expect(res.status).toBe(2);
  });
});
