// eval-sandbox.sh が、ホームの認証情報を run から隠すことのテスト（Issue #1008）。
//
// bwrap のスタブで、bwrap に渡す引数と --verify の stage 5 の判定を確かめる（CI でも実行する）。
// 本物の bwrap で目印が読めるかを確かめるテストは eval-sandbox-credentials-bwrap.test.ts にある。
// 分けるのは、ミューテーションテストの結果を、bwrap が在って動く環境かどうかで変えないためである。
//
// | 軸                         | 値                                                              |
// | -------------------------- | --------------------------------------------------------------- |
// | 許可リストの場所           | ホストに在る / 無い                                             |
// | 許可リストの外             | 名前を挙げた認証情報（box・gh・ssh・aws・keyring） / 名前を挙げていない場所 / 何も無い |
// | 許可リストの祖先           | 祖先の中の許可リストの外（.config/box）/ 許可リストそのもの（.config/mise） |
// | runtime dir                | 中身が在る（少ない・SIGPIPE が起きる量）/ 空 / 実在しない（/run/user/<uid> の扱いは eval-sandbox.test.ts） |
// | 環境変数（stage 5）        | 許可リストの外が渡る / 許可リストの中が欠ける（スタブで再現する）。渡す変数そのものは eval-sandbox-env.test.ts |
// | CLI の実体                 | $HOME の外 / $HOME の下で許可リストの中 / $HOME の下で許可リストの外 |
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
  allowedFiles,
  concurrentSandbox,
  credentialFiles,
  flagValues,
} from "./eval-sandbox-helpers.ts";

// テストは describe.concurrent で並べる。各テストは sandbox が作る自分の一時ディレクトリだけを使う。
const sandbox = concurrentSandbox("eval-sandbox-credentials-");

describe.concurrent("bwrap に渡す引数", () => {
  test("$HOME は空の tmpfs にし、許可リストのうちホストに在るものだけを読み取り専用で戻す", async () => {
    const { result, bwrapArgs, home } = await sandbox(["--version"], {
      homeFiles: { ...credentialFiles, ...allowedFiles },
    });
    expect(result.status, result.stderr).toBe(0);
    if (bwrapArgs === null) throw new Error("bwrap が呼ばれていない");
    expect(flagValues(bwrapArgs, "--tmpfs")).toContain(home);
    const roBindTargets = flagValues(bwrapArgs, "--ro-bind", 2);
    expect(roBindTargets).not.toContain(home);
    for (const allowed of [".config/mise", ".gitconfig", ".local/share/mise"]) {
      expect(roBindTargets).toContain(join(home, allowed));
    }
    // ホストに無い許可リストの場所は bind しない。
    expect(roBindTargets).not.toContain(join(home, ".local/share/claude"));
    for (const credential of [".config/box", ".config/gh", ".ssh", ".aws", ".unlisted-tool"]) {
      expect(bwrapArgs.some((arg) => arg.startsWith(join(home, credential)))).toBe(false);
    }
  });

  test("$HOME の tmpfs は $HOME の下のどのマウントより先に置き、--remount-ro は最後に置く", async () => {
    const { result, bwrapArgs, home } = await sandbox(["--version"], { homeFiles: allowedFiles });
    expect(result.status, result.stderr).toBe(0);
    if (bwrapArgs === null) throw new Error("bwrap が呼ばれていない");
    const homeTmpfs = bwrapArgs.findIndex(
      (arg, i) => arg === "--tmpfs" && bwrapArgs[i + 1] === home,
    );
    expect(homeTmpfs).toBeGreaterThanOrEqual(0);
    const remount = bwrapArgs.indexOf("--remount-ro");
    expect(bwrapArgs[remount + 1]).toBe(home);
    const underHome = bwrapArgs.flatMap((arg, i) => (arg.startsWith(`${home}/`) ? [i] : []));
    expect(underHome.length).toBeGreaterThan(0);
    for (const index of underHome) {
      expect(index).toBeGreaterThan(homeTmpfs);
      expect(index).toBeLessThan(remount);
    }
  });

  test.each([
    ["中身が在る", ["bus", "keyring"], true],
    ["空", [], true],
    ["実在しない", undefined, false],
  ])("runtime dir が%sなら、在るときだけ tmpfs で隠す", async (_label, entries, hidden) => {
    const { result, bwrapArgs, runtimeDir } = await sandbox(["--version"], {
      runtimeEntries: entries,
    });
    expect(result.status, result.stderr).toBe(0);
    if (bwrapArgs === null) throw new Error("bwrap が呼ばれていない");
    expect(flagValues(bwrapArgs, "--tmpfs").includes(runtimeDir)).toBe(hidden);
  });

  test("agy では ~/.gemini を tmpfs で隠し、antigravity-oauth-token だけを読み取り専用で戻す", async () => {
    const { result, bwrapArgs, home } = await sandbox(["--version"], {
      cli: "agy",
      vendor: "agy",
      homeFiles: {
        ...allowedFiles,
        ".gemini/antigravity-cli/antigravity-oauth-token": "dummy-token\n",
        ".gemini/antigravity-cli/brain/session-1/log.jsonl": "secret\n",
        ".gemini/antigravity-cli/settings.json": "{}\n",
      },
      env: { EVAL_SANDBOX_NET: "off" },
    });
    expect(result.status, result.stderr).toBe(0);
    if (bwrapArgs === null) throw new Error("bwrap が呼ばれていない");
    expect(flagValues(bwrapArgs, "--tmpfs")).toContain(join(home, ".gemini"));
    const roBindTargets = flagValues(bwrapArgs, "--ro-bind", 2);
    expect(roBindTargets).toContain(join(home, ".gemini/antigravity-cli/antigravity-oauth-token"));
    expect(roBindTargets).not.toContain(join(home, ".gemini/antigravity-cli/brain"));
    expect(roBindTargets).not.toContain(join(home, ".gemini/antigravity-cli/settings.json"));
  });

  test("claude-code では antigravity-oauth-token を戻さず、agy はホストに ~/.gemini が無くても tmpfs を張る", async () => {
    const claudeRun = await sandbox(["--version"], {
      cli: "claude",
      vendor: "claude-code",
      homeFiles: {
        ...allowedFiles,
        ".gemini/antigravity-cli/antigravity-oauth-token": "dummy-token\n",
      },
      env: { EVAL_SANDBOX_NET: "off" },
    });
    expect(claudeRun.result.status, claudeRun.result.stderr).toBe(0);
    if (claudeRun.bwrapArgs === null) throw new Error("bwrap が呼ばれていない");
    expect(flagValues(claudeRun.bwrapArgs, "--ro-bind", 2)).not.toContain(
      join(claudeRun.home, ".gemini/antigravity-cli/antigravity-oauth-token"),
    );

    const agyNoGemini = await sandbox(["--version"], {
      cli: "agy",
      vendor: "agy",
      homeFiles: allowedFiles,
      env: { EVAL_SANDBOX_NET: "off" },
    });
    expect(agyNoGemini.result.status, agyNoGemini.result.stderr).toBe(0);
    if (agyNoGemini.bwrapArgs === null) throw new Error("bwrap が呼ばれていない");
    expect(flagValues(agyNoGemini.bwrapArgs, "--tmpfs")).toContain(
      join(agyNoGemini.home, ".gemini"),
    );
  });
});

describe.concurrent("--verify の stage 5（スタブでホストの上で実行する）", () => {
  test("許可リストの外が見え、戻した場所が読めず、runtime dir と許可リストの外の環境変数が残り、許可リストの中の環境変数が欠ければ、それぞれ失敗にする", async () => {
    const { result, home, runtimeDir } = await sandbox(["--verify", "MARKER"], {
      homeFiles: { ...credentialFiles, ...allowedFiles },
      runtimeEntries: ["bus"],
      env: {
        FAKE_BWRAP_MODE: "exec-credentials",
        FAKE_BWRAP_LEAK_ENV: "DBUS_SESSION_BUS_ADDRESS",
        FAKE_BWRAP_DROP_ENV: "LANG",
        DBUS_SESSION_BUS_ADDRESS: "unix:path=/nonexistent/bus",
        LANG: "C.UTF-8",
      },
    });
    expect(result.status).toBe(1);
    // ~/.claude.json は bind する先で、ホストの使い捨ての $HOME には無いので読めない。
    expect(result.stdout).toContain("stage5 home allowlist positive control: NOT READABLE (FAIL)");
    expect(result.stdout).toContain(`    ${join(home, ".claude.json")}\n`);
    expect(result.stdout).toContain("stage5 home outside the allowlist: VISIBLE (FAIL)");
    // 祖先（.config・.local/share）の中は 1 段ずつ下りて挙げ、許可リストそのものは挙げない。
    for (const credential of [
      ".config/box",
      ".config/gh",
      ".ssh",
      ".aws",
      ".local/share/keyrings",
      ".unlisted-tool",
      ".config/git/credentials",
    ]) {
      expect(result.stdout).toContain(`    ${join(home, credential)}\n`);
    }
    for (const allowed of [
      ".config/mise",
      ".gitconfig",
      ".local/share/mise",
      ".config\n",
      ".local\n",
    ]) {
      expect(result.stdout).not.toContain(`    ${join(home, allowed)}`);
    }
    expect(result.stdout).toContain(`stage5 runtime dir ${runtimeDir}: VISIBLE (FAIL)`);
    expect(result.stdout).toContain(
      "stage5 environment allowlist positive control: UNSET (FAIL)\n    LANG\n",
    );
    expect(result.stdout).toContain(
      "stage5 environment outside the allowlist: SET (FAIL)\n    DBUS_SESSION_BUS_ADDRESS\n",
    );
  });

  test("戻した場所がすべて読め、環境変数が許可リストのとおりなら、その 3 つは ok にする", async () => {
    const { result, runtimeDir } = await sandbox(["--verify", "MARKER"], {
      homeFiles: { ".claude.json": "{}\n", ...allowedFiles },
      runtimeEntries: [],
      env: { FAKE_BWRAP_MODE: "exec-credentials", DBUS_SESSION_BUS_ADDRESS: "unix:path=/x" },
    });
    expect(result.stdout).toMatch(
      /^stage5 home allowlist positive control: \d+ bound paths readable \(ok\)$/mu,
    );
    expect(result.stdout).toMatch(
      /^stage5 environment allowlist positive control: \d+ host variables as expected \(ok\)$/mu,
    );
    expect(result.stdout).toMatch(
      /^stage5 environment outside the allowlist: \d+ host variables as expected \(ok\)$/mu,
    );
    expect(result.stdout).toContain(
      `stage5 runtime dir ${runtimeDir}: no entries on the host (nothing to hide)`,
    );
  });

  test("許可リストの外にホストのパスが 1 つも無ければ、隠せたと示せないので失敗にする", async () => {
    // ほかの判定を ok にして、終了コードの原因をこの判定だけにする。
    const { result } = await sandbox(["--verify", "MARKER"], {
      homeFiles: { ".claude.json": "{}\n" },
      env: { FAKE_BWRAP_MODE: "exec-credentials" },
    });
    expect(result.stdout).toContain(
      "stage5 home allowlist positive control: 1 bound paths readable (ok)",
    );
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("stage5 home outside the allowlist: NOTHING TO CHECK (FAIL: ");
  });
});

describe.concurrent("runtime dir と CLI の場所", () => {
  test("runtime dir の中身が多くても（ls が SIGPIPE で止まる量）、見えていれば失敗にする", async () => {
    const entries = Array.from({ length: 3000 }, (_, i) => `socket-with-a-long-name-${i}`);
    const { result, runtimeDir } = await sandbox(["--verify", "MARKER"], {
      runtimeEntries: entries,
      env: { FAKE_BWRAP_MODE: "exec-credentials" },
    });
    expect(result.stdout).toContain(`stage5 runtime dir ${runtimeDir}: VISIBLE (FAIL)`);
  });

  test("XDG_RUNTIME_DIR が在れば、tmpfs で隠す", async () => {
    const { result, bwrapArgs, runtimeDir } = await sandbox(["--version"], {
      runtimeEntries: ["bus"],
    });
    expect(result.status, result.stderr).toBe(0);
    if (bwrapArgs === null) throw new Error("bwrap が呼ばれていない");
    expect(flagValues(bwrapArgs, "--tmpfs")).toContain(runtimeDir);
  });

  // 起動の前の確認。何が隠れるかは本物の bwrap のテストが測る。ここでは、確かめるパスと、
  // 隠れると答えられたときに止まるかを確かめる（スタブは FAKE_BWRAP_HIDDEN に挙げたパスを隠れると答える）。
  test("CLI が隠れると答えられたら、run を起動せずに止める", async () => {
    const { result, bwrapArgs, bin } = await sandbox(["--version"], { hiddenCli: true });
    expect(result.status).toBe(3);
    expect(result.stderr).toContain(`the sandbox hides the CLI: ${join(bin, "claude")}.`);
    expect(bwrapArgs).toBeNull();
  });

  test("確かめるのは CLI だけで、PATH のディレクトリは確かめない", async () => {
    const { result, bin, probeArgs } = await sandbox(["--version"], {
      pathHomeDirs: ["tool-dir"],
    });
    expect(result.status, result.stderr).toBe(0);
    if (probeArgs === null) throw new Error("確認の呼び出しが無い");
    expect(probeArgs.slice(probeArgs.indexOf("_") + 1).filter(Boolean)).toEqual([
      join(bin, "claude"),
    ]);
  });

  // Issue #1134。ホストの /proc を見せると、run は祖先のプロセスの環境と / を読める場合がある。
  test("run に、PID 名前空間と /proc を別に持たせる", async () => {
    const { result, bwrapArgs } = await sandbox(["--version"]);
    expect(result.status, result.stderr).toBe(0);
    if (bwrapArgs === null) throw new Error("bwrap が呼ばれていない");
    expect(bwrapArgs).toContain("--unshare-pid");
    expect(flagValues(bwrapArgs, "--proc")).toEqual(["/proc"]);
  });

  // Issue #1190。操作者のセッションに残ると、run は制御端末に TIOCSTI で入力を送れる場合がある。
  test("run に、セッションを別に持たせる", async () => {
    const { result, bwrapArgs } = await sandbox(["--version"]);
    expect(result.status, result.stderr).toBe(0);
    if (bwrapArgs === null) throw new Error("bwrap が呼ばれていない");
    expect(bwrapArgs).toContain("--new-session");
  });

  test("stage 6 は、ホストの上で実行されると、PID 名前空間とホストのプロセスが見えるので失敗にする", async () => {
    const { result } = await sandbox(["--verify", "MARKER"], {
      env: { FAKE_BWRAP_MODE: "exec-processes" },
    });
    expect(result.status).not.toBe(0);
    expect(result.stdout).toContain("stage6 positive control (own /proc entry): readable (ok)");
    expect(result.stdout).toContain("stage6 host PID namespace: SHARED (FAIL)");
    expect(result.stdout).toMatch(/^stage6 host process \d+: VISIBLE \(FAIL\)$/mu);
  });

  test("stage 7 は、ホストの上で実行されると、eval-sandbox.sh と同じセッションなので失敗にする", async () => {
    // セッションの番号は、ホストと同じ PID 名前空間にいるときだけ比べるので、PID 名前空間の値は上書きしない。
    // stage 6 の名前空間の行も失敗するので、stage 7 の判定は行の出力で確かめる。
    const { result } = await sandbox(["--verify", "MARKER"], {
      env: { FAKE_BWRAP_MODE: "exec-processes" },
    });
    expect(result.status).not.toBe(0);
    expect(result.stdout).toContain(
      "stage7 own session: SHARED (FAIL: the run stays in the session of this script, which may hold a controlling terminal)",
    );
  });

  // PID 名前空間だけを分けてホストの /proc を見せる構成では、名前空間の行は ok になる。プロセスの行が失敗にする。
  test("stage 6 は、ホストのプロセスの項目が在るのに comm を読めなければ、見分けられないので失敗にする", async () => {
    // /proc/sys は在り、その下に comm は無い。
    const { result } = await sandbox(["--verify", "MARKER"], {
      env: { FAKE_BWRAP_MODE: "exec-processes", FAKE_BWRAP_SET_ENV: "HOST_PID=sys" },
    });
    expect(result.status).not.toBe(0);
    expect(result.stdout).toContain(
      "stage6 host process sys: UNVERIFIABLE (FAIL: the entry exists but its comm is unreadable)",
    );
  });

  test("stage 6 は、run の中で自分の PID 名前空間を読めなければ、別だと示せないので失敗にする", async () => {
    const { result } = await sandbox(["--verify", "MARKER"], {
      env: { FAKE_BWRAP_MODE: "exec-processes" },
      // stage 6 の呼び出しだけ、readlink が失敗する PATH で実行する。
      setup: ({ root }) => {
        const dir = join(root, "failing-readlink");
        mkdirSync(dir);
        writeFileSync(join(dir, "readlink"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
        return { env: { FAKE_BWRAP_SET_ENV: `PATH=${dir}:/usr/bin:/bin` } };
      },
    });
    expect(result.status).not.toBe(0);
    expect(result.stdout).toContain(
      "stage6 host PID namespace: UNVERIFIABLE (FAIL: /proc/self/ns/pid is unreadable)",
    );
  });

  test("stage 6 は、同じ番号の項目の comm が eval-sandbox.sh と違えば、run の中の別のプロセスとして通す", async () => {
    // ホストの上で実行するので、PID 名前空間の値を別のものに上書きし、stage 6 と 7 のすべての行を ok にする。
    // PID 名前空間が別なら stage 7 はセッションの番号を比べないが、念のため番号も別のものにする。
    // ほかの stage はスタブが実行しないので、終了コードはこの stage の判定で決まる。
    const { result } = await sandbox(["--verify", "MARKER"], {
      env: {
        FAKE_BWRAP_MODE: "exec-processes",
        FAKE_BWRAP_SET_ENV: "HOST_COMM=not-this-shell HOST_PIDNS=pid:[0] HOST_SID=-1",
      },
    });
    expect(result.status, result.stdout).toBe(0);
    expect(result.stdout).toContain("stage7 own session: separate (ok)");
    expect(result.stdout).toContain("stage6 host PID namespace: separate (ok)");
    expect(result.stdout).toMatch(
      /^stage6 host process \d+: hidden \(ok; the pid belongs to .+ inside\)$/mu,
    );
  });

  test("$HOME の下のリポジトリを隠すマウントは、$HOME の tmpfs が覆うので、stage 5 はそのパスも確かめる", async () => {
    const { result, home } = await sandbox(["--verify", "MARKER"], {
      repoUnderHome: true,
      env: { FAKE_BWRAP_MODE: "exec-credentials" },
    });
    expect(result.stdout).toContain("stage5 home outside the allowlist: VISIBLE (FAIL)");
    expect(result.stdout).toContain(`    ${join(home, "projects")}\n`);
  });
});
