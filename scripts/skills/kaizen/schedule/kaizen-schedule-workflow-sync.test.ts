import { assert, describe, test, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { loadYamlAs } from "../../../lib/text/yaml-as.ts";
import { makeTempDir } from "../../../lib/testing/test-tmpdir.ts";
import { CHILD_TIMEOUT_MS } from "../../../lib/testing/child-timeout.ts";

// kaizen の定期実行ワークフローは、配布スキルに同梱したテンプレート
// （skills/kaizen/assets/kaizen-schedule.yml）を原本とし、本リポの
// .github/workflows/kaizen-schedule.yml はその複製。
//
// 複製にしているのは、actionlint / ghalint / pinact が .github/workflows/** しか
// 見ないため。テンプレート側だけを直すと、配布先へ配られる内容が誰にも検査されない
// まま本リポの実物と食い違う（逆も同じ）。プレースホルダを持たない設計にして
// バイト単位で一致させ、ここで決定論的に検査する。
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");

const CANON = "skills/kaizen/assets/kaizen-schedule.yml";
const WIRED = ".github/workflows/kaizen-schedule.yml";

// **pin を含めた完全一致に戻した。** 前のバージョンは `uses:` の SHA とバージョンコメントを
// 正規化して比較していた。それだと配布テンプレートの pin が**恒久的に古いまま**になり、
// どの検査でも検出されない。`pinact run --check` は SHA とコメントの整合を見るだけで、
// そのバージョンが最新かは見ないからである。
//
// 完全一致にする代わり、Dependabot が `.github/workflows/` 側だけを上げた PR では
// この検査が赤くなる。**silent な陳腐化より visible な 1 コマンドの手戻りを選ぶ**。
// 失敗メッセージに同期コマンドを書いてあり、その PR は `dependabot-merge` が
// どのみち人の目を通す。CI 側の pin 検査（`ci.yml` の "Pin check (distributed workflow
// templates)"）は、テンプレートが未 pin・コメント不整合になることを別途落とす。
const SYNC_HINT =
  "配布テンプレートと本リポのワークフローがずれている。`cp .github/workflows/kaizen-schedule.yml " +
  "skills/kaizen/assets/kaizen-schedule.yml` で同期し、" +
  "`scripts/tools/reinstall-skill.sh kaizen` を実行する。";

test("配布テンプレートと本リポのワークフローがバイト単位で一致する", () => {
  const canon = readFileSync(join(repoRoot, CANON), "utf8");
  const wired = readFileSync(join(repoRoot, WIRED), "utf8");
  expect(wired, SYNC_HINT).toBe(canon);
});

/** テストが読むワークフローの形（使うフィールドだけ）。 */
type Workflow = {
  env?: Record<string, unknown>;
  jobs: Record<string, { steps?: { name?: string; run?: string }[] }>;
};

/** 原本の「Append agent report」ステップを、成功したエージェントのレポートで実行し、本文を返す。 */
function appendReport(report: string, env: Record<string, string> = {}) {
  const doc = loadYamlAs<Workflow>(readFileSync(join(repoRoot, CANON), "utf8"));
  const steps = Object.values(doc.jobs).flatMap((job) => job.steps ?? []);
  const matched = steps.filter((s) => s.name === "Append agent report");
  expect(matched, "Append agent report ステップ").toHaveLength(1);
  const run = matched[0]?.run;
  assert.exists(run, "Append agent report ステップに run が無い");
  const max = Number(doc.env?.MAX_REPORT_CHARS);
  expect(max, "env の MAX_REPORT_CHARS").toBeGreaterThan(0);

  const dir = makeTempDir("kaizen-append-report-");
  try {
    const step = join(dir, "step.sh");
    writeFileSync(step, run);
    writeFileSync(join(dir, "report.md"), report);
    const res = spawnSync("bash", ["-eo", "pipefail", step], {
      cwd: dir,
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        HOME: dir,
        LC_ALL: "C.UTF-8",
        AGENT: "claude",
        CRED_PRESENT: "true",
        OUTCOME_CLAUDE: "success",
        DOWNLOAD_OUTCOME: "success",
        MAX_REPORT_CHARS: String(max),
        AGENT_REPORT: "report.md",
        BODY_FILE: "body.md",
        GITHUB_SERVER_URL: "https://github.com",
        GITHUB_REPOSITORY: "o/r",
        GITHUB_RUN_ID: "1",
        ...env,
      },
      timeout: CHILD_TIMEOUT_MS,
    });
    expect(res.status, res.stderr).toBe(0);
    return { body: readFileSync(join(dir, "body.md"), "utf8"), max };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// エージェントのレポートは Issue 本文へそのまま載る。無制限に載せると、
// 表を 60 行で切って守っている本文の文字数予算がエージェント経由で破られ、
// `gh issue edit/create` が落ちてその週の Issue が作成も更新もされない。
const OMITTED = "レポートが長いため以降を省略しました";
describe("エージェントのレポートを本文の予算の中で載せる", () => {
  test("上限を超えるレポートは行の境界で切り、省略したことを書く", () => {
    const lines = Array.from({ length: 1000 }, (_, i) => `L${i} ${"あ".repeat(60)}`);
    const { body, max } = appendReport(`${lines.join("\n")}\n`);
    // 検体が上限を超えていることの確認（超えなければ切り詰めの分岐へ入らない）。
    expect(lines.join("\n").length).toBeGreaterThan(max);
    const kept = body.split("\n").filter((l) => /^L\d+ /.test(l));
    expect(kept.length).toBeGreaterThan(0);
    // 載せた行はどれも元の行のまま（文字の途中で割っていない）で、合計が上限に収まる。
    for (const l of kept) expect(lines).toContain(l);
    expect(kept.reduce((n, l) => n + l.length + 1, 0)).toBeLessThanOrEqual(max);
    expect(body).toContain(OMITTED);
  });

  test("上限以下のレポートはそのまま載せ、省略したと書かない", () => {
    const { body } = appendReport("短いレポート\n2 行目\n");
    expect(body).toContain("短いレポート\n2 行目\n");
    expect(body).not.toContain(OMITTED);
  });

  // `tracking-issue` は `review` が途中で失敗しても動く。資格情報を確かめるステップまで進まなかったときに、
  // 「資格情報が未設定」と書くと、利用者は secret を疑い、本当の原因（前のステップの失敗）を探さない。
  test("資格情報を確かめる前に review が失敗したときは、未設定とは書かず、review の失敗と書く", () => {
    const { body } = appendReport("届いたレポート\n", { CRED_PRESENT: "" });
    expect(body).toContain("エージェントを起動する前に `review` ジョブが失敗しました");
    expect(body).not.toContain("未設定");
    expect(body).not.toContain("届いたレポート");
  });

  test("資格情報が無いと答えたときは、未設定と書く", () => {
    const { body } = appendReport("", { CRED_PRESENT: "false" });
    expect(body).toContain("が未設定のため、通知のみに切り替えました");
  });

  // GHES では artifact の v4 以降が使えず、download が失敗する。エージェントが何も出さなかったと
  // 書くと、利用者はエージェントを疑い、受け渡しの失敗に気付かない。
  test.each(["failure", ""])(
    "download の outcome が「%s」なら、出力しなかったとは書かず、受け取れなかったと書く",
    (outcome) => {
      const { body } = appendReport("", { DOWNLOAD_OUTCOME: outcome });
      expect(body).toContain("エージェントのレポートを受け取れませんでした");
      expect(body).not.toContain("レポートを出力しませんでした");
    },
  );

  test("download が成功してレポートが空なら、出力しなかったと書く", () => {
    const { body } = appendReport("");
    expect(body).toContain("エージェントはレポートを出力しませんでした");
    expect(body).not.toContain("受け取れませんでした");
  });
});

// 空のレポートと受け渡しの失敗を分けるには、レポートが空でも artifact を作る必要がある。
test("レポートが無くても空のファイルを作り、artifact が作られなければ upload を失敗させる", () => {
  const doc = loadYamlAs<{
    jobs: Record<
      string,
      { steps?: { name?: string; run?: string; with?: Record<string, unknown> }[] }
    >;
  }>(readFileSync(join(repoRoot, CANON), "utf8"));
  const steps = Object.values(doc.jobs).flatMap((j) => j.steps ?? []);
  const names = steps.map((s) => s.name);
  const ensure = names.indexOf("Ensure agent report file");
  const upload = names.indexOf("Upload agent report");
  expect(ensure, "Ensure agent report file").toBeGreaterThanOrEqual(0);
  expect(upload).toBeGreaterThan(ensure);
  expect(steps[ensure]?.run).toContain('touch "$REPORT_FILE"');
  expect(steps[upload]?.with?.["if-no-files-found"]).toBe("error");
});

// upload が失敗して `review` が失敗すると、`tracking-issue` が `review` の outputs を読めるかは
// 公式のドキュメントに書かれていない。GHES では upload が必ず失敗するので、そこで `review` を失敗させない。
test("レポートの upload が失敗しても、review ジョブを失敗させない", () => {
  const doc = loadYamlAs<{
    jobs: Record<string, { steps?: { name?: string; "continue-on-error"?: unknown }[] }>;
  }>(readFileSync(join(repoRoot, CANON), "utf8"));
  const uploads = Object.values(doc.jobs)
    .flatMap((j) => j.steps ?? [])
    .filter((s) => s.name === "Upload agent report");
  expect(uploads).toHaveLength(1);
  expect(uploads[0]?.["continue-on-error"]).toBe(true);
});

/** 権限と構成を確かめるために読む job の形。 */
type Job = {
  "runs-on"?: unknown;
  permissions?: Record<string, unknown>;
  outputs?: Record<string, unknown>;
  steps?: {
    id?: string;
    name?: string;
    if?: string;
    uses?: string;
    run?: string;
    env?: Record<string, unknown>;
    with?: Record<string, unknown>;
  }[];
};

/** 原本の jobs を読む。 */
const canonJobs = () =>
  loadYamlAs<{ jobs: Record<string, Job> }>(readFileSync(join(repoRoot, CANON), "utf8")).jobs;

/** Codex CLI を直接起動するコマンドの行（コメントの行は含めない）。 */
const CODEX_CLI_LINE = /^\s*setpriv --no-new-privs -- codex /m;

/** エージェント（Claude Code・Codex・Copilot CLI）を起動するステップか。 */
const isAgentStep = (s: NonNullable<Job["steps"]>[number]) =>
  /claude-code-action|codex-action/.test(s.uses ?? "") ||
  /^\s*copilot /m.test(s.run ?? "") ||
  CODEX_CLI_LINE.test(s.run ?? "");

// エージェントは作業ツリーのファイルを書き換えられる（claude の `Write`）。同じジョブの後のステップが
// そのファイルを読み込むと、エージェントが書いた内容が Issue の書き込みの権限で実行される（Issue #779）。
describe("エージェントを Issue の書き込みの権限から分ける", () => {
  const jobs = canonJobs;

  test("エージェントを動かすジョブは、読み取りの権限だけを持つ", () => {
    const agentJobs = Object.entries(jobs()).filter(([, j]) => (j.steps ?? []).some(isAgentStep));
    // 0 件を合格として扱わない（判定が空振りしただけの緑を根拠にしない）。
    expect(agentJobs.map(([id]) => id)).toHaveLength(1);
    for (const [id, job] of agentJobs) {
      expect(job.permissions, `${id} の permissions`).toStrictEqual({ contents: "read" });
      // エージェントの 4 つのステップ（Codex は codex-action と CLI の 2 つ）は、すべて同じジョブにある。
      expect((job.steps ?? []).filter(isAgentStep), id).toHaveLength(4);
    }
  });

  test("追跡 Issue を書くジョブは、エージェントを動かさず、checkout し直した作業ツリーを使う", () => {
    const writers = Object.entries(jobs()).filter(([, j]) => j.permissions?.issues === "write");
    expect(writers.map(([id]) => id)).toHaveLength(1);
    const [[id, job]] = writers;
    const steps = job.steps ?? [];
    expect(steps.filter(isAgentStep), `${id} がエージェントを動かしている`).toStrictEqual([]);
    const names = steps.map((s) => s.name ?? s.uses ?? "");
    const checkout = steps.findIndex((s) => (s.uses ?? "").startsWith("actions/checkout@"));
    expect(checkout, `${id} に checkout が無い`).toBeGreaterThanOrEqual(0);
    // スクリプトを読むステップは、checkout の後に置く。
    for (const name of ["Build notify body", "Update tracking issue"]) {
      expect(names.indexOf(name), `${id} の ${name}`).toBeGreaterThan(checkout);
    }
    // レポートは作業ツリーの外に置く（作業ツリーのファイルを上書きさせない）。
    const download = steps.find((s) => (s.uses ?? "").startsWith("actions/download-artifact@"));
    assert.exists(download, `${id} にレポートの download が無い`);
    expect(String(download.with?.path)).toMatch(/^\$\{\{\s*runner\.temp\s*\}\}\//);
  });

  // run を再実行すると、前の試行が上げた artifact が同じ run に残る。名前が試行ごとに違わないと、
  // 今回エージェントがレポートを書かなかった試行で、前の試行のレポートを今週の分として載せる。
  // 一方、失敗したジョブだけを再実行すると、upload したジョブは再実行されない。download する側が
  // 自分の試行の番号から名前を作ると、前の試行のレポートを見つけられない。名前は upload した側から受け取る。
  test("レポートの artifact の名前は試行の番号を含み、download は upload したジョブの outputs から名前を受け取る", () => {
    const entries = Object.entries(jobs());
    const using = (action: string) =>
      entries.flatMap(([id, j]) =>
        (j.steps ?? [])
          .filter((s) => (s.uses ?? "").startsWith(`actions/${action}@`))
          .map((s) => ({ id, job: j, name: String(s.with?.name) })),
      );
    const uploads = using("upload-artifact");
    const downloads = using("download-artifact");
    expect(uploads).toHaveLength(1);
    expect(downloads).toHaveLength(1);
    const [up] = uploads;
    const [down] = downloads;
    expect(up.name).toContain("${{ github.run_attempt }}");
    const ref = down.name.match(/^\$\{\{\s*needs\.([\w-]+)\.outputs\.([\w-]+)\s*\}\}$/);
    assert.exists(ref, `download の名前が needs.<job>.outputs を指さない: ${down.name}`);
    expect(ref[1], "download が名前を受け取るジョブ").toBe(up.id);
    expect(up.job.outputs?.[ref[2]], `jobs.${up.id}.outputs.${ref[2]}`).toBe(up.name);
  });
});

// エージェントの結果は公開の追跡 Issue に載る。ツールがリポジトリの外を読めると、仕込まれた指示に従って
// 資格情報を結果に書きうる。読める範囲を限る引数が消えても、ほかの検査は通るので、ここで固定する（Issue #966）。
describe("エージェントが読める範囲を、リポジトリの中に限る", () => {
  const steps = () => Object.values(canonJobs()).flatMap((j) => j.steps ?? []);
  const one = (pred: (s: NonNullable<Job["steps"]>[number]) => boolean, label: string) => {
    const found = steps().filter(pred);
    expect(found, label).toHaveLength(1);
    const step = found[0];
    assert.exists(step, label);
    return step;
  };

  test("Claude Code は、使えるツールとパスを限り、リポジトリの設定を読まない", () => {
    const args = String(
      one((s) => /claude-code-action/.test(s.uses ?? ""), "Claude Code のステップ").with
        ?.claude_args,
    );
    expect(args).toContain('--tools "Read,Grep,Glob,Edit,Write"');
    expect(args).toContain(
      '--allowed-tools "Read(./**),Grep(./**),Glob(./**),Edit(./${{ env.REPORT_FILE }})"',
    );
    // --setting-sources user と --strict-mcp-config は、scripts/weekly/agent-workflow-read-deny.test.ts が全ワークフローで確かめる。
    // 権限の確認を外すフラグと、読める場所を足すフラグは、--allowed-tools のパスの規則を迂回する。
    for (const flag of ["dangerously-skip-permissions", "--add-dir"]) {
      expect(args).not.toContain(flag);
    }
    // 権限のモードは default だけを渡す。bypassPermissions・acceptEdits・auto は、許可の規則に無い呼び出しを通しうる。
    // 渡さないと action のデフォルトになり、auto mode をデフォルトにしたバージョンでは許可の規則に無い呼び出しを通しうる。
    // `--permission-mode=<mode>` の形も CLI は受け付けるので、空白と `=` の両方で値を取る。
    expect([...args.matchAll(/--permission-mode(?:=|\s+)(\S+)/g)].map((m) => m[1])).toStrictEqual([
      "default",
    ]);
  });

  test("Codex は、書いた permission profile で動き、profile を書けなかったときは起動しない", () => {
    const profile = one((s) => s.id === "codex-profile", "permission profile を書くステップ");
    const run = String(profile.run);
    expect(run).toContain("[permissions.repo-read]");
    expect(run).toContain('extends = ":read-only"');
    expect(run).toContain('":root" = "deny"');
    expect(run).toContain('[permissions.repo-read.filesystem.":workspace_roots"]');
    expect(run).toContain('"." = "read"');
    for (const pattern of ["**/.env", "**/.env.*", "**/*.env"]) {
      expect(run).toContain(`"${pattern}" = "deny"`);
    }
    expect(run).toContain('inherit = "core"');
    expect(run).toContain('cat >"$tmp"');
    expect(run).toContain('mv "$tmp" "$CODEX_HOME_DIR/config.toml"');
    const codex = one((s) => /codex-action/.test(s.uses ?? ""), "Codex のステップ");
    expect(codex.with?.["permission-profile"]).toBe("repo-read");
    const codexHome = "${{ runner.temp }}/codex-home";
    expect(String(codex.with?.["codex-home"])).toBe(codexHome);
    // profile を書く場所と、Codex が読む codex-home が違うと、Codex は profile を読まない。
    expect(String(profile.env?.CODEX_HOME_DIR)).toBe(codexHome);
    expect(codex.if).toContain("steps.codex-profile.outcome == 'success'");
  });

  // Codex の資格情報（schedule_codex_auth）ごとに、起動するステップと渡す secret を 1 つに決める。
  //
  // | codex_auth   | 起動するステップ     | 渡す secret                                  |
  // |--------------|----------------------|----------------------------------------------|
  // | api-key      | codex-action         | OPENAI_API_KEY（openai-api-key の入力）       |
  // | access-token | Codex CLI            | CODEX_ACCESS_TOKEN                           |
  // | bedrock      | Codex CLI            | AWS_BEARER_TOKEN_BEDROCK と AWS_REGION        |
  test("Codex は、資格情報の種類ごとに 1 つのステップで起動し、選んだ資格情報の secret だけを渡す", () => {
    const action = one((s) => /codex-action/.test(s.uses ?? ""), "codex-action のステップ");
    const cli = one((s) => CODEX_CLI_LINE.test(s.run ?? ""), "Codex CLI のステップ");
    expect(action.if).toContain("steps.settings.outputs.codex_auth == 'api-key'");
    expect(cli.if).toContain("steps.settings.outputs.codex_auth != 'api-key'");
    for (const step of [action, cli]) {
      expect(step.if).toContain("steps.codex-profile.outcome == 'success'");
      expect(step.if).toContain("steps.settings.outputs.agent == 'codex'");
    }
    expect(String(action.with?.["openai-api-key"])).toBe("${{ secrets.OPENAI_API_KEY }}");
    expect(cli.env?.CODEX_ACCESS_TOKEN).toBe(
      "${{ steps.settings.outputs.codex_auth == 'access-token' && secrets.CODEX_ACCESS_TOKEN || '' }}",
    );
    expect(cli.env?.AWS_BEARER_TOKEN_BEDROCK).toBe(
      "${{ steps.settings.outputs.codex_auth == 'bedrock' && secrets.AWS_BEARER_TOKEN_BEDROCK || '' }}",
    );
    expect(JSON.stringify(cli.env)).not.toContain("OPENAI_API_KEY");
    // CLI も、codex-action と同じ codex-home の profile で動く。
    expect(String(cli.env?.CODEX_HOME)).toBe("${{ runner.temp }}/codex-home");
    // 資格情報の確認は、選んだ種類の secret だけを見る。
    const cred = one((s) => s.id === "cred", "資格情報を確かめるステップ");
    const run = String(cred.run);
    expect(run).toContain('api-key) credential="$OPENAI_API_KEY"');
    expect(run).toContain('access-token) credential="$CODEX_ACCESS_TOKEN"');
    expect(run).toContain('bedrock) credential="$AWS_BEARER_TOKEN_BEDROCK"');
  });

  test("Codex CLI は、no_new_privs で起動し、profile を選び、出力を workflow のコマンドとして読ませない", () => {
    const run = String(one((s) => CODEX_CLI_LINE.test(s.run ?? ""), "Codex CLI のステップ").run);
    const command = run
      .split("\n")
      .filter((l) => !/^\s*#/.test(l))
      .join("\n");
    expect(command).toContain("--config 'default_permissions=\"repo-read\"'");
    // sudo で権限を上げられる状態なら、起動する前に止める。
    expect(command).toMatch(
      /if setpriv --no-new-privs -- sudo -n true[^\n]*; then\n[^\n]*\n\s*exit 1/,
    );
    expect(command).toContain('echo "::stop-commands::$stop_token"');
    expect(command).toContain('echo "::$stop_token::"');
    for (const flag of ["--dangerously", "--add-dir", "--sandbox", "danger-full-access"]) {
      expect(command).not.toContain(flag);
    }
  });

  test("bedrock の接続先とリージョンは、permission profile と同じ設定の最上位に書く", () => {
    const run = String(
      one((s) => s.id === "codex-profile", "permission profile を書くステップ").run,
    );
    const provider = run.indexOf('model_provider = "amazon-bedrock-runtime"');
    expect(provider).toBeGreaterThanOrEqual(0);
    // TOML では、表より後に書いたキーは最上位のキーにならない。
    expect(provider).toBeLessThan(run.indexOf("[permissions.repo-read]"));
    expect(run).toContain("[model_providers.amazon-bedrock-runtime.aws]");
    expect(run).toContain('region = "${BEDROCK_REGION}"');
  });

  test("Copilot CLI は、読み取りのツールだけを使い、一時ディレクトリと組み込みの MCP を使わない", () => {
    const run = String(one((s) => /^\s*copilot /m.test(s.run ?? ""), "Copilot CLI のステップ").run);
    // コメントはフラグの名前を挙げるので、コメントの行を除いたコマンドで確かめる。
    const command = run
      .split("\n")
      .filter((l) => !/^\s*#/.test(l))
      .join("\n");
    expect(command).toContain("copilot -p");
    // 後ろにツールを足した形（view,grep,glob,shell）を通さないよう、値の終わりまで照合する。
    expect(command).toMatch(/--available-tools=view,grep,glob(?=\s)/);
    expect(command).toContain("--disallow-temp-dir");
    expect(command).toContain("--disable-builtin-mcps");
    for (const flag of ["--allow-all", "--add-dir", "--yolo"]) expect(command).not.toContain(flag);
  });
});

// IP allow list を有効にした organization では、標準の runner から接続できない（Issue #780）。
test("すべてのジョブの runner を、リポジトリ変数で選べる（無ければ ubuntu-latest）", () => {
  const all = Object.entries(canonJobs());
  expect(all.length).toBeGreaterThan(0);
  for (const [id, job] of all) {
    expect(job["runs-on"], id).toBe("${{ vars.KAIZEN_SCHEDULE_RUNNER || 'ubuntu-latest' }}");
  }
});

test("すべての uses: を 40 桁 SHA で固定している", () => {
  const canon = readFileSync(join(repoRoot, CANON), "utf8");
  const pins = [...canon.matchAll(/^\s*uses:\s*\S+?@(\S+)/gm)].map((m) => m[1]);
  // 0 件を合格として扱わない（正規表現が空振りしただけの緑を根拠にしない）。
  expect(pins.length).toBeGreaterThan(0);
  for (const pin of pins) {
    expect(pin).toMatch(/^[0-9a-f]{40}$/);
  }
});

test("原本が定期実行スキルの前提（cron・skip・エージェント選択）を保っている", () => {
  const canon = readFileSync(join(repoRoot, CANON), "utf8");
  // 検査対象は「このワークフローが何であるか」を決める要素だけに絞る。
  // 文面の細部まで固定すると、意味を変えない編集でテストが赤くなる。
  expect(canon).toMatch(/^\s+- cron: /m);
  expect(canon).toContain("vars.KAIZEN_SCHEDULE_SKIP");
  for (const agent of ["claude", "codex", "copilot"]) {
    expect(canon).toContain(`steps.settings.outputs.agent == '${agent}'`);
  }
});

// スクリプトの探索条件が誤っていても、本リポでは緑のまま、配布先でだけスクリプトが見つからなくなる。
// 本リポには 755 のソース配置 `skills/kaizen/scripts/` があるので、探索先の一覧から
// `.github/skills/...` を落としても、ここ以外は誰も赤くならない。
describe("スクリプト探索条件（配布先でだけ失敗するので実配置から固定する）", () => {
  const canon = () => readFileSync(join(repoRoot, CANON), "utf8");

  // `gh skill install` は 100644 で配るので、探索は実行ビット（`-x`）ではなく可読性で判定する。
  // これは tracking-issue-title.test.ts の「両方揃ったディレクトリを採り、lib のパスを出力する」が確かめる。
  // そのテストは、モード 644 のファイルを置いて探索ステップを実行する。

  // 探索は「レポートと照会が同じディレクトリに揃っていること」を条件にしている。
  // setup.md の確認スニペットが片方しか見ないと、**そのスニペットは緑なのに毎週の run が
  // 探索で落ちる**（Issue #420 で照会を同梱スクリプトへ括り出した）。同じ 2 本を見ることを固定する。
  test("探索は 2 本揃ったディレクトリだけを採り、setup.md の確認も同じ 2 本を見る", () => {
    const required = ["kaizen-schedule-report.sh", "tracking-issue-lib.sh"];
    const loop = canon().match(/for dir in [\s\S]*?\n(\s*if \[ [^\n]*\n)/);
    assert.exists(loop, "探索ループの条件行が見つからない");
    for (const name of required) {
      expect(loop[1], `探索が ${name} を見ていない`).toContain(`[ -r "$dir/${name}" ]`);
    }
    const setup = readFileSync(join(repoRoot, "skills/kaizen/references/setup.md"), "utf8");
    const check = setup.match(/for d in [\s\S]*?\n(\s*if \[ [^\n]*\n)/);
    assert.exists(check, "setup.md の確認スニペットが見つからない");
    for (const name of required) {
      expect(check[1], `setup.md の確認が ${name} を見ていない`).toContain(`[ -r "$d/${name}" ]`);
    }
  });

  test("setup.md が正規配置として挙げるリポジトリ内のパスを網羅する", () => {
    // 期待集合は観測ではなく宣言（setup.md の探索スニペット）から構成する。
    const setup = readFileSync(join(repoRoot, "skills/kaizen/references/setup.md"), "utf8");
    const declared = [...setup.matchAll(/(^|\s)((?:\.[\w.-]+\/)+skills\/kaizen\/scripts)\b/g)].map(
      (m) => m[2],
    );
    // 宣言側が空なら期待集合を作れていない（0 件を合格として扱わない）。
    expect(declared.length).toBeGreaterThan(0);
    const loop = canon().match(/for dir in ([\s\S]*?); do/);
    assert.exists(loop, "探索ループのディレクトリの一覧が見つからない");
    for (const path of new Set(declared)) {
      expect(loop[1]).toContain(path);
    }
  });
});
