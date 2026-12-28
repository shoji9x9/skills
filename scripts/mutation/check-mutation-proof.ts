#!/usr/bin/env node
// ミューテーションテスト（mutation proof）を、何度でも実行できる形でチェックする。
//
// チェックの強度は「変異を当てたらテストが失敗した」ことで示す。これをテストファイルの冒頭の
// コメントに書くと、内容が古くなる。当時の主張が残るだけで、テストを直した時点から検証されなくなる。
// 実際に次の 3 通りの失敗があった（Issue #420）。
// 行単位のチェックで、分岐に含まれた変異を見逃した。変異が当たっていないのに、偽の生存を実証と読みかけた。
// テストを書き換えた後にもう一度測らず、記録だけが残った。
//
// そこで変異を `<テスト名>.mutations.json` のデータとして持ち、このスクリプトが
// 各変異について次の**両方**を確かめる。
//
//   1. 置換が実際に当たったこと（対象ファイル内の出現数が宣言どおりで、内容が変わったこと）
//   2. 宣言した assertion（テスト名）が**それだけ**落ちたこと
//
// 当たらなかった変異は成功として扱わず、FAIL にする（偽の生存をなくす）。合否は終了コードでは判定しない。
// 「対象のテストが実行され、狙ったテストが落ちたこと」で判定する
// （`.agents/rules/state-space-and-mutation-proof.md`）。
//
// 使い方:
//   node scripts/mutation/check-mutation-proof.ts                     # scripts/**/*.mutations.json を全部見る。
//   node scripts/mutation/check-mutation-proof.ts <spec.json> ...     # 指定したものだけを見る。
//   node scripts/mutation/check-mutation-proof.ts --only A,B          # id で絞る（開発中の 1 本だけを回す）。
//   node scripts/mutation/check-mutation-proof.ts --changed-since origin/main  # 差分に当たる宣言だけを見る（PR 用）。
//   node scripts/mutation/check-mutation-proof.ts --shard 2/4         # 選んだ変異を 4 分割した 2 番目だけを見る。
//                                                                     # CI の並列実行に使う。分け方は `assignShard` にある。
//   node scripts/mutation/check-mutation-proof.ts --list --shard 2/4  # 測る変異を出して、測らずに終わる（割り当ての確認用）。
//   node scripts/mutation/check-mutation-proof.ts --changed-since origin/main --plan-shards 12
//     起動するシャードの番号を `shards=[1,2,...]` で出して、測らずに終わる（上限 12）。
//     CI がシャードを起動する前に使う。決め方は `planShardCount` にある。
//
// **全件の実行は重い。** 1 変異ごとに、対象のテストファイルを 1 回実行する。
// ランナー自身を変異させる宣言（テストが入れ子で runner を起動する）が、全体の時間の 3 分の 2 を占める。
// 手元の実測では、98 変異 390 秒のうち `check-mutation-proof` の 23 変異が 255 秒だった。
// Issue #442 でスタブ化と `pnpm exec` の省略を入れる前は、95 変異 975 秒のうち 792 秒だった。
// そのため PR では `--changed-since` で差分に当たる宣言に絞り、
// **全件は定期実行**（`.github/workflows/mutation-proof.yml`）で測る。
//
// 終了コード: 0 = 全変異が実証できた / 1 = 実証できない変異がある / 2 = 使い方・宣言・前提の誤り
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  chmodSync,
  closeSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { constants as osConstants, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Node, SourceFile } from "typescript/ast";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

// catch で受けた値と JSON を、型の表明なしに読む helper。`scripts/lib` の同じ helper は import しない。
// テスト（`vitest を解決できなければ exit 2`）がこのファイルだけをリポジトリの外へコピーして起動するので、
// import があると解決に失敗して、確かめたい分岐に達しない。

/** catch で受けた値のメッセージ。Error でなければ `String(err)`。 */
function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** catch で受けた値の `code`（ENOENT など）。Error でないか `code` が無ければ undefined。 */
function errnoCode(err: unknown): unknown {
  return err instanceof Error && "code" in err ? err.code : undefined;
}

/** JSON の文字列を、`T` の形として読む（形は検証しない。読んだ側で確かめる）。 */
function parseJsonAs<T>(text: string): T {
  const value: unknown = JSON.parse(text);
  // oxlint-disable-next-line typescript/consistent-type-assertions -- JSON.parse の結果は形が分からないので、読む側が期待する形を宣言する。型の検査では外部の入力の形を表せない
  return value as T;
}

// `scripts/lib/is-array.ts` と同じ内容を持つ（`scripts/gates/packaging/copies/identical-copies.json` の組で一致を確かめる）。
// is-array:begin
// `Array.isArray` は `arg is any[]` なので、`unknown` の値を絞ると `any[]` になり、要素を読む処理で型の検査が外れる。
// `isArray` は、入力が `unknown` か `any` なら `unknown[]` に絞る。入力の union の配列の部分（`number[] | undefined` の
// `number[]`、`readonly` の配列、タプル）はそのまま保ち、配列でない側は入力から配列の部分を除いた型にする。
// 配列を含みうる型（`object`・`{}`・`Iterable<string>`）は、その型と `unknown[]` の交差にする。

/** `T` のうち配列の部分。`unknown` と `any` は `unknown[]`、配列を含みうる型は `unknown[]` との交差にする。 */
type ArrayPart<T> = 0 extends 1 & T
  ? unknown[]
  : unknown extends T
    ? unknown[]
    : T extends readonly unknown[]
      ? T
      : never[] extends T
        ? T & unknown[]
        : never;

/**
 * 型ガードの述語に使う形。述語の型は引数の型に代入できる必要がある（TS2677）。条件型のままでは
 * tsc がそれを確かめられないので、代入できる場合だけ `ArrayPart<T>` にする（具体的な型では常に代入できる）。
 */
type ArrayNarrowed<T> = ArrayPart<T> extends T ? ArrayPart<T> : never;

/** 配列か。配列なら、入力の型の配列の部分に絞る。 */
function isArray<T>(value: T): value is ArrayNarrowed<T> {
  return Array.isArray(value);
}
// is-array:end

const SPEC_DIR = "scripts";
const SPEC_SUFFIX = ".mutations.json";
// `check-mutation-proof.test.ts` が `scripts/` 直下に作る使い捨ての fixture。中の宣言はチェックの対象ではない
// （再帰で拾うと、テスト中に実行される runner が他のテストの fixture まで測る）。
const FIXTURE_PREFIX = "mutation-proof-fixture-";
// 実リポジトリの文書を読むテストは、名前にこの語を含める。
// このテストが変異を検出するかは、その時点の文書の中身で決まる。文書を書き換えるたびに検出の有無が変わり、
// 変異と関係なくミューテーションテストが失敗した（#372 で 3 回）。
// そこで `expect_failing` に書くことを禁じ、実行の結果でも落ちたかどうかを数えない。検出は合成した入力のテストで示す。
const REAL_REPO_MARK = "実リポジトリ";
const readsRealRepo = (name: string) => name.includes(REAL_REPO_MARK);

/** 読み込んで形を確かめた後の変異（`loadSpec` が返す）。 */
type Mutation = {
  id: string;
  why: string;
  file: string;
  target: string;
  find: string;
  replace: string;
  occurrences: number;
  expect: string[];
};
/** 読み込んで形を確かめた後の宣言（`loadSpec` が返す）。 */
type Spec = { specPath: string; testFile: string; testPath: string; mutations: Mutation[] };
/** 宣言ファイルの JSON。形は `loadSpec` が確かめるので、各項目は unknown で受ける。 */
type RawSpec = { test_file?: unknown; mutations?: unknown };
type RawMutation = {
  id?: unknown;
  why?: unknown;
  file?: unknown;
  find?: unknown;
  replace?: unknown;
  occurrences?: unknown;
  expect_failing?: unknown;
};
/** 宣言と、そのうち測る変異（`--only` と `--shard` で絞った後）。 */
type Plan = { spec: Spec; targeted: Mutation[] };
/** 宣言ごとの、テストファイルを 1 回実行する秒数の見積もり（`loadDurations` が返す）。 */
type Durations = { defaultSeconds: number; seconds: Map<string, number> };
/** 宣言 1 件の見積もり（`estimatePlans`）。`perRun` は 1 回の実行の秒数、`cost` は基準 run を含めた合計。 */
type Estimate = { plan: Plan; specRel: string; perRun: number; cost: number };
/** `--shard` で割り当てる単位。宣言 1 件か、重い宣言を変異で分けた一部。 */
type Piece = { plan: Plan; mutations: Mutation[]; cost: number };
/** 1 つのシャードに割り当てた分と、その見積もりの合計（秒）。 */
type Shard = { load: number; pieces: Piece[] };
/** `settleTarget` の分類。 */
type SettleState = "mutated" | "original" | "removed" | "foreign" | "unrestored";
/** テストファイルを 1 回実行した結果（`runTests`）。 */
type RunResult =
  | { ran: false; reason: string; timedOut?: true }
  | { ran: true; results: Map<string, string>; failed: Set<string> };
/** vitest の JSON レポータの結果のうち、`runTests` が読む部分。 */
type VitestReport = {
  testResults?: { assertionResults?: { fullName: string; status: string }[] }[];
};
/** 1 変異の判定（`proveMutation`）。 */
type ProveResult =
  | { ok: false; reason: string; timedOut?: true }
  | { ok: true; failed: string[]; ignored: string[] };

/**
 * `dir` 配下の宣言ファイルを再帰で集める（役割ごとのサブディレクトリに置くため。Issue #514）。
 * `mutations-declaration.test.ts` が同じ探索をコピーしている（このファイルは import 時に `main()` が実行されるので共有できない）。
 */
function findSpecs(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === "node_modules" || entry.name.startsWith(FIXTURE_PREFIX)
        ? []
        : findSpecs(path);
    }
    return entry.isFile() && entry.name.endsWith(SPEC_SUFFIX) ? [path] : [];
  });
}

function die(message: string): never {
  console.error(`mutation-proof: ${message}`);
  process.exit(2);
}

// **このチェックは作業ツリーを書き換えて戻す。** 並行して実行する（別の mutation-proof、
// 同時に実行されるテスト）と、相手が変異を当てている最中のファイルを読んで**無関係な失敗**が出る
// （実測: 並行実行中に集計スクリプトのテストが 1 本落ちた）。ロックで、同時に 1 つだけ実行されるようにする。
// **状態ファイルは `/tmp` に置かない。** `os.tmpdir()`（1777）は同一ホストの別ユーザーも書けるうえ、
// パスは repoRoot から決定論的に導けるので**先に作っておける**。ロックを先取りされれば実行を止められ、
// 復元情報を植え付けられれば次回起動が任意のファイルを上書きしてしまう（実測で確認された攻撃の方法）。
// 作業ツリー内の自分が所有するディレクトリ（`node_modules/.cache/`。vitest を `node_modules` から解決する以上必ず在る）へ置く。
// worktree ごとに `node_modules` が分かれるので、ハッシュで取り合う問題も起きない。
const stateDir = join(repoRoot, "node_modules", ".cache", "mutation-proof");
const lockPath = process.env.MUTATION_PROOF_LOCK ?? join(stateDir, "lock");
let lockHeld = false;

/**
 * pid を書いた一時ファイル `staging` を、`linkSync` でロックとして公開する。ロックが既にあれば EEXIST を投げる。
 * 公開できた後の一時ファイルの後片付けは、失敗しても出力するだけで、例外を投げない。
 */
function publishLock(staging: string) {
  writeFileSync(staging, `${process.pid}\n`);
  linkSync(staging, lockPath); // 既にあれば EEXIST（アトミック）
  // **公開できた時点で所有を記録する。** staging の後片付けの失敗で catch へ落ちると、
  // ロックは公開済みなのに `lockHeld` が false のままで解放されず、しかも
  // 「ロックを作れない」という実態と違う理由で終わる。
  lockHeld = true;
  try {
    unlinkSync(staging);
  } catch (cleanupErr) {
    console.error(
      `mutation-proof: 一時ファイルを消せなかった（${staging}）: ${errorMessage(cleanupErr)}`,
    );
  }
}

/** 公開に失敗した一時ファイルを消す。作れていなければ何もしない。 */
function discardStaging(staging: string) {
  try {
    unlinkSync(staging);
  } catch {
    /* 作れていなければ消すものが無い */
  }
}

/**
 * ロックを取る。取れなければ、生きている持ち主がいるか、競合が続いたときに exit 2 で止める。
 *
 * **pid を書き終えてから公開する。** `openSync(wx)` → `writeFileSync` の 2 ステップだと、
 * 作成した直後の短い間はロックが**空**になる。そこに入った 2 本目は「pid が読めない＝残骸」と判定し、
 * 生きている持ち主のロックを奪える。`Number("")` は NaN ではなく 0 なので、`pid > 0` が false になる。
 * 一時ファイルへ pid を書いてから `linkSync` で公開すると、公開されたロックは常に pid を持つ。
 */
function takeLock() {
  mkdirSync(dirname(lockPath), { recursive: true });
  const staging = `${lockPath}.${process.pid}.staging`;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      publishLock(staging);
      return;
    } catch (err) {
      discardStaging(staging);
      if (errnoCode(err) !== "EEXIST") {
        die(`ロックを作れない（${lockPath}）: ${errorMessage(err)}`);
      }
      const pid = readLockPid();
      if (Number.isInteger(pid) && pid > 0 && alive(pid)) {
        die(
          `別の実行（pid ${pid}）が作業ツリーへ変異を当てている最中。` +
            `終わるまで待つ（この検査は同時に実行できない）。ロック: ${lockPath}`,
        );
      }
      stealStaleLock();
    }
  }
  die(`ロックの取得が競合した（${lockPath}）。時間を置いて再実行する`);
}

/** ロックに書かれた持ち主の pid。持ち主が消した直後で読めなければ NaN。 */
function readLockPid(): number {
  // **読み取りも失敗しうる。** EEXIST を受けてから、持ち主が `releaseLock()` で unlink するまでの間に
  // 読むと ENOENT を投げる。takeLock の `catch` の中から呼ぶので、ここで受けないと未処理例外になる。終了コード 1 は
  // 「実証できない変異がある」の意味なので、一時的な競合が、誤って実証の失敗と判定される。
  // 読めなかったロックは残骸として扱い、次の試行に回す。
  try {
    return Number(readFileSync(lockPath, "utf8").trim());
  } catch (readErr) {
    if (errnoCode(readErr) !== "ENOENT") {
      die(`ロック（${lockPath}）を読めない: ${errorMessage(readErr)}`);
    }
    return NaN;
  }
}

/** 生きていないプロセスのロック（残骸）を奪う。 */
function stealStaleLock(): void {
  // **奪うのは `renameSync` で行う**。`unlinkSync` だと、
  // 同じ残骸を読んだ 2 本が「先に貼り直した側の**生きた**ロック」を消してしまい、両方が同時に
  // 作業ツリーへ変異を当てる（ロックが防ぐはずの状態そのもの）。rename は勝者が 1 本に決まり、
  // 負けた側は ENOENT を受けて次の試行に進む。
  try {
    const stale = `${lockPath}.stale.${process.pid}`;
    renameSync(lockPath, stale);
    unlinkSync(stale);
  } catch {
    /* 別の実行が先に奪った（ENOENT）。次の試行で EEXIST か取得成功になる */
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return errnoCode(err) === "EPERM";
  }
}

/** ロックの持ち主が生きているか（`--list` の知らせに使う。持ち主が死んだ残骸のロックでは知らせない）。 */
function lockOwnerAlive(): boolean {
  // 知らせるためだけに読むので、読めないロック（無い・権限が無い）は持ち主がいないものとして扱う。
  let text: string;
  try {
    text = readFileSync(lockPath, "utf8");
  } catch {
    return false;
  }
  const pid = Number(text.trim());
  return Number.isInteger(pid) && pid > 0 && alive(pid);
}

function releaseLock() {
  if (!lockHeld) return;
  lockHeld = false;
  try {
    unlinkSync(lockPath);
  } catch {
    /* すでに消えていれば何もしない */
  }
}

// 実行中に作った一時ディレクトリ。`die()`（`process.exit`）は finally を飛ばすので、
// exit ハンドラからも片付ける。
const tempDirs = new Set<string>();

// 変異を当てている間だけ置く復元情報。プロセスが殺されて（SIGKILL・電源断・端末の Ctrl-C）
// 復元が実行されなかった場合に、**次回起動で作業ツリーを元へ戻す**ための記録。
const recoveryPath = `${lockPath}.recovery.json`;

function writeRecovery(target: string, before: string, after: string) {
  mkdirSync(dirname(recoveryPath), { recursive: true });
  writeFileSync(recoveryPath, JSON.stringify({ file: target, before, after }));
}

function clearRecovery() {
  try {
    unlinkSync(recoveryPath);
  } catch {
    /* 無ければ消すものが無い */
  }
}

/**
 * 変異を当てた（または当てようとした）対象を、今の内容で分類して後始末する。
 * 実行の後（proveMutation の finally）・exit ハンドラ（restorePending）・次回起動（recoverFromInterrupted）の 3 か所で使う。
 * 分類ごとの扱いをここ 1 か所で決め、呼び出し側は結果をどう報告するか（止めるか・続けるか）だけを決める。
 *
 * | 分類       | 今の内容                     | 扱い                                         |
 * | ---------- | ---------------------------- | -------------------------------------------- |
 * | mutated    | 自分が書いた変異のまま       | 元の内容を書き戻し、確かめてから復元情報を消す |
 * | original   | 元の内容（書く前の失敗・外で戻された） | 書き込まず、復元情報を消す            |
 * | removed    | 消されている                 | 作り直さず、復元情報を残す（次回起動も止まる） |
 * | foreign    | どちらでもない（外からの編集） | 書き込まず、復元情報を残す（次回起動も止まる） |
 * | unrestored | 書き戻したのに一致しない     | 復元情報を残す                               |
 */
/** 対象の今の内容。消されていれば null（存在の確認と読み込みを分けると、その間に消されたときに例外になる）。 */
function readOrNull(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch (err) {
    if (errnoCode(err) === "ENOENT") return null;
    throw err;
  }
}

/** シンボリックリンクを解決したパス real が、リポジトリ（これも解決した）の中にあるか。 */
let realRepoRoot: string | null = null;
function insideRepo(real: string): boolean {
  realRepoRoot ??= realpathSync(repoRoot);
  return real.startsWith(`${realRepoRoot}/`);
}

/** replaceContent が対象の隣に作る一時ファイルのパス。次回の起動が、中断で残ったものを同じ形で探す。 */
const TMP_INFIX = ".mutation-proof-";
const TMP_SUFFIX = ".tmp";
function tmpPathOf(real: string, pid: number): string {
  return `${real}${TMP_INFIX}${pid}${TMP_SUFFIX}`;
}

/**
 * 中断（SIGKILL など）で残った一時ファイルを消す。一時ファイルは復元情報があるときにだけ作るので、
 * 復元情報の対象の隣だけを探す。ロックを取った後に呼ぶので、他の実行が書き込み中のものは無い。
 */
function removeStrayTmp(target: string) {
  let real: string;
  try {
    real = realpathSync(target);
  } catch {
    // 対象が消されていても、隣の一時ファイルは消す。境界を正しく判定するため、親のディレクトリは解決する。
    try {
      real = join(realpathSync(dirname(target)), basename(target));
    } catch {
      return; // 親のディレクトリも無ければ、一時ファイルも無い
    }
  }
  // シンボリックリンクを解決した先がリポジトリ外なら、そのディレクトリのファイルは消さない（植え付けた復元情報を疑う）。
  if (!insideRepo(real)) {
    console.error(
      `mutation-proof: 一時ファイルを探す先がリポジトリ外なので探さない（${dirname(real)}）`,
    );
    return;
  }
  const dir = dirname(real);
  const prefix = `${basename(real)}${TMP_INFIX}`;
  // 名前の pid が生きていれば、別の実行（別のロックを指定したもの）が書き込み中なので消さない。
  const isStray = (n: string) => {
    if (!n.startsWith(prefix) || !n.endsWith(TMP_SUFFIX)) return false;
    const pid = n.slice(prefix.length, -TMP_SUFFIX.length);
    return /^\d+$/.test(pid) && !alive(Number(pid));
  };
  let names: string[];
  // 一時ファイルの掃除は書き戻しの前提ではないので、失敗しても書き戻しへ進む。残ったことは出力に残す。
  try {
    names = readdirSync(dir);
  } catch (err) {
    console.error(
      `mutation-proof: 一時ファイルを探せない（${dir}）: ${errorMessage(err)}。残っていれば手で消す`,
    );
    return;
  }
  for (const name of names.filter(isStray)) {
    try {
      rmSync(join(dir, name), { force: true });
      console.error(`mutation-proof: 前回の中断で残った一時ファイルを消した（${join(dir, name)}）`);
    } catch (err) {
      console.error(
        `mutation-proof: 一時ファイルを消せない（${join(dir, name)}）: ${errorMessage(err)}。手で消す`,
      );
    }
  }
}

/**
 * 対象の内容を置き換える。同じディレクトリの一時ファイルに書いてから rename するので、対象は書く前か書いた後の
 * 内容のどちらかになり、途中の内容にはならない。
 * writeFileSync で直接書くと、先に切り詰めるので、途中で失敗する（ENOSPC など）と元でも変異でもない内容が残る。
 * その内容は settleTarget から見ると外からの編集と区別できず、自分の書き込みの失敗を「変異の外から書き換えられた」
 * と案内していた（PR #585 のレビュー、Issue #586）。呼び出し側で失敗を見分けるのではなく、その状態を作らない。
 *
 * rename は対象を新しいファイルに差し替えるので、writeFileSync が保っていたものを、ここで保つ。
 * モードは元のファイルからコピーする（実行ビットを持つ `.sh` を変異させる宣言がある）。シンボリックリンクは、
 * リンクを差し替えずにリンク先へ書く。ハードリンクを持つ対象は、差し替えるとリンクが切れるので変異させない。
 * 所有者と拡張属性は保たない。対象のディレクトリに書き込めなければ、一時ファイルを作れずに失敗する。
 * 読み取り専用の対象も、ディレクトリに書き込めれば差し替えられる（直接書いていたときは EACCES で失敗した）。
 */
function replaceContent(path: string, data: string) {
  const real = realpathSync(path);
  // 書き換え先の境界は、シンボリックリンクを解決した後のパスで確かめる（解決前だけを見ると、リポジトリ内のリンクを
  // 通してリポジトリ外の実体を書き換えられる）。
  if (!insideRepo(real))
    throw new Error(`書き換え先 ${real} がリポジトリ外（シンボリックリンクの先を疑う）`);
  const stat = statSync(real);
  if (stat.nlink > 1) {
    throw new Error(`${real} はハードリンクを持つ（差し替えるとリンクが切れるので、変異させない）`);
  }
  const tmp = tmpPathOf(real, process.pid);
  try {
    // 自分の pid の一時ファイルは、同じ pid だった前の実行の残骸か、置かれたものである（自分は作ってすぐ rename する）。
    // 先に消してから新しく作る（"wx"）。シンボリックリンクなら、リンクそのものを消し、リンク先へは書かない。
    rmSync(tmp, { force: true });
    writeFileSync(tmp, data, { flag: "wx" });
    chmodSync(tmp, stat.mode & 0o7777);
    renameSync(tmp, real);
  } catch (err) {
    // 書きかけの一時ファイルを作業ツリーに残さない（消せなくても、元の例外を返す）。
    try {
      rmSync(tmp, { force: true });
    } catch (rmErr) {
      // 変異の書き込みの失敗では、この後の照合が復元情報を消すので、次回の起動も消さない。消せないことを出す。
      console.error(
        `mutation-proof: 一時ファイルを消せない（${tmp}）: ${errorMessage(rmErr)}。手で消す`,
      );
    }
    throw err;
  }
}

function settleTarget(path: string, before: string, after: string): SettleState {
  const current = readOrNull(path);
  if (current === after) {
    // **変異後の内容と一致したときだけ戻す。** 「変異が残っている」と「人が直してさらに編集した」を
    // 区別せず上書きすると、無関係な編集を消して「変異を戻した」と事実でないログを出す（実測）。
    // 書き戻しが失敗しても対象は変異のまま残るので、次回の起動が自分の変異として戻せる。
    replaceContent(path, before);
    // **検証を通ってから復元情報を消す**。先に消すと、記録が要るまさにその場合
    //（書き戻したのに内容が一致しない）に次回起動が回収できない。
    if (readFileSync(path, "utf8") !== before) return "unrestored";
    clearRecovery();
    return "mutated";
  }
  if (current === before) {
    clearRecovery();
    return "original";
  }
  // 消されていても作り直さない。意図した削除（git rm・ブランチの切り替え）を警告なしに戻すことになり、
  // 作り直すとファイルのモードや親ディレクトリも元に戻らない（PR #585 のレビュー）。
  return current === null ? "removed" : "foreign";
}

/** 書き戻さずに止める分類のメッセージ。3 か所（finally・exit ハンドラ・次回起動）で同じものを使う。 */
const UNSETTLED: Partial<Record<SettleState, string>> = {
  removed: `が消された。作り直さずに止める。元の内容は復元情報（${recoveryPath}）の before にある`,
  foreign: `が変異の外から書き換えられた。上書きせずに止める。内容を確かめ、変異（復元情報: ${recoveryPath} の after）が残っていれば手で戻す`,
  unrestored: `を復元できなかった。手で戻す（復元情報: ${recoveryPath}）`,
};

/** 前回の中断で変異が残っていれば戻す（ロックを取った後・宣言を読む前に呼ぶ）。 */
function recoverFromInterrupted() {
  if (!existsSync(recoveryPath)) return;
  let saved: { file?: unknown; before?: unknown; after?: unknown } | null;
  try {
    saved = parseJsonAs<typeof saved>(readFileSync(recoveryPath, "utf8"));
  } catch (err) {
    die(
      `前回の中断の復元情報を読めない（${recoveryPath}）: ${errorMessage(err)}。手で作業ツリーを確かめる`,
    );
  }
  if (
    typeof saved?.file !== "string" ||
    typeof saved?.before !== "string" ||
    typeof saved?.after !== "string"
  ) {
    die(`前回の中断の復元情報が不正である（${recoveryPath}）。手で作業ツリーを確かめる`);
  }
  // **書き戻し先はリポジトリ内に限る**（宣言の `file` と同じ扱い）。植え付けられた記録で
  // リポジトリ外のファイルを上書きしない。
  const target = resolve(saved.file);
  if (!target.startsWith(repoRoot + "/")) {
    die(`復元情報の書き戻し先がリポジトリ外（${target}）。植え付けを疑い、記録を消して調べる`);
  }
  let state: SettleState;
  try {
    removeStrayTmp(target);
    state = settleTarget(target, saved.before, saved.after);
  } catch (err) {
    // 書き戻しの失敗（ENOSPC・EACCES・ハードリンクなど）も環境の誤りとして exit 2 にする（捕捉しないと exit 1）。
    // 復元情報は消していないので、原因を取り除いて起動し直せば、同じ照合からやり直せる。
    die(
      `前回の中断で残った変異を戻せない（${target}）: ${errorMessage(err)}。原因を取り除いてから起動し直す`,
    );
  }
  if (state === "original") {
    console.error(`mutation-proof: 前回の中断で残った変異は無かった（${target}）`);
  } else if (state === "mutated") {
    console.error(`mutation-proof: 前回の中断で残っていた変異を戻した（${target}）`);
  } else {
    die(
      `復元情報と作業ツリーが食い違う: 前回の中断の後に ${target} ${UNSETTLED[state]}。` +
        `自動では戻さないので、内容を確かめてから ${recoveryPath} を消す`,
    );
  }
}

// 変異を当てている最中のファイル。中断（Ctrl-C・SIGTERM）でも必ず戻す。
// 戻せないまま終わると、変異したワークフローやスクリプトが作業ツリーに残る。
let pending: { path: string; content: string; mutated: string } | null = null;

function cleanupTempDirs() {
  for (const dir of tempDirs) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* 消せなければ諦める（一時ディレクトリなので害は蓄積だけ） */
    }
  }
  tempDirs.clear();
}

/**
 * 終了の途中（`die()` など finally を通らない終わり方）で、当てた変異を戻す。
 * 扱いは settleTarget で決める。ここでは結果を出さずに終わるので、元の内容に戻っていれば何も言わない。
 */
function restorePending() {
  if (!pending) return;
  const { path, content, mutated } = pending;
  pending = null;
  try {
    const state = settleTarget(path, content, mutated);
    if (state in UNSETTLED) console.error(`mutation-proof: 実行中に ${path} ${UNSETTLED[state]}`);
  } catch (err) {
    // 書き戻しの失敗では対象は書く前の内容（変異）のまま残り、復元情報も消していないので、次回の起動が照合して戻す。
    console.error(
      `mutation-proof: ${path} を後始末できない: ${errorMessage(err)}。次回の起動が復元情報（${recoveryPath}）で照合する`,
    );
  }
}

// **SIGTERM・SIGINT・SIGHUP を受けても、その場では終わらない。** 変異を戻してから、128 + signal の番号で終わる。
// テストが中で起動した入れ子のランナーは、外側のランナーが時間切れでテストのプロセスグループに送る SIGTERM を受ける。
// そこで既定の動作（その場で終わる）のままだと、入れ子のランナーが当てた変異が作業ツリーに残る。
//
// テストは `spawnSync` で待つので、届いた signal の JS コールバックは、スタックが空くまで実行されない（最小プローブで実測）。
// 中断は 2 か所で知る。1 つは、テストのプロセスグループも同じ signal を受け、包む側のプロセスが知らせてきたとき（`runTests`）。
// もう 1 つは、このハンドラが実行されたときで、変異ごとの測定の合間に `setImmediate` で待って実行させる（`yieldToSignals`）。
// ハンドラは自分で終わる。測定に入る前に main が戻るとき（`--list`・測る宣言が無いとき）でも、0 で終わらないようにする。
// ハンドラが実行されるのはスタックが空のときだけで、そのとき当てている変異は無いので、終わっても変異は残らない。
// ランナーの PID だけに signal を送ったときは、実行中のテストファイルが終わってから（上限は `IDLE_TIMEOUT_MS`）終わる。
//
// SIGKILL などで変異が残る可能性は、**次回起動時の復元**で受ける（`recoveryPath`）。
let interruptedBy: "SIGTERM" | "SIGINT" | "SIGHUP" | null = null;
for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
  process.on(signal, () => {
    interruptedBy ??= signal;
    exitIfInterrupted();
  });
}

/** signal を受けていれば、当てた変異を戻して（exit ハンドラ）、128 + signal の番号で終わる。 */
function exitIfInterrupted() {
  if (interruptedBy === null) return;
  console.error(`mutation-proof: ${interruptedBy} を受けたので、変異を戻して終わる`);
  process.exit(128 + osConstants.signals[interruptedBy]);
}

/** 届いた signal のハンドラを実行させてから、受けていれば終わる。 */
async function yieldToSignals() {
  await new Promise((resolve) => setImmediate(resolve));
  exitIfInterrupted();
}

process.on("exit", () => {
  restorePending();
  cleanupTempDirs();
  releaseLock();
});

/** `--only` を除いた位置引数と id フィルタを返す。 */
function parseArgs(argv: string[]) {
  const files: string[] = [];
  let only: Set<string> | null = null;
  let changedSince: string | null = null;
  let shard: { index: number; total: number } | null = null;
  let list = false;
  let planMax: number | null = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--only") {
      only = parseOnly(argv[++i]);
    } else if (arg === "--changed-since") {
      changedSince = parseChangedSince(argv[++i]);
    } else if (arg === "--list") {
      list = true;
    } else if (arg === "--shard") {
      shard = parseShard(argv[++i]);
    } else if (arg === "--plan-shards") {
      planMax = parsePlanMax(argv[++i]);
    } else if (arg === "--help" || arg === "-h") {
      printUsage();
    } else if (arg.startsWith("-")) {
      die(`不明な引数: ${arg}`);
    } else {
      files.push(arg);
    }
  }
  rejectWithPlan(planMax, shard !== null || list);
  return { files, only, changedSince, shard, list, planMax };
}

/** `--plan-shards` は、分けた後の指定（`--shard`・`--list`）と併用しない。 */
function rejectWithPlan(planMax: number | null, combined: boolean) {
  if (planMax !== null && combined) {
    die("--plan-shards と --shard・--list は併用しない（シャード数を決める前の指定である）");
  }
}

/** `--plan-shards` の値（シャード数の上限）を読む。GitHub Actions の matrix が作れるジョブの数（256）までにする。 */
function parsePlanMax(value: string | undefined): number {
  const max = Number(value);
  if (!/^[1-9]\d*$/.test(value ?? "") || max > 256) {
    die(`--plan-shards はシャード数の上限を 1〜256 の整数で指定する: ${value ?? "(値がない)"}`);
  }
  return max;
}

/** `--changed-since` の値（ref）を読む。 */
function parseChangedSince(value: string | undefined): string {
  if (!value) die("--changed-since に ref がない");
  return value;
}

/** `--only` の値（カンマ区切りの id）を読む。 */
function parseOnly(value: string | undefined): Set<string> {
  if (!value) die("--only に値がない");
  const only = new Set(value.split(",").filter(Boolean));
  if (only.size === 0) die("--only の値が空");
  return only;
}

function printUsage(): never {
  console.log(
    "usage: node scripts/mutation/check-mutation-proof.ts [<spec.json>...] [--only <id,...>] [--changed-since <ref>] [--shard <i>/<N>] [--list] [--plan-shards <max>]",
  );
  process.exit(0);
}

/**
 * `--shard i/N` を読む（1 始まり）。**範囲外・非整数は前提の誤りにする**。
 * 警告なしに 0 件のシャードにすると、どのシャードも測らない変異が出ても、全ジョブが成功する。
 */
function parseShard(value: string | undefined): { index: number; total: number } {
  const m = /^([1-9]\d*)\/([1-9]\d*)$/.exec(value ?? "");
  if (!m) die(`--shard は <i>/<N>（1 以上の整数）で指定する: ${value ?? "(値がない)"}`);
  const index = Number(m[1]);
  const total = Number(m[2]);
  // 桁の大きい値は Number で丸まり、i > N でも比較を通って 0 件のシャードになる（例: 9007199254740993/9007199254740992）。
  if (!Number.isSafeInteger(index) || !Number.isSafeInteger(total)) {
    die(`--shard の値が大きすぎる（安全な整数の範囲外）: ${value}`);
  }
  if (index > total) die(`--shard の i が N を超えている: ${value}`);
  return { index, total };
}

/**
 * 宣言ごとの、テストファイルを 1 回実行する秒数の見積もり（`--shard` の割り当てと、`--plan-shards` のシャード数の決定にだけ使う）。
 * `scripts/mutation/mutation-durations.json` が持つ。見積もりが古くても、シャードの数と所要時間の釣り合いが悪くなるだけで、
 * 測る変異の集合は変わらない（どの変異も、ちょうど 1 つのシャードに入る）。
 * どのシャードも同じ見積もりから同じ割り当てを計算するので、読めない・不正な見積もりは前提の誤り（exit 2）にする。
 * `MUTATION_PROOF_DURATIONS` で差し替えられる（**テスト用の seam**。使ったら必ず出力する）。
 */
const DURATIONS_FILE = "scripts/mutation/mutation-durations.json";
function loadDurations(): Durations {
  const injected = process.env.MUTATION_PROOF_DURATIONS;
  if (injected !== undefined) {
    console.error(`所要時間の見積もり: MUTATION_PROOF_DURATIONS=${injected}（テスト用の注入）`);
  }
  // 相対パスは、宣言のパスと同じくリポジトリのルートから解決する（cwd に依らない）。
  const path = resolve(repoRoot, injected ?? DURATIONS_FILE);
  let parsed: { default_seconds?: unknown; seconds_per_run?: unknown };
  try {
    parsed = parseJsonAs<typeof parsed>(readFileSync(path, "utf8"));
  } catch (err) {
    die(`所要時間の見積もり（${path}）を読めない: ${errorMessage(err)}`);
  }
  const positive = (value: unknown): value is number & { readonly __positive: true } =>
    typeof value === "number" && Number.isFinite(value) && value > 0;
  if (typeof parsed !== "object" || parsed === null || isArray(parsed)) {
    die(`所要時間の見積もり（${path}）が JSON オブジェクトでない`);
  }
  if (!positive(parsed.default_seconds)) {
    die(`所要時間の見積もり（${path}）の default_seconds が正の数でない`);
  }
  const perRun = parsed.seconds_per_run;
  if (typeof perRun !== "object" || perRun === null || isArray(perRun)) {
    die(`所要時間の見積もり（${path}）の seconds_per_run がオブジェクトでない`);
  }
  const seconds = new Map<string, number>();
  const entries: [string, unknown][] = Object.entries(perRun);
  for (const [spec, value] of entries) {
    if (!positive(value)) die(`所要時間の見積もり（${path}）の ${spec} が正の数でない`);
    seconds.set(spec, value);
  }
  return { defaultSeconds: parsed.default_seconds, seconds };
}

/**
 * `--shard i/N` の割り当て。i 番目のシャードが測る変異を、宣言ごとに返す（`plans` と同じ並び）。
 *
 * **宣言を単位に割り当てる**（Issue #607）。基準 run（変異を入れずにテストを 1 回実行する分）は、宣言を受け持つ
 * シャードごとに実行される。変異を通し番号で配ると、どのシャードもほぼすべての宣言を受け持ち、基準 run を
 * シャードの数だけ繰り返していた（Issue #607 の時点の全件の run で、6 シャードの合計の約 2 割）。
 *
 * 宣言の所要時間は、テストファイルを 1 回実行する秒数 t の (変異の数 + 1) 倍と見積もる（基準 run を含む）。
 * 1 シャードの目安（全体の見積もり ÷ N）を超える宣言だけを、変異で分ける。分けた一部ごとに基準 run を測るので、
 * 一部の見積もり（一部の変異の数 + 1）× t が目安に収まる数に分ける。ただし、シャードの数より多くは分けない。
 * 1 件ずつにしても一部は 2t になる。そのため t が目安の半分を超える宣言と、分ける数をシャードの数で抑えた宣言では、一部が目安を超えうる。
 * そのうえで、見積もりの大きい順に、その時点で見積もりの合計が最も小さいシャードへ割り当てる（同じなら番号の小さいほう）。
 * どのシャードも同じ入力から同じ割り当てを計算するので、N 本を合わせるとちょうど全件になる。
 */
function assignShard(
  plans: Plan[],
  shard: { index: number; total: number },
  durations: Durations,
): Mutation[][] {
  const whole = estimatePlans(plans, durations);
  const shards = distribute(whole, shard.total);
  const pieces = shards.flatMap((s) => s.pieces);
  for (const { plan, specRel } of whole) {
    const parts = pieces.filter((p) => p.plan === plan).length;
    if (parts > 1) {
      console.log(`分割: ${specRel}（${plan.targeted.length} 変異）を ${parts} 個に分ける`);
    }
  }
  const loads = shards.map(({ load }) => load);
  const mine = new Set(shards[shard.index - 1].pieces.flatMap(({ mutations }) => mutations));
  console.log(
    // 全体は、分けた一部の基準 run を含めた合計（シャードの見積もりの合計と一致する）。
    `見積もり: 全体 ${loads.reduce((sum, load) => sum + load, 0).toFixed(0)} 秒、このシャード ${loads[shard.index - 1].toFixed(0)} 秒` +
      `（最大のシャード ${Math.max(...loads).toFixed(0)} 秒）`,
  );
  return plans.map((plan) => plan.targeted.filter((m) => mine.has(m)));
}

/** 宣言を `total` 個のシャードに分けた結果を、シャードの番号順に返す（分け方は `assignShard` の説明にある）。 */
function distribute(whole: Estimate[], total: number): Shard[] {
  // 見積もりが同じものは、作った順（宣言の並びと、分けた一部の順）を保つ（sort は安定）。宣言の並びはどのシャードも同じなので、
  // パスやロケールで比べ直さない（`localeCompare` は LANG で、絶対パスは worktree ごとに変わる）。
  const order = (a: Piece, b: Piece) => b.cost - a.cost;
  const shards = Array.from({ length: total }, (): Shard => ({ load: 0, pieces: [] }));
  for (const piece of splitPieces(whole, total).sort(order)) {
    let target = shards[0];
    for (const shard of shards) if (shard.load < target.load) target = shard;
    target.load += piece.cost;
    target.pieces.push(piece);
  }
  return shards;
}

/**
 * PR の CI で、1 シャードが変異を測る時間の目標（秒）。
 * 1 シャードの準備（checkout・mise・依存の導入）は CI の実測で 15〜20 秒かかる。目標をそれより十分に長くし、準備のためだけのジョブを増やさない。
 */
const SHARD_TARGET_SECONDS = 120;

/**
 * 起動するシャードの数を決める。最大のシャードの見積もりが目標（`SHARD_TARGET_SECONDS`）に収まる最小の数にする。
 * `max` まで増やしても収まらなければ、最大のシャードの見積もりが最も小さくなる数のうち、最小のものにする
 * （1 件の変異が目標を超える宣言では、それ以上増やしても速くならない）。
 * 見積もりが誤っていても、測る変異の集合は変わらない。ただし、見積もりが実際の 10 分の 1 ほどまで短いと、シャードが足りず、
 * ci.yml のシャードの timeout に届いて必須チェックが失敗する。そのときは見積もりを更新する。
 */
function planShardCount(plans: Plan[], max: number, durations: Durations): number {
  const whole = estimatePlans(plans, durations);
  let best = { count: 1, worst: Infinity };
  for (let count = 1; count <= max; count++) {
    const worst = Math.max(...distribute(whole, count).map(({ load }) => load));
    if (worst < best.worst) best = { count, worst };
    if (worst <= SHARD_TARGET_SECONDS) break;
  }
  const mutations = plans.reduce((n, p) => n + p.targeted.length, 0);
  console.log(
    `選んだ変異 ${mutations} 件を ${best.count} シャードで測る（上限 ${max}、最大のシャードの見積もり ${best.worst.toFixed(0)} 秒）`,
  );
  return best.count;
}

/**
 * 起動するシャードの番号を、GitHub Actions の matrix に渡す JSON の配列で出す。
 * 差分に当たる宣言が無ければ（`specs` が null）、空の配列にする。
 */
function printShards(specs: Spec[] | null, only: Set<string> | null, max: number) {
  const count =
    specs === null ? 0 : planShardCount(buildPlans(specs, only).plans, max, loadDurations());
  console.log(`shards=${JSON.stringify(Array.from({ length: count }, (_, i) => i + 1))}`);
}

/**
 * 測る変異がある宣言ごとに、テストファイルを 1 回実行する秒数と、基準 run を含めた見積もりを返す（`plans` の並び）。
 * 見積もりが無い宣言は `durations.defaultSeconds` で見積もり、その一覧を出力する。
 */
function estimatePlans(plans: Plan[], durations: Durations): Estimate[] {
  const unknown: string[] = [];
  const whole = plans
    .filter((plan) => plan.targeted.length > 0)
    .map((plan) => {
      const specRel = relative(repoRoot, plan.spec.specPath);
      let perRun = durations.seconds.get(specRel);
      if (perRun === undefined) {
        unknown.push(specRel);
        perRun = durations.defaultSeconds;
      }
      const cost = (plan.targeted.length + 1) * perRun;
      return { plan, specRel, perRun, cost };
    });
  if (unknown.length) {
    console.log(
      `所要時間の見積もりが無い宣言 ${unknown.length} 件は、1 回 ${durations.defaultSeconds} 秒と見積もる: ${unknown.join(", ")}`,
    );
  }
  return whole;
}

/**
 * 1 シャードの目安（全体の見積もり ÷ `total`）を超える宣言を、変異で分けた一部にする（分け方は `assignShard` の説明にある）。
 * 目安に収まる宣言は、1 つの一部のまま返す。
 */
function splitPieces(whole: Estimate[], total: number): Piece[] {
  const budget = whole.reduce((sum, { cost }) => sum + cost, 0) / total;
  const pieces: Piece[] = [];
  for (const { plan, perRun, cost } of whole) {
    const n = plan.targeted.length;
    // 一部に入れられる変異の数（基準 run の 1 回分を除く）。t が目安の半分を超えるときも、1 件ずつには分ける。
    // シャードの数より多くは分けない。余った一部は同じシャードに入って 1 回の基準 run にまとまるので速くならず、
    // 見積もり（loads）だけが基準 run を一部の数だけ数えて偏る
    // （宣言が 1 件だけ選ばれた PR では、目安がその宣言の 1/N になり、上限が無いと変異の数まで分けてしまう）。
    const perPart = Math.max(1, Math.floor(budget / perRun) - 1);
    const parts = cost > budget ? Math.min(n, total, Math.ceil(n / perPart)) : 1;
    for (let part = 0, start = 0; part < parts; part++) {
      // 先頭の (n % parts) 個に 1 件ずつ多く持たせる。
      const size = Math.floor(n / parts) + (part < n % parts ? 1 : 0);
      const mutations = plan.targeted.slice(start, start + size);
      start += size;
      pieces.push({ plan, mutations, cost: (size + 1) * perRun });
    }
  }
  return pieces;
}

/** 宣言ファイルの一覧。**0 件は成功として扱わない**（チェックが何も見なかっただけの成功を根拠にしない）。 */
function specPaths(files: string[]): string[] {
  const found = files.length
    ? files.map((f) => (isAbsolute(f) ? f : resolve(repoRoot, f)))
    : findSpecs(join(repoRoot, SPEC_DIR)).sort();
  if (found.length === 0) die(`${SPEC_DIR}/**/*${SPEC_SUFFIX} が 1 件も無い`);
  for (const p of found) {
    if (!existsSync(p)) die(`宣言ファイルが無い: ${p}`);
  }
  return found;
}

/**
 * `ref` からの差分で変更されたリポジトリ相対パスを返す。
 *
 * **失敗を「変更なし」として扱わない**（未知の ref・git が無い・repo でない）。0 件と失敗が同じ
 * 空配列になると、当たるはずの宣言を 1 件も実行しないまま成功で終わる。
 * テスト用に `MUTATION_PROOF_CHANGED_FILES`（改行区切り）で差し替えられる。**使ったら必ず出力する**。
 * CI が気づかないまま、注入された一覧に頼るのを防ぐためである。
 */
function changedFiles(ref: string): string[] {
  const injected = process.env.MUTATION_PROOF_CHANGED_FILES;
  if (injected !== undefined) {
    const list = injected.split("\n").filter(Boolean);
    console.error(
      `変更ファイル: MUTATION_PROOF_CHANGED_FILES から ${list.length} 件（テスト用の注入）`,
    );
    return list;
  }
  const res = spawnSync("git", ["diff", "--name-only", `${ref}...HEAD`], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  if (res.error) die(`git を起動できない: ${res.error.message}`);
  if (res.status !== 0) {
    die(`${ref} からの差分を取れない（git diff exit ${res.status}）: ${tail(res.stderr)}`);
  }
  return res.stdout.split("\n").filter(Boolean);
}

type TsSync = typeof import("typescript/sync");
type TsAst = typeof import("typescript/ast");
type ImportCollector = (file: string, source: string) => string[];

/**
 * `test_file` が相対パスで import する `scripts/` の `.ts`（ヘルパー・fixture など、テストの組み立てに使うファイル）を、import をたどって返す。
 * テストの組み立てと表明はそれらのファイルにもあり、そこが変わると検査が変わるからである。
 * 共有のライブラリ（`scripts/lib/`）と `skills/` のコードはパスで外す。
 * それらの変更で影響を受ける定義は、週次の全件の実行で確かめる（Issue #747）。
 * import は TypeScript の構文の解析で取る（コメントや文字列の中の `from "..."` を数えない）。
 * typescript は `--changed-since` のときだけ読む（このファイルだけをリポジトリの外へコピーして起動するテストがある）。
 * 1 つのファイルの直接の import 先は、定義の間で `cache` に入れて共有し、解析を 1 回にする。
 */
function supportFiles(
  testFile: string,
  collectImports: ImportCollector,
  cache: Map<string, string[]>,
): string[] {
  const seen = new Set<string>();
  const queue = [testFile];
  while (queue.length > 0) {
    const file = queue.pop() ?? "";
    for (const support of directSupportFiles(file, collectImports, cache)) {
      if (seen.has(support)) continue;
      seen.add(support);
      queue.push(support);
    }
  }
  return [...seen];
}

/** file が相対パスで直接 import する、`scripts/lib/` の外の `scripts/` の `.ts`（リポジトリのルートからのパス）。 */
function directSupportFiles(
  file: string,
  collectImports: ImportCollector,
  cache: Map<string, string[]>,
): string[] {
  const cached = cache.get(file);
  if (cached) return cached;
  let source: string;
  try {
    source = readFileSync(join(repoRoot, file), "utf8");
  } catch (err) {
    die(
      `${file} を読めないので、そのファイルが import する scripts/ のファイルを決められない: ${errorMessage(err)}`,
    );
  }
  const imported = collectImports(file, source)
    .filter((name) => name.startsWith(".") && name.endsWith(".ts"))
    .map((name) => relative(repoRoot, resolve(repoRoot, dirname(file), name)))
    .filter((rel) => rel.startsWith("scripts/") && !rel.startsWith("scripts/lib/"));
  cache.set(file, imported);
  return imported;
}

/** 構文木から import・export from・`import()`・`require()` のモジュール指定子を集める。 */
function fileImportSpecifiers(sf: SourceFile, ast: TsAst): string[] {
  const out = new Set<string>();
  for (const imp of sf.imports) {
    if (ast.isStringLiteralLikeNode(imp)) out.add(imp.text);
  }
  const walk = (n: Node): void => {
    if (
      ast.isCallExpression(n) &&
      ast.isIdentifier(n.expression) &&
      n.expression.text === "require"
    ) {
      const arg = n.arguments.at(0);
      if (arg && ast.isStringLiteralLikeNode(arg)) out.add(arg.text);
    }
    n.forEachChild(walk);
  };
  walk(sf);
  return [...out];
}

function loadImportCollector(): { collect: ImportCollector; close: () => void } {
  let sync: TsSync;
  let ast: TsAst;
  try {
    const req = createRequire(join(repoRoot, "package.json"));
    sync = req("typescript/sync");
    ast = req("typescript/ast");
  } catch (err) {
    die(`typescript を解決できない（pnpm install 済みか確かめる）: ${errorMessage(err)}`);
  }
  const api = new sync.API();
  const collect: ImportCollector = (file, source) => {
    const retained = api.createSourceFile(file, source, { scriptKind: sync.ScriptKind.TS });
    try {
      return fileImportSpecifiers(retained.sourceFile, ast);
    } finally {
      retained.dispose();
    }
  };
  return { collect, close: () => api.close() };
}

// 宣言を選ばなかったときに、差分選択が見たファイルを説明する文。
const UNCHANGED_INPUTS =
  "定義・test_file・変異の対象と、test_file から相対の import をたどった scripts/ の .ts（scripts/lib/ を除く）が変わっていない";

/**
 * 差分に当たる宣言だけを返す。当たり方は次の 3 通りである。
 *   - ランナー（このファイル）が変わった → **全宣言**（判定の仕組みが変わったので全部測り直す）
 *   - 宣言ファイル自身が変わった
 *   - その宣言の `test_file`、`test_file` から相対の import を間接のものまでたどった `scripts/` の `.ts`（`scripts/lib/` を除く。`supportFiles`）、いずれかの変異の対象ファイルが変わった
 *
 * それ以外の宣言は PR では測らない。たどらないファイル（`scripts/lib/`・`scripts/` の外のコード・テストが import せずに実行時に読む fixture）や
 * 依存のバージョンの変更で検査が変わった宣言も含むので、週次の全件の実行で確かめる（docs/tooling.md）。
 * **選んだ／飛ばした理由は必ず出力する**（0 件を警告なしに成功にしない）。
 */
function selectChangedSpecs(specs: Spec[], ref: string): Spec[] {
  const changed = new Set(changedFiles(ref));
  const runnerPath = relative(repoRoot, fileURLToPath(import.meta.url));
  console.error(`変更ファイル: ${changed.size} 件（${ref}...HEAD）`);
  if (changed.has(runnerPath)) {
    console.error(`ランナー（${runnerPath}）が変わったので全宣言を測る`);
    return specs;
  }
  const { collect, close } = loadImportCollector();
  try {
    const cache = new Map<string, string[]>();
    const selected: Spec[] = [];
    for (const spec of specs) {
      const specRel = relative(repoRoot, spec.specPath);
      const targets = [...new Set(spec.mutations.map((m) => m.file))];
      const supports = supportFiles(spec.testFile, collect, cache);
      // 変異の対象が test_file から import されていると、supports と targets の両方に入るので、重ねて出さない。
      const hits = [...new Set([specRel, spec.testFile, ...supports, ...targets])].filter((f) =>
        changed.has(f),
      );
      if (hits.length > 0) {
        console.error(`測る: ${specRel}（当たった変更: ${hits.join(", ")}）`);
        selected.push(spec);
      } else {
        console.error(`飛ばす: ${specRel}。${UNCHANGED_INPUTS}`);
      }
    }
    return selected;
  } finally {
    close();
  }
}

function asString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) die(`${label} が非空の文字列でない`);
  return value;
}

/** 宣言ファイルを JSON として読み、JSON オブジェクトであることを確かめる。読めないか形が違えば exit 2 で止める。 */
function readRawSpec(specPath: string): RawSpec {
  let raw: RawSpec;
  try {
    raw = parseJsonAs<RawSpec>(readFileSync(specPath, "utf8"));
  } catch (err) {
    die(`${specPath} を読めない: ${errorMessage(err)}`);
  }
  // 不正な宣言は「実証できない変異がある」（exit 1）ではなく、前提の誤り（exit 2）にする。
  // そのまま通すと後続の参照が TypeError になり、CI では本物の実証の失敗と同じ失敗に見える。
  if (typeof raw !== "object" || raw === null || isArray(raw)) {
    die(`${specPath} が JSON オブジェクトでない（${isArray(raw) ? "配列" : String(raw)}）`);
  }
  return raw;
}

/** 宣言を読んで形を検証する（実行前に落とす。実行してから気づくと、一部だけ適用した状態が残る）。 */
function loadSpec(specPath: string): Spec {
  const raw = readRawSpec(specPath);
  const testFile = asString(raw.test_file, `${specPath}: test_file`);
  const testPath = resolve(repoRoot, testFile);
  if (!existsSync(testPath)) die(`${specPath}: test_file が実在しない: ${testPath}`);
  if (!isArray(raw.mutations) || raw.mutations.length === 0) {
    die(`${specPath}: mutations が空`);
  }
  const ids = new Set<string>();
  const mutations = raw.mutations.map((entry, i): Mutation => {
    const at = `${specPath}: mutations[${i}]`;
    // object でない要素は、欄が無いものとして読み、次の id の検査で落とす。
    const m: RawMutation = typeof entry === "object" && entry !== null ? entry : {};
    const id = asString(m.id, `${at}.id`);
    if (ids.has(id)) die(`${at}.id が重複: ${id}`);
    ids.add(id);
    const why = asString(m.why, `${at}(${id}).why`);
    const file = asString(m.file, `${at}(${id}).file`);
    const target = resolve(repoRoot, file);
    if (!target.startsWith(repoRoot + "/")) die(`${at}(${id}).file がリポジトリ外: ${target}`);
    if (!existsSync(target)) die(`${at}(${id}).file が実在しない: ${target}`);
    const find = asString(m.find, `${at}(${id}).find`);
    // 変異は「変えた」ことが前提。同一文字列だと何も変わらないまま緑になる。
    if (typeof m.replace !== "string") die(`${at}(${id}).replace が文字列でない`);
    if (m.replace === find) die(`${at}(${id}) の find と replace が同じ`);
    const occurrences = m.occurrences ?? 1;
    if (typeof occurrences !== "number" || !Number.isInteger(occurrences) || occurrences < 1) {
      die(`${at}(${id}).occurrences が 1 以上の整数でない`);
    }
    if (!isArray(m.expect_failing) || m.expect_failing.length === 0) {
      die(`${at}(${id}).expect_failing が空`);
    }
    const expect = m.expect_failing.map((name: unknown, j: number) =>
      asString(name, `${at}(${id}).expect_failing[${j}]`),
    );
    if (new Set(expect).size !== expect.length) die(`${at}(${id}).expect_failing が重複`);
    const realRepo = expect.filter(readsRealRepo);
    if (realRepo.length) {
      die(
        `${at}(${id}).expect_failing に実リポジトリを読むテストがある（文書の中身で検出の有無が変わる。` +
          `合成した入力のテストで検出を示す）: ${realRepo.join(" / ")}`,
      );
    }
    return { id, why, file, target, find, replace: m.replace, occurrences, expect };
  });
  return { specPath, testFile, testPath, mutations };
}

/**
 * テストを起動するコマンド（実行ファイルと、`run <testFile> ...` の前に置く引数）。
 *
 * **デフォルトでは、vitest の entry を Node のモジュール解決で求め、`node` で直接起動する**。
 * `pnpm exec` を経由すると、1 回あたり約 0.6 秒の起動コストが加わる
 * （実測: `pnpm exec vitest --version` 0.70 秒 / `node vitest.mjs --version` 0.07 秒）。
 * このチェックは、変異 1 件ごとに基準の run と入れ子の runner を含めて繰り返し起動するので、この時間が大半を占める。
 * `node_modules/.bin/` のハードパスは使わない（docs/tooling.md「ツールの起動」の例外。解決はパッケージの `bin` から取る）。
 *
 * `MUTATION_PROOF_TEST_COMMAND` で実行ファイルを差し替えられる（**テスト用の seam**）。ランナーのロック・復元・
 * 判定のテストを、決まった JSON レポートを返すスタブで回して、vitest の起動を省くためである。引数は vitest と同じ
 * `run <testFile> --reporter=json --outputFile=<path>` を渡す。**使ったら必ず印字する**（`MUTATION_PROOF_CHANGED_FILES` と同じ扱い）。
 */
let testCommandCache: { file: string; prefix: string[] } | null = null;
function testCommand(): { file: string; prefix: string[] } {
  if (testCommandCache) return testCommandCache;
  const injected = process.env.MUTATION_PROOF_TEST_COMMAND;
  if (injected !== undefined) {
    // 空文字を「未指定」として扱わない（注入のつもりで本物の vitest を測ると、速さも中身も別物になる）。
    if (injected === "") die("MUTATION_PROOF_TEST_COMMAND が空");
    console.error(
      `テストコマンド: MUTATION_PROOF_TEST_COMMAND=${injected}（テスト用の注入。vitest は起動しない）`,
    );
    testCommandCache = { file: injected, prefix: [] };
    return testCommandCache;
  }
  let entry: string;
  try {
    const pkgPath = createRequire(join(repoRoot, "package.json")).resolve("vitest/package.json");
    const { bin } = parseJsonAs<{ bin?: string | Record<string, string> }>(
      readFileSync(pkgPath, "utf8"),
    );
    const rel = typeof bin === "string" ? bin : bin?.vitest;
    if (typeof rel !== "string") throw new Error(`${pkgPath} に bin.vitest が無い`);
    entry = join(dirname(pkgPath), rel);
  } catch (err) {
    // 起動できないのと同じく前提の誤り（exit 2）。`pnpm install` 前・リポジトリ外へのコピー等。
    die(`vitest を解決できない（pnpm install 済みか確かめる）: ${errorMessage(err)}`);
  }
  testCommandCache = { file: process.execPath, prefix: [entry] };
  return testCommandCache;
}

/**
 * JSON レポータの結果から、テスト名 → 状態のマップを作る。
 * 同じ名前のテストが 2 件以上あれば、名前で合否を判定できないので exit 2 で止める。
 */
function collectResults(report: VitestReport): Map<string, string> {
  const results = new Map<string, string>();
  const duplicated: string[] = [];
  for (const file of report.testResults ?? []) {
    for (const a of file.assertionResults ?? []) {
      // **名前をキーにする設計なので、名前が一意であることが前提。** 同名（`test.each` の展開が
      // 同じ文字列になる等）があると、後の状態が前を上書きする。すると「1 件目だけ落ちた」変異が、
      // 誤って「落ちなかった」と判定される（逆向きなら、機能していない assertion が PASS になる）。
      if (results.has(a.fullName)) duplicated.push(a.fullName);
      results.set(a.fullName, a.status);
    }
  }
  if (duplicated.length > 0) {
    die(
      `テスト名が重複している（名前で合否を判定できない）: ${[...new Set(duplicated)].join(" / ")}`,
    );
  }
  return results;
}

/**
 * テストファイルを 1 回実行し、テスト名 → 状態のマップを返す。
 * **終了コードでは判定しない**。実行されなかった（収集で落ちた）のか、狙ったテストが落ちたのかを
 * 区別できないため、JSON レポータの結果から名前で読む。
 *
 * **`die()` は `process.exit` なので finally を飛ばす。** 変異の復元と同じく exit ハンドラで
 * 二重化して、起動失敗・重複検出で落ちたときに一時ディレクトリを残さない。
 */
function runTests(testFile: string): RunResult {
  const dir = mkdtempSync(join(tmpdir(), "mutation-proof-"));
  tempDirs.add(dir);
  const outFile = join(dir, "result.json");
  try {
    const res = spawnTests(testFile, outFile, dir);
    if (res.kind === "timeout") {
      return { ran: false, timedOut: true, reason: `${res.detail}\n${tail(res.output)}` };
    }
    const output = tail(res.output);
    if (!existsSync(outFile)) {
      return { ran: false, reason: `vitest が結果を出さなかった: ${output}` };
    }
    let report: VitestReport;
    try {
      report = parseJsonAs<VitestReport>(readFileSync(outFile, "utf8"));
    } catch (err) {
      return { ran: false, reason: `vitest の結果を読めない: ${errorMessage(err)}` };
    }
    const results = collectResults(report);
    if (results.size === 0) {
      return { ran: false, reason: `テストが 1 件も実行されなかった: ${output}` };
    }
    const failed = new Set([...results].filter(([, s]) => s === "failed").map(([n]) => n));
    return { ran: true, results, failed };
  } finally {
    rmSync(dir, { recursive: true, force: true });
    tempDirs.delete(dir);
  }
}

/**
 * テストが進まない時間の上限（ミリ秒）。包む側のプロセス（`test-group-wrapper.ts`）が、この時間テストが進まなければ止める。
 * テストの合計の時間には上限を付けない。変異で非同期の待ちが増えたテストは `testTimeout` で落ちて先へ進むので、
 * 合計の上限では、重いテストファイルで検出できている変異まで時間切れにしてしまう（PR #776 のレビュー）。
 * 150 秒は、このリポジトリのテストごとの上限の最大（120 秒）に余裕を足した値である。
 * 実行中のテストの上限がそれより長ければ、包む側がそのテストの上限に余裕を足した値まで待つ。
 */
const IDLE_TIMEOUT_MS = 150_000;
/** 時間切れで SIGTERM を送ってから SIGKILL を送るまでの猶予。入れ子のランナーが変異を戻す時間を見込む。 */
const KILL_GRACE_MS = 10_000;

/**
 * 上の 2 つの値を、環境変数で差し替えられる（**テスト用の seam**。使ったら必ず印字する）。
 * 時間切れのテストを、150 秒待たずに確かめるためである。
 */
const injectedMs = new Map<string, number>();
function limitMs(name: string, fallback: number): number {
  const cached = injectedMs.get(name);
  if (cached !== undefined) return cached;
  const raw = process.env[name];
  let value = fallback;
  if (raw !== undefined) {
    value = Number(raw);
    if (!/^[1-9][0-9]*$/.test(raw) || !Number.isSafeInteger(value)) {
      die(`${name} が正の整数でない: ${JSON.stringify(raw)}`);
    }
    console.error(`時間の上限: ${name}=${raw}（テスト用の注入）`);
  }
  injectedMs.set(name, value);
  return value;
}

/**
 * 包む側のプロセスが stderr の 1 行で知らせる印（`test-group-wrapper.ts` の `WRAPPER_MARK`）。
 * 起動ごとの ID を入れ、テストが中で起動した入れ子のランナーの知らせと区別する。
 */
function wrapperMark(runId: string): string {
  return `mutation-proof-wrapper[${runId}]: `;
}
const scriptDir = dirname(fileURLToPath(import.meta.url));
const WRAPPER_PATH = join(scriptDir, "test-group-wrapper.ts");
const REPORTER_PATH = join(scriptDir, "progress-reporter.ts");

type WrapperEvent = { event?: unknown; [key: string]: unknown };

/** 出力から、包む側のプロセスの知らせを取り出す。 */
function wrapperEvents(output: string, mark: string): WrapperEvent[] {
  return output
    .split("\n")
    .filter((line) => line.startsWith(mark))
    .map((line) => {
      try {
        return parseJsonAs<WrapperEvent>(line.slice(mark.length));
      } catch {
        return { event: "unreadable", line };
      }
    });
}

/** 時間切れの知らせを、理由の 1 行にする。 */
function timeoutDetail(ev: WrapperEvent): string {
  const seconds = Math.round(Number(ev.limitMs) / 1000);
  const last = isLastTest(ev.last)
    ? `最後に${ev.last.kind === "ready" ? "始まった" : "終わった"}テスト: ${ev.last.name}`
    : // vitest はテストの開始をまとめて送るので、ワーカーが同期のループで止まると、開始の知らせが届かないことがある（実測）
      "テストの開始の知らせが 1 件も届いていない";
  return `時間切れ: テストが ${seconds} 秒進まなかった（${last}）`;
}

function isLastTest(value: unknown): value is { kind: string; name: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    "kind" in value &&
    typeof value.kind === "string" &&
    "name" in value &&
    typeof value.name === "string"
  );
}

/**
 * テストのコマンドを、包む側のプロセス（`test-group-wrapper.ts`）から起動して待つ。
 * テストの出力はファイルに書かせる。パイプにすると、テストが別のセッションに起動したプロセスがパイプを持ち続けたとき、
 * `spawnSync` がそのプロセスの終わりまで戻らない。
 * 時間切れなら `timeout` を返し、それ以外は出力を返す。起動できない・プロセスが残った・signal を受けたときは終わる。
 */
function spawnTests(
  testFile: string,
  outFile: string,
  dir: string,
): { kind: "done" | "timeout"; output: string; detail?: string } {
  const command = testCommand();
  // ランナーをこのファイルだけ別の場所にコピーして起動されたとき、包む側を見つけられないのは前提の誤りである。
  if (!existsSync(WRAPPER_PATH)) die(`包む側のプロセスが無い: ${WRAPPER_PATH}`);
  const logFile = join(dir, "output.log");
  const runId = randomUUID();
  const fd = openSync(logFile, "w");
  let res;
  try {
    res = spawnSync(
      process.execPath,
      [
        WRAPPER_PATH,
        command.file,
        ...command.prefix,
        "run",
        testFile,
        "--reporter=json",
        `--outputFile=${outFile}`,
        `--reporter=${REPORTER_PATH}`,
      ],
      {
        cwd: repoRoot,
        stdio: ["ignore", fd, fd],
        env: {
          ...process.env,
          // 子 vitest に、使用中の fixture を掃かせない（`scripts/lib/testing/vitest-setup/vitest-global-setup.ts`）。
          MUTATION_PROOF_CHILD: "1",
          MUTATION_PROOF_PROGRESS_FILE: join(dir, "progress.log"),
          MUTATION_PROOF_WRAPPER_IDLE_MS: String(
            limitMs("MUTATION_PROOF_IDLE_TIMEOUT_MS", IDLE_TIMEOUT_MS),
          ),
          MUTATION_PROOF_WRAPPER_RUN_ID: runId,
          MUTATION_PROOF_WRAPPER_GRACE_MS: String(
            limitMs("MUTATION_PROOF_KILL_GRACE_MS", KILL_GRACE_MS),
          ),
        },
      },
    );
  } finally {
    closeSync(fd);
  }
  if (res.error) die(`包む側のプロセスを起動できない: ${res.error.message}`);
  return judgeWrapper(readFileSync(logFile, "utf8"), command.file, wrapperMark(runId));
}

/** 包む側のプロセスの知らせから、テストの実行の終わり方を決める。 */
function judgeWrapper(
  output: string,
  commandFile: string,
  mark: string,
): { kind: "done" | "timeout"; output: string; detail?: string } {
  const events = wrapperEvents(output, mark);
  const kinds = new Set(events.map((e) => e.event));
  // **起動できなかったのは「実証の失敗」ではない。** そのままだと、誤って理由なしの FAIL
  // （exit 1 =「実証できない変異がある」）と判定される。前提の誤りとして exit 2 にする。
  const spawnError = events.find((e) => e.event === "spawn-error");
  if (spawnError) die(`テストを起動できない（${commandFile}）: ${String(spawnError.message)}`);
  const configError = events.find((e) => e.event === "config-error");
  if (configError) die(`包む側のプロセスの設定が誤っている: ${String(configError.message)}`);
  if (kinds.has("leftover")) {
    die(`テストのプロセスグループを止めても、プロセスが残っている（手で止める）:\n${tail(output)}`);
  }
  const signal = events.find((e) => e.event === "signal");
  if (signal) {
    // ランナーも同じ signal を受けている（テストのグループと同じ端末・同じ送り手）。変異を戻して終わる。
    interruptedBy ??= isInterruptSignal(signal.signal) ? signal.signal : "SIGTERM";
    exitIfInterrupted();
  }
  // 知らせの行は、理由に添える出力の末尾から除く。
  const testOutput = output
    .split("\n")
    .filter((line) => !line.startsWith(mark))
    .join("\n");
  const timeout = events.find((e) => e.event === "timeout");
  if (timeout) return { kind: "timeout", output: testOutput, detail: timeoutDetail(timeout) };
  if (kinds.size > 0) die(`包む側のプロセスの知らせを読めない:\n${tail(output)}`);
  return { kind: "done", output: testOutput };
}

function isInterruptSignal(value: unknown): value is "SIGTERM" | "SIGINT" | "SIGHUP" {
  return value === "SIGTERM" || value === "SIGINT" || value === "SIGHUP";
}

/**
 * 追跡しているファイルのうち、HEAD から変わっているものと、その内容のハッシュ。
 * 時間切れで止めたテストが、作業ツリーに変異を残していないかを確かめるために、測る前と比べる。
 * 追跡していないファイルは比べない。並んで実行中のテストが置く fixture を、残った変更として報告しないためである。
 */
function trackedChanges(): Map<string, string> {
  const res = spawnSync("git", ["status", "--porcelain=v1", "-z", "--untracked-files=no"], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  if (res.error || res.status !== 0) {
    die(`作業ツリーの状態を読めない（git status）: ${res.error?.message ?? tail(res.stderr)}`);
  }
  const changes = new Map<string, string>();
  const entries = res.stdout.split("\0");
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (entry.length < 4) continue;
    const path = entry.slice(3);
    // 名前の変更とコピーは、次の要素が元の名前である
    if (/[RC]/.test(entry.slice(0, 2))) i++;
    changes.set(path, contentHash(join(repoRoot, path)));
  }
  return changes;
}

function contentHash(path: string): string {
  try {
    return createHash("sha256").update(readFileSync(path)).digest("hex");
  } catch (err) {
    return `<読めない: ${errorMessage(err)}>`;
  }
}

/**
 * 時間切れで止めた後に、`before` から変わった追跡しているファイルがあれば、一覧を出して exit 2 にする。
 * 止めたテストが中で起動した処理（入れ子のランナーなど）が、変異を戻さずに終わった可能性がある。
 */
function checkLeftoverChanges(before: Map<string, string>) {
  const after = trackedChanges();
  const changed = sorted(
    [...new Set([...before.keys(), ...after.keys()])].filter((p) => before.get(p) !== after.get(p)),
  );
  if (changed.length > 0) {
    die(
      `時間切れで止めたテストの後に、追跡しているファイルが変わっている（変異が残った可能性がある。内容を確かめて戻す）: ${changed.join(" / ")}`,
    );
  }
}

function tail(text: string | null | undefined, lines = 8): string {
  return (text ?? "").trimEnd().split("\n").slice(-lines).join("\n");
}

function sorted(values: Iterable<string>): string[] {
  return [...values].sort();
}

/** 変異を対象に書けなかった失敗。main が、他の例外と分けて exit 2 で報告する。 */
class MutationWriteError extends Error {
  declare cause: Error;
  constructor(cause: Error) {
    super(`変異を当てられない: ${cause.message}`, { cause });
  }
}

/** 変異を当てて実行し、元に戻す。戻し忘れを残さないため、復元まで必ず通る。 */
function proveMutation(mutation: Mutation, testFile: string): ProveResult {
  const original = readFileSync(mutation.target, "utf8");
  const hits = original.split(mutation.find).length - 1;
  if (hits !== mutation.occurrences) {
    // **当たらなかった変異を成功として扱わない。** 偽の生存（機能していない assertion を、機能していると
    // 読む）は、このチェックが防ごうとしている失敗そのものである。
    return {
      ok: false,
      reason: `置換が当たらない: ${mutation.file} 内の find の出現数が ${hits} 件（宣言は ${mutation.occurrences} 件）`,
    };
  }
  const mutated = original.split(mutation.find).join(mutation.replace);
  if (mutated === original) {
    return { ok: false, reason: `置換しても内容が変わらない: ${mutation.file}` };
  }
  let run: RunResult;
  let wroteMutation = false;
  let thrown: unknown = null;
  try {
    pending = { path: mutation.target, content: original, mutated };
    // 失敗しても対象は元の内容のままなので、finally の照合は original になり（復元情報も消す）、この例外を返す。
    // 復元情報を書けない失敗も、変異を当てられない環境の誤りとして扱う。
    try {
      writeRecovery(mutation.target, original, mutated);
      replaceContent(mutation.target, mutated);
    } catch (err) {
      throw new MutationWriteError(err instanceof Error ? err : new Error(String(err)));
    }
    wroteMutation = true;
    run = runTests(testFile);
  } catch (err) {
    // finally の exit(2) が元の例外を隠さないよう、照合の前に覚えておく。
    thrown = err;
    throw err;
  } finally {
    settleAfterRun({ mutation, original, mutated, wroteMutation, thrown });
  }
  return judgeRun(mutation, run);
}

/**
 * `proveMutation` の finally で、変異を当てた対象を後始末する。扱いは settleTarget で決める（exit ハンドラ・次回起動と同じ）。
 *
 * 変異を書いた後で、対象が自分の書いた変異のままでなかったら、結果を出さずに止める。
 * 元の内容に戻されていた・消されていた場合も、テストは変異を最後まで測れていないので、その結果を
 * PASS / FAIL として出すと誤った実証になる（PR #585 のレビューで 3 回議論し、止める側に決めた）。
 * 変異を書く前に失敗したとき（対象は元の内容のまま）は、何も書かずに元の例外を返す。
 */
function settleAfterRun({
  mutation,
  original,
  mutated,
  wroteMutation,
  thrown,
}: {
  mutation: Mutation;
  original: string;
  mutated: string;
  wroteMutation: boolean;
  thrown: unknown;
}) {
  // 止める理由を先に決め、出力と exit は最後の 1 か所で行う。
  let stopMessage = null;
  try {
    const state = settleTarget(mutation.target, original, mutated);
    if (state !== "mutated" && (wroteMutation || state in UNSETTLED)) {
      const why = UNSETTLED[state] ?? "が元の内容へ戻された。測定が無効なので結果を出さずに止める";
      stopMessage = `実行中に ${mutation.target} ${why}`;
    }
  } catch (err) {
    // 後始末の失敗も止める。対象は変異のまま残り、復元情報も残るので、次回の起動が戻す。
    stopMessage = `${mutation.target} を後始末できない: ${errorMessage(err)}`;
  }
  // 止めるときも、exit ハンドラで同じ後始末を繰り返さない（この照合で済んでいる）。
  pending = null;
  if (stopMessage !== null) {
    console.error(`mutation-proof: ${stopMessage}`);
    // 後始末の結果で、テストの実行中の元の例外を置き換えない（両方を出して止める）。
    // 元の例外は、テストの実行中のものとは限らない（変異の書き込みの失敗もここに来る）。
    if (thrown)
      console.error(
        `mutation-proof: 元の例外: ${thrown instanceof Error ? (thrown.stack ?? thrown.message) : errorMessage(thrown)}`,
      );
    process.exit(2);
  }
}

/** 変異を当てた実行の結果を、宣言した assertion と突き合わせて判定する。 */
function judgeRun(mutation: Mutation, run: RunResult): ProveResult {
  if (!run.ran) return { ok: false, reason: run.reason, ...(run.timedOut && { timedOut: true }) };
  const expected = new Set(mutation.expect);
  const missing = sorted([...expected].filter((n) => !run.failed.has(n)));
  // 実リポジトリを読むテストは、落ちても宣言外として数えない（`REAL_REPO_MARK`）。
  const extra = sorted([...run.failed].filter((n) => !expected.has(n) && !readsRealRepo(n)));
  if (missing.length || extra.length) {
    const parts = [];
    // 落ちなかった = その assertion はこの変異を検出できていない。
    if (missing.length) parts.push(`落ちなかった: ${missing.join(" / ")}`);
    // 余分に落ちた = 変異が想定より広い（または assertion の帰属が宣言とずれている）。
    if (extra.length) parts.push(`宣言外で落ちた: ${extra.join(" / ")}`);
    return { ok: false, reason: parts.join("、") };
  }
  // 数えなかった失敗も出力する（ファイルや describe の名前にこの語があると、配下のテストがまとめて数えられなくなる）。
  const ignored = sorted([...run.failed].filter((n) => !expected.has(n) && readsRealRepo(n)));
  return { ok: true, failed: sorted([...run.failed].filter((n) => expected.has(n))), ignored };
}

/**
 * 測る前に作業ツリーを整える。測る実行は、ロックを取ってから、前回の中断で残った変異を戻す。
 * 測らない実行（`--list` と `--plan-shards`）は作業ツリーに触れない（ロックを取らず、前回の中断で残った変異も戻さない）。測定の実行中でも割り当てを確かめられる。
 * ただし、そのときは変異が入ったままのファイル（このランナー自身を含む）を読んでいる可能性があるので、知らせる。
 */
function prepareWorkTree(measure: boolean) {
  if (measure) {
    // 宣言の検証より先にロックを取る（並行実行が互いのファイルを読むのを防ぐ）。
    takeLock();
    // 前回が中断されて変異が残っていれば、測る前に戻す（残った変異を基準 run が測らないため）。
    recoverFromInterrupted();
  } else if (lockOwnerAlive() || existsSync(recoveryPath)) {
    console.error(
      `mutation-proof: 測定の実行中か、前回の中断の後である（${lockPath}）。変異が入ったままのファイル（このランナー自身を含む）で` +
        "割り当てを計算している可能性がある。測定の後か、別の worktree で確かめ直す",
    );
  }
}

/**
 * 宣言を読み、`--changed-since` があれば差分に当たる宣言に絞る。
 * 差分に当たる宣言が無ければ、そのことを出力して null を返す（呼び出し側は測らずに終わる）。
 */
function selectSpecs(files: string[], changedSince: string | null): Spec[] | null {
  const specs = specPaths(files).map(loadSpec);
  if (changedSince) {
    if (files.length > 0) {
      die("--changed-since と宣言ファイルの指定は併用しない（選び方が二重になる）");
    }
    const selected = selectChangedSpecs(specs, changedSince);
    if (selected.length === 0) {
      // **0 件は「測るものが無い」**（宣言 `specs.length` 件すべてが差分の外）。全件は定期実行が測る。
      console.log(
        `mutation-proof: この差分に当たる宣言は無い。宣言 ${specs.length} 件はいずれも、${UNCHANGED_INPUTS}。` +
          "全件は定期実行（.github/workflows/mutation-proof.yml）で測る",
      );
      return null;
    }
    return selected;
  }
  return specs;
}

/**
 * 宣言ごとに、測る変異を `--only` で絞る。`skipped` は、絞って外した変異の数。
 *
 * `--only` は**宣言をまたいで** id で絞る指定。選ばれなかった宣言は飛ばす。
 * 宣言ごとに「1 件も選ばれなかった」で落とすと、宣言が 2 件以上ある時点で
 * `--only <id>` が常に exit 2 になる（実測）。
 */
function buildPlans(specs: Spec[], only: Set<string> | null): { plans: Plan[]; skipped: number } {
  const plans: Plan[] = specs.map((spec) => ({
    spec,
    targeted: spec.mutations.filter((m) => !only || only.has(m.id)),
  }));
  const skipped = plans.reduce((n, p) => n + (p.spec.mutations.length - p.targeted.length), 0);
  if (only) {
    // **どの宣言にも無い id は、実行する前に落とす。** typo を警告なしに無視すると、
    // 実証していない変異を「実証済み」と読む（0 件を成功として扱わないのと同じ理由）。
    const selected = new Set(plans.flatMap((p) => p.targeted.map((m) => m.id)));
    const unmatched = sorted([...only].filter((id) => !selected.has(id)));
    if (unmatched.length) die(`--only で 1 件も選ばれなかった: ${unmatched.join(" / ")}`);
  }
  return { plans, skipped };
}

/**
 * `--shard i/N` で、選んだ変異を N 個のシャードに分け、i 番目だけを `plans` に残す（分け方は `assignShard`）。
 * どの変異もちょうど 1 つのシャードに入る（N 本を合わせると全件）。選び方（`--changed-since`・`--only`）は変えない。
 * このシャードに割り当てられた変異が無ければ、そのことを出力して false を返す（呼び出し側は測らずに終わる）。
 */
function applyShard(
  plans: Plan[],
  shard: { index: number; total: number },
  durations: Durations,
): boolean {
  const total = plans.reduce((n, p) => n + p.targeted.length, 0);
  const assigned = assignShard(plans, shard, durations);
  plans.forEach((p, i) => (p.targeted = assigned[i]));
  const mine = plans.reduce((n, p) => n + p.targeted.length, 0);
  console.log(
    `シャード ${shard.index}/${shard.total}: 選んだ変異 ${total} 件のうち ${mine} 件を測る`,
  );
  if (mine === 0) {
    // 割り当ての単位（宣言か、重い宣言を分けた一部）がシャード数より少ないときに起きる。残りは他のシャードが測る
    // （選んだ変異 0 件はここへ来る前に扱う）。
    console.log(
      `mutation-proof: このシャードに割り当てられた変異は無い（選んだ ${total} 件を ${shard.total} 分割）`,
    );
    return false;
  }
  return true;
}

/**
 * 基準 run（変異を入れない実行）を測り、緑であることと、宣言したテスト名が実在することを確かめる。
 * `before` は、測る前の追跡しているファイルの変更（`trackedChanges`）。時間切れの後に比べる。
 */
function checkBaseline(spec: Spec, targeted: Mutation[], before: Map<string, string>) {
  // **基準は先に測る。** 変異前が緑でなければ、落ちた原因を変異に帰属できない。
  const baseline = runTests(spec.testFile);
  if (!baseline.ran && baseline.timedOut) checkLeftoverChanges(before);
  if (!baseline.ran) die(`基準 run を実行できなかった: ${baseline.reason}`);
  if (baseline.failed.size > 0) {
    die(`基準 run が緑でない（先に直す）: ${sorted(baseline.failed).join(" / ")}`);
  }
  console.log(`baseline: ${baseline.results.size} tests passed`);

  // 宣言したテスト名が実在すること。**名前が古くなっていたら実証にならない**。テストを
  // リネームすると、`expect_failing` は決して失敗しない名前を指し、このチェックが何も見なくなる。
  for (const m of targeted) {
    const unknown = m.expect.filter((name) => !baseline.results.has(name));
    if (unknown.length) {
      die(`${m.id}: expect_failing に実在しないテスト名がある: ${unknown.join(" / ")}`);
    }
  }
}

/**
 * 1 変異を測って、PASS か FAIL を出力する。実証できたら true を返す。
 * `before` は、測る前の追跡しているファイルの変更（`trackedChanges`）。時間切れの後に比べる。
 */
function measureMutation(m: Mutation, testFile: string, before: Map<string, string>): boolean {
  let res: ProveResult;
  try {
    res = proveMutation(m, testFile);
  } catch (err) {
    // 変異を当てられない（ENOSPC・EACCES・ハードリンクなど）のは環境や前提の誤りで、変異の判定ではない。
    // 捕捉しないと node が exit 1（実証できない変異がある）で終わり、呼び出し側が判定を取り違える。
    // それ以外の例外（ランナーの不具合や、テストの結果の形の変化）も判定ではないので exit 2 にし、スタックを残す。
    if (!(err instanceof MutationWriteError)) {
      console.error((err instanceof Error ? err.stack : undefined) ?? String(err));
      die(`${m.id} の測定中に予期しない例外が起きた（上のスタックを見る）`);
    }
    die(`${m.id} の変異を当てられない: ${err.cause.message}`);
  }
  // 自分の変異は proveMutation が戻している。それ以外のファイルが変わっていれば、止めたテストが残したものである。
  if (!res.ok && res.timedOut) checkLeftoverChanges(before);
  if (res.ok) {
    console.log(`PASS ${m.id}: ${m.why}`);
    console.log(`     → 落ちた: ${res.failed.join(" / ")}`);
    if (res.ignored.length) {
      console.log(`     → 数えなかった（実リポジトリを読む）: ${res.ignored.join(" / ")}`);
    }
    return true;
  }
  console.log(`FAIL ${m.id}: ${m.why}`);
  console.log(`     → ${res.reason}`);
  return false;
}

/** 宣言ごとの所要時間（基準 run を含む）。`drifted` は、1 回の実行の秒数が見積もりからずれたか（`isDrifted`）。 */
type Timing = { spec: string; count: number; seconds: number; drifted: boolean };

/**
 * 1 回の実行の秒数（perRun）が見積もり（estimate）からずれたか。比が 1.5 倍以上（か、その逆数以下）で、
 * ずれが runs 回の合計で 30 秒以上のときにずれたとする（1 回が短い宣言は、割り当ての釣り合いをほとんど変えない）。
 */
function isDrifted(perRun: number, estimate: number, runs: number): boolean {
  const ratio = perRun / estimate;
  if (ratio < 1.5 && ratio > 1 / 1.5) return false;
  return Math.abs(perRun - estimate) * runs >= 30;
}

/**
 * 1 回の実行の秒数（基準 run を含めた回数で割る）が見積もりからずれていたら（`isDrifted`）、そのことを宣言のパスと一緒に出力して true を返す。
 * 行だけでどの宣言かが分かるので、週次の全件の run の後に `update-mutation-durations.ts` がこの行を集めて結果に出す（Issue #1077）。
 * 測る実行で見積もりを使うのは `--shard` の割り当てだけなので、`--shard` の無い実行（durations が無い）では比べない。
 */
function reportDrift(
  { spec, count, seconds }: Omit<Timing, "drifted">,
  durations?: Durations,
): boolean {
  if (durations === undefined) return false;
  const perRun = seconds / (count + 1);
  const estimate = durations.seconds.get(spec) ?? durations.defaultSeconds;
  if (!isDrifted(perRun, estimate, count + 1)) return false;
  console.log(
    `見積もりとのずれ: ${spec} 1 回 ${perRun.toFixed(1)} 秒（見積もり ${estimate} 秒）。` +
      "scripts/mutation/update-mutation-durations.ts で見積もりを更新する",
  );
  return true;
}

/**
 * 宣言ごとに基準 run と各変異を測り、実証できた数・できなかった数・宣言ごとの所要時間を返す。
 * 実行ごとに `yieldToSignals` で待ち、届いた signal で終わる。
 */
async function measurePlans(
  plans: Plan[],
  durations?: Durations,
): Promise<{ proven: number; failures: number; timings: Timing[] }> {
  let proven = 0;
  let failures = 0;
  // 宣言ごとの所要時間（基準 run を含む）。全件の実行で、次に縮める宣言を数字で選ぶために出す（Issue #588）。
  const timings: Timing[] = [];
  // テストのコマンドを解決できないのは前提の誤りなので、作業ツリーの状態を読む前に止める。
  testCommand();
  for (const { spec, targeted } of plans) {
    if (targeted.length === 0) continue;
    const specStart = performance.now();
    console.log(`\n=== ${relative(repoRoot, spec.specPath)} → ${spec.testFile}`);
    const before = trackedChanges();
    checkBaseline(spec, targeted, before);
    await yieldToSignals();
    for (const m of targeted) {
      if (measureMutation(m, spec.testFile, before)) proven++;
      else failures++;
      await yieldToSignals();
    }
    const seconds = (performance.now() - specStart) / 1000;
    const specRel = relative(repoRoot, spec.specPath);
    console.log(`時間: ${seconds.toFixed(1)} 秒（${targeted.length} 変異、基準 run を含む）`);
    const timing = { spec: specRel, count: targeted.length, seconds };
    timings.push({ ...timing, drifted: reportDrift(timing, durations) });
  }
  return { proven, failures, timings };
}

/** 宣言ごとの所要時間を、長い順に出力する。 */
function printTimings(timings: Timing[], compared: boolean) {
  console.log("\n宣言ごとの時間（長い順）:");
  for (const t of [...timings].sort((a, b) => b.seconds - a.seconds)) {
    console.log(`  ${t.seconds.toFixed(1).padStart(8)} 秒  ${t.spec}（${t.count} 変異）`);
  }
  // 見積もりと比べた実行（--shard）では 0 件でも出す。出さないと「比べてずれが無い」と「比べていない」が同じ出力になる
  if (compared) {
    const drifted = timings.filter((t) => t.drifted).length;
    console.log(`見積もりからずれた宣言: ${drifted} 件（「見積もりとのずれ」の行）`);
  }
}

/** 測る変異を 1 行に 1 件ずつ出す（基準 run も変異も実行しない）。 */
function printList(plans: Plan[]) {
  for (const { spec, targeted } of plans) {
    for (const m of targeted) console.log(`LIST ${relative(repoRoot, spec.specPath)} ${m.id}`);
  }
}

async function main() {
  const { files, only, changedSince, shard, list, planMax } = parseArgs(process.argv.slice(2));
  prepareWorkTree(!list && planMax === null);
  const specs = selectSpecs(files, changedSince);
  if (planMax !== null) return printShards(specs, only, planMax);
  if (specs === null) return;
  const { plans, skipped } = buildPlans(specs, only);
  const durations = shard ? loadDurations() : undefined;
  if (shard && durations && !applyShard(plans, shard, durations)) return;

  if (list) {
    printList(plans);
    return;
  }

  const { proven, failures, timings } = await measurePlans(plans, durations);
  // 集計の行（mutation-proof: ...）を最後の行に保つため、その前に出す。
  printTimings(timings, durations !== undefined);
  console.log(
    `\nmutation-proof: ${proven} proven / ${failures} failed` +
      (skipped ? ` / ${skipped} skipped（--only）` : ""),
  );
  if (failures > 0) process.exit(1);
  if (proven === 0) die("実証できた変異が 0 件（対象 0 件を成功として扱わない）");
}

await main();
