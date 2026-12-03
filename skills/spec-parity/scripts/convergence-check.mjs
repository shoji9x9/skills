// spec-parity verify の収束を判定する（手順 7）。結果は verify-metadata.json の converged と convergence に書く。
//
// 何のためか: style_policy が free のリプレイスでは、現行と新側の画面を比べないので、「差分が 0 件」という終わり方が無い。
// 代わりに、次の 7 つがそろったときだけ収束とする。どれもツールの出力か利用者の承認の記録で決め、モデルの主観を根拠にしない。
//   1. スイート: 現行で通ったテスト（suite が保存した e2e の結果）が、新側の結果ですべて passed である
//   2. 横のはみ出し: overflow-check.mjs の判定を、測定の記録から計算し直して通る
//   3. 操作中のエラー: runtime-errors.mjs compare の結果を、分類から判定し直して通る（現側が記録しなかった機能は未検証に挙げる）
//   4. デザインの点検: 指摘がすべて「受け入れる」で、利用者の承認がある（「直す」が残れば差し戻す）
//   5. 人による確認: 利用者が新側の画面を承認した記録がある（却下なら差し戻す）
//   6. 判断待ち: 未解決の保留（pending_decisions）が無い
//   7. 未測定: metadata.json の unmeasured に blocking が残っていない。承認の無い accepted も blocking として扱う。
//
// 横断 API とバッチ（metadata.json の mode が api-resource か batch）は画面を持たないので、2・4・5 と性能を判定しない（checks に applicable: false を出す）。
// 応答と出力の差は、スイートのテストが現行の記録と照合して失敗にするので、1 に含まれる。
//
// parity-diff と同じ条件で未測定を判定する。
// 性能は、現側の基準（perf-metadata.json の performance.declared が true）があるときだけ判定に入れる。
// 新側の採取（verify-metadata.json の performance.new_samples）を、同梱の perf-stats.mjs compare で比べ直して通ることを求める。
// 採取は、比べた後に変わっていないこと（new_samples_sha256）と、new.tree のバージョンで採ったこと（採取の tree）も確かめる。
// 基準が無いときは、未検証の一覧（unverified）に性能（performance）が理由付きで載っているかを確かめる。
// 新側のバージョンは new.tree（.replace/ を除いた新側のソースのツリーのハッシュ）で照合する。new.commit は人が追うための値で、照合に使わない。
// 取り方の原本は replace-strategy の references/project-config.md「新側のバージョンの記録」である。
// 1〜5 の記録は、verify-metadata.json の new.tree と同じバージョンのものでなければ、古い記録として数える。tree を持たない記録も古い記録である。
// 3 の比較の結果の tree は、runtime-errors.mjs compare --tree で渡した値である。
// 3 の許容と環境ノイズと 4・5 の承認は、verify-metadata.json の approvals（追記専用。replace-strategy の append-only-check.mjs が縮んでいないかを確かめる）に
// 同じ承認が積まれていなければ、承認として数えない。承認を後から書き換えると、approvals と食い違うか、approvals が縮む。
// approvals の要素は新側のバージョン（tree）を持つので、前のバージョンで承認した許容と環境ノイズは、compare が分類を持ち越しても承認として数えない。
// 1 のスイートの結果は、metadata.json の suite.dir の下のテストだけを含むものでなければ読まない（ほかの機能のテストを数えない）。
// 前提として、verify-metadata.json の new.tree があり、none（新側が git で管理されていない）でないことを確かめる。none では、どの記録のバージョンも特定できない。
// parity-replace が新側を green にした記録（replace-metadata.json）は、dirty: false であることを確かめる。
// あわせて、記録の slug・new.target・new.tree が、metadata.json の slug・--target・verify-metadata.json の new.tree と同じことを確かめる。
// その後で、verify-metadata.json の new.dirty も false であることを確かめる。commit していない変更を含む新側で採った記録は、new.tree のバージョンの記録と言えない。
// 前提の強度の確認も、metadata.json の strength.validated を信じず、strength-plan.json と strength-report.json から判定し直す。
//
// 保存された ok や件数は信じず、元の記録から判定し直す（手で書き換えた記録で収束させない）。
// 判定できない入力（前提の成果物が無い・形の誤り・結果が 0 件）は合格にせず exit 2 にする。
//
// 決定論的: 乱数・現在時刻・ネットワークに依存しない。TypeScript 構文は使わない（型は JSDoc）。
//
// 終了コード: 0 ＝ 収束、1 ＝ 収束していない（理由は reasons。category が send-back なら parity-replace へ差し戻す）、
// 2 ＝ 使い方の誤り・前提の欠落・読めない入力（判定していない）。

import { basename, isAbsolute, join, resolve } from "node:path";
import { isArray } from "./lib/is-array.mjs";
import { isCliEntry } from "./lib/cli.mjs";
import { selectedResults } from "./lib/e2e-report.mjs";
import { parseFlags, stripDashes } from "./lib/flags.mjs";
import { classifyDecision } from "./lib/pending-state.mjs";
import { isFilled, isPlainObject, nonEmptyString } from "./lib/guards.mjs";
import {
  UsageError,
  judgeIo,
  jsonText,
  readJsonFile,
  runJudge,
  writeJsonFile,
} from "./lib/read-json.mjs";
import { judgeOverflow, readDeclaration, readMeasurements } from "./overflow-check.mjs";
import { judgeStrength, readPlan, readStrengthReport } from "./strength-check.mjs";
import { compare as comparePerf, samplesFingerprint } from "./perf-stats.mjs";
import { capturePairs } from "./perf-records.mjs";
import {
  VERSION as RUNTIME_ERRORS_VERSION,
  approvalLogged,
  judgeClassification,
} from "./runtime-errors.mjs";

/** ツールのバージョン。判定規則と出力の形を変えたら上げる。 */
export const VERSION = "4";

/**
 * 収束しない理由。category は次の 3 つである。
 *   send-back … 新側の実装に要対応が残る。parity-replace へ差し戻す
 *   remeasure … 記録が無い・古い・欠ける。verify の該当する手順をやり直す
 *   approval  … 利用者の承認・判断を待っている
 * @typedef {{ category: "send-back" | "remeasure" | "approval", check: string, message: string }} Reason
 */

/**
 * 収束しない理由を集める入れ物。
 * @typedef {{ list: Reason[], add: (category: Reason["category"], check: string, message: string) => void }} Reasons
 */

/** @returns {Reasons} */
function makeReasons() {
  /** @type {Reason[]} */
  const list = [];
  return { list, add: (category, check, message) => void list.push({ category, check, message }) };
}

/** @param {string} a @param {string} b */
function byText(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** spec-parity が扱う機能の種類。feature は画面のある機能、api-resource と batch は画面を持たない。 */
const MODES = ["feature", "api-resource", "batch"];

/**
 * 画面を持たない機能（横断 API とバッチ）で判定しない項目の印。横のはみ出し・性能・デザインの点検・人による確認は、画面が無いので当てない。
 * 応答と出力は、スイートの中で現行の記録と照合するので、スイートの判定に含まれる。
 */
const NOT_APPLICABLE = Object.freeze({ judged: false, applicable: false });

/**
 * metadata.json の slug と style_policy を読む。画面のある機能では、横のはみ出しの宣言（capture_conditions）も読む。
 * @param {Record<string, unknown>} m
 * @returns {string}
 */
function readSlug(m) {
  if (!nonEmptyString(m.slug)) throw new UsageError("metadata.json に slug が無い");
  if (m.style_policy !== "free")
    throw new UsageError(
      `metadata.json の style_policy が free でない（${String(m.style_policy)}。spec-parity の成果物ではない）`,
    );
  if (m.mode === "feature") readDeclaration(m);
  return m.slug;
}

/**
 * metadata.json（suite の成果物）が、spec-parity の成果物（feature・api-resource・batch）で、suite が終わっていることを確かめる。
 * @param {unknown} metadata
 * @param {string} slugDir
 * @returns {Record<string, unknown>}
 */
export function checkSuiteMetadata(metadata, slugDir) {
  if (!isPlainObject(metadata)) throw new UsageError("metadata.json がオブジェクトでない");
  const m = metadata;
  if (!MODES.includes(String(m.mode)))
    throw new UsageError(
      `metadata.json の mode が ${MODES.join("・")} のどれでもない（${String(m.mode)}）`,
    );
  const slug = readSlug(m);
  if (basename(resolve(slugDir)) !== slug)
    throw new UsageError(
      `metadata.json の slug（${slug}）が、ディレクトリの名前と違う: ${slugDir}`,
    );
  const suite = isPlainObject(m.suite) ? m.suite : {};
  const strength = isPlainObject(m.strength) ? m.strength : {};
  /** @type {[boolean, string][]} */
  const checks = [
    [suite.runner !== "e2e", `suite.runner が e2e でない（${String(suite.runner)}）`],
    [
      suite.current_green !== true,
      "suite.current_green が true でない（spec-parity suite を終えてから verify する）",
    ],
    [
      strength.validated !== true,
      "strength.validated が true でない（故障注入を通してから verify する）",
    ],
  ];
  const failed = checks.find(([bad]) => bad);
  if (failed) throw new UsageError(`metadata.json の ${failed[1]}`);
  const declaration = runtimeErrorsDeclaration(m.runtime_errors);
  if (declaration !== "declared" && declaration !== "exempt")
    throw new UsageError(
      "metadata.json の runtime_errors が、declared: true か、declared: false と reason の組でない",
    );
  return m;
}

/**
 * suite.dir の形の誤り（結果の file と前方一致で比べられない形）を返す。誤りが無ければ null。
 * 書き方の揺れを正規化して吸収せず、結果の file と同じ字面の形（tests/<slug>/ のような、リポジトリのルートからの相対パス）だけを受ける。
 * 正規化すると、結果の file・テストの鍵・強度の計画の名前のすべてに同じ正規化を当てることになり、どれかに当て忘れると一致しなくなる。
 * 受けない形だけを挙げ、区間の文字（日本語・@ など）は限らない。
 * ただし、1 文字の英字に : が続く形で始まる値（C:tests・x:legacy）は、Windows のドライブ文字と区別できないので受けない。
 * @param {string} dir
 * @returns {string | null}
 */
function suiteDirProblem(dir) {
  if (dir !== dir.trim()) return "前後に空白がある";
  if (dir.includes("\\")) return "区切りに \\ を使っている";
  // ドライブ文字で始まる形は、ドライブ相対（C:tests）を含めて、リポジトリのルートからの相対パスにならない
  if (dir.startsWith("/") || /^[A-Za-z]:/.test(dir)) return "絶対パスかドライブ文字で始まる";
  const segments = dir.replace(/\/$/, "").split("/");
  if (segments.some((x) => x === "")) return "空の区間（続いた /）がある";
  if (segments.some((x) => x === "." || x === "..")) return ". か .. の区間がある";
  return null;
}

/**
 * スイートのディレクトリを、結果の file と前方一致で比べる形（末尾を / にする）にする。
 * @param {unknown} dir - metadata.json の suite.dir
 * @returns {string}
 */
export function suitePrefix(dir) {
  if (!isFilled(dir))
    throw new UsageError(
      "metadata.json の suite.dir が無い（雛形の値のままを含む。スイートのディレクトリを書く）",
    );
  const problem = suiteDirProblem(dir);
  if (problem !== null)
    throw new UsageError(
      `metadata.json の suite.dir が、結果の file と同じ形の相対パス（例: tests/<slug>/）でない（${problem}）: ${JSON.stringify(dir)}`,
    );
  return dir.endsWith("/") ? dir : `${dir}/`;
}

/**
 * 結果の file が suite.dir に前方一致しなかったときの見直し先。原因の候補は、ほかの機能のテスト・suite.dir の書き誤り・file の起点や書き方の違いの 3 つである。
 * 結果の file だけからは区別できないので並べる。新側の結果では、現行の結果が suite.dir に一致した後なので、suite.dir の書き誤りは挙げない。
 * 見直し先の文は、誤りの文の括弧の外に置く（括弧を含むので、括弧の中に入れると括弧が入れ子になる）。
 */
const OTHER_FEATURE_HINT = "ほかの機能のテストなら、スイートのパスで絞って実行し直す。";
const SPELLING_HINT = "suite.dir の綴りが違うなら直す。";
const FILE_ORIGIN_HINT =
  "結果の file の起点や書き方が違う（./ で始まる・区切りが \\ など）なら、e2e の設定ファイル e2e.config.ts の場所と、e2e を実行するディレクトリを見直す。";
const CURRENT_MISMATCH_HINT = `${OTHER_FEATURE_HINT}${SPELLING_HINT}${FILE_ORIGIN_HINT}`;
const NEW_MISMATCH_HINT = `${OTHER_FEATURE_HINT}${FILE_ORIGIN_HINT}`;

/**
 * e2e の結果の JSON から、指定した target で選ばれたテストを、テストの鍵 → 状態の一覧にする。
 * スイートのディレクトリ（prefix）の外のテストは、outside に分けて返す（ほかの機能のテストを含む実行の結果）。
 * @param {unknown} report
 * @param {{ targetId: string, where: string, prefix: string, hint: string }} ctx - targetId は e2e の設定の target 名（current / new）、hint は前方一致しなかったときの見直し先
 * @returns {{ tests: Map<string, string>, outside: string[] }}
 */
export function readReport(report, { targetId, where, prefix, hint }) {
  const { results } = selectedResults(report, { targetId, where });
  /** @type {Map<string, string>} */
  const tests = new Map();
  const outside = [];
  for (const [key, { result: r, index, file }] of results) {
    if (!nonEmptyString(r.status))
      throw new UsageError(`${where} の results[${index}] に status が無い`);
    // 鍵（file › titlePath）ではなく file で比べる。鍵で比べると、suite.dir が › を含むときに titlePath の側で一致する
    if (!file.startsWith(prefix)) outside.push(key);
    else tests.set(key, r.status);
  }
  outside.sort(byText);
  if (tests.size === 0)
    throw new UsageError(
      `${where} に、target ${targetId} で選ばれた ${prefix} の下のテストが 0 件（0 件を合格にしない）。` +
        (outside.length > 0
          ? `前方一致しなかったテスト: ${outside.slice(0, 2).join(", ")}。${hint}`
          : `target ${targetId} で選ばれたテストが 1 件も無い`),
    );
  return { tests, outside };
}

/**
 * 現行と新側の結果を読み、スイートのディレクトリの外のテストを扱う。
 * 現行の結果の外のテストは、suite をやり直さないと直らないので判定できないとして止める。新側の外のテストは、採り直す理由にする。
 * @param {{ currentReport: unknown, newReport: unknown, target: string }} input
 * @param {string} prefix
 * @param {Reasons} reasons
 */
function readReports(input, prefix, reasons) {
  const current = readReport(input.currentReport, {
    targetId: "current",
    where: "現行の結果（suite-report.json）",
    prefix,
    hint: CURRENT_MISMATCH_HINT,
  });
  if (current.outside.length > 0)
    throw new UsageError(
      `現行の結果に、suite.dir の ${prefix} の外のテストがある: ${current.outside.join(", ")}。現行の結果は spec-parity suite の手順 4 で採り直す。${CURRENT_MISMATCH_HINT}`,
    );
  const next = readReport(input.newReport, {
    targetId: "new",
    where: `新側の結果（new/${input.target}/suite-report.json）`,
    prefix,
    hint: NEW_MISMATCH_HINT,
  });
  for (const test of next.outside)
    reasons.add(
      "remeasure",
      "suite",
      `新側の結果に、suite.dir の ${prefix} の外のテストがある: ${test}。新側の結果は verify の手順 2 で採り直す。${NEW_MISMATCH_HINT}`,
    );
  return { current: current.tests, next: next.tests };
}

/**
 * 現行で通ったテストが、新側ですべて passed かを判定する。
 * flaky（リトライで通った）は、新側が安定して通ったとは言えないので passed として扱わない。
 * 同じテストの結果は 1 つだけである（lib/e2e-report.mjs が 2 つある結果を読まない）。
 * @param {Map<string, string>} current
 * @param {Map<string, string>} next
 * @param {Reasons} reasons
 */
export function judgeSuite(current, next, reasons) {
  const currentSkipped = [];
  for (const [test, status] of current) {
    if (status === "skipped") {
      currentSkipped.push(test);
      continue;
    }
    if (status !== "passed")
      throw new UsageError(
        `現行の結果で通っていないテスト: ${test}（${status}。suite をやり直す）`,
      );
    const n = next.get(test);
    if (n === undefined) reasons.add("remeasure", "suite", `新側の結果に無いテスト: ${test}`);
    else if (n !== "passed")
      reasons.add("send-back", "suite", `新側で通らないテスト: ${test}（${n}）`);
  }
  // 現行のテストがすべてスキップなら、比べたテストが 0 件のまま収束してしまう（0 件を合格にしない）
  if (currentSkipped.length === current.size)
    throw new UsageError(
      "現行の結果のテストがすべてスキップで、比べるテストが 0 件（suite をやり直す）",
    );
  for (const test of next.keys()) {
    if (!current.has(test))
      reasons.add(
        "remeasure",
        "suite",
        `現行の結果に無いテスト: ${test}（スイートが変わったので suite を現行でやり直す）`,
      );
  }
  return { tests: current.size, current_skipped: currentSkipped.sort(byText) };
}

/**
 * 現側の metadata.json の runtime_errors の宣言を読む。
 * declared は declared: true、exempt は declared: false と理由（雛形のプレースホルダでない値）の組、absent はキーごと無い記録である。
 * それ以外（オブジェクトでない・declared が雛形の値のまま・真偽値でない・理由の無い declared: false）は invalid にする。
 * @param {unknown} re - metadata.json の runtime_errors
 * @returns {"declared" | "exempt" | "absent" | "invalid"}
 */
function runtimeErrorsDeclaration(re) {
  if (re === undefined) return "absent";
  if (!isPlainObject(re)) return "invalid";
  if (re.declared === true) return "declared";
  if (re.declared === false && isFilled(re.reason)) return "exempt";
  return "invalid";
}

/**
 * 記録が、verify-metadata.json の new.tree と同じバージョンのものかを確かめる。tree を持たない記録は古い記録として数える。
 * @param {Reasons} reasons
 * @param {string} check
 * @param {{ actual: unknown, expected: string }} pair
 */
function sameTree(reasons, check, { actual: tree, expected }) {
  if (tree === expected) return true;
  reasons.add(
    "remeasure",
    check,
    tree === undefined
      ? "記録にバージョン（tree）が無い（new.tree を持たない記録なので、もう一度測る）"
      : `記録のバージョン（${JSON.stringify(tree)}）が new.tree（${expected}）と違う`,
  );
  return false;
}

/**
 * compare の結果が、同梱の runtime-errors.mjs の同じバージョンが書いたものかを確かめる。
 * @param {Record<string, unknown>} compared
 */
function checkCompared(compared) {
  if (
    compared.tool !== "runtime-errors" ||
    compared.version !== RUNTIME_ERRORS_VERSION ||
    compared.judged !== true
  )
    throw new UsageError(
      `verify-metadata.json の runtime_errors が runtime-errors.mjs ${RUNTIME_ERRORS_VERSION} の compare の結果でない`,
    );
}

/**
 * 現行に無かった署名を、分類から判定し直す。許容と環境ノイズは、承認の記録（approvals）に同じバージョンで同じ値が積まれていることも求める。
 * 照合の規則は runtime-errors.mjs の approvalLogged で定義する（parity-diff の収束の判定と同じ関数を使う）。
 * @param {unknown[]} sigs
 * @param {{ tree: string, approvals: Record<string, unknown>[], reasons: Reasons }} ctx
 */
function judgeSignatures(sigs, { tree, approvals, reasons }) {
  for (const s of sigs) {
    const judged = judgeClassification(isPlainObject(s) ? s : undefined);
    const name = isPlainObject(s)
      ? `${String(s.test)} の ${String(s.kind)}「${String(s.text)}」`
      : "読めない署名";
    if (judged.state === "actionable")
      reasons.add("send-back", "runtime_errors", `要対応のエラー: ${name}`);
    else if (judged.state === "unexplained")
      reasons.add("approval", "runtime_errors", `分類か承認の無い、現行に無かったエラー: ${name}`);
    else if (approvalLogged(s, { approvals, tree }) === "missing")
      reasons.add(
        "approval",
        "runtime_errors",
        `${String(judged.classification)}の承認が、承認の記録（approvals）に同じ値で積まれていないエラー: ${name}（承認を書き換えたか、前のバージョンの承認か、承認の記録を持たない前の記録なら、利用者に承認し直してもらって approvals に追記する。承認した人の approved_by と日時の approved_at も書く。雛形の値のまま積んだ要素は書き換えず、新しい要素を追記する）`,
      );
  }
}

/**
 * compare が挙げたテストの一覧（記録の欠け・通らなかった・基準に無い・新側でスキップした）を理由にする。
 * 新側でスキップしたテストは、そのテストのエラーを比べていないので、記録の欠けと同じく採り直す。
 * @param {Record<string, unknown>} compared
 * @param {Reasons} reasons
 */
function judgeCompareLists(compared, reasons) {
  for (const [key, category] of /** @type {const} */ ([
    ["missing_tests", "remeasure"],
    ["failed_tests", "send-back"],
    ["extra_tests", "remeasure"],
    ["skipped_tests", "remeasure"],
  ])) {
    const list = compared[key];
    if (!isArray(list))
      throw new UsageError(`verify-metadata.json の runtime_errors.${key} が配列でない`);
    for (const t of list) reasons.add(category, "runtime_errors", `${key}: ${String(t)}`);
  }
}

/**
 * 操作中のエラーの比較の結果を、分類から判定し直す。
 * @param {Record<string, unknown>} baseline - metadata.json の runtime_errors
 * @param {unknown} compared - verify-metadata.json の runtime_errors（compare --write が書いたもの）
 * @param {{ tree: string, approvals: Record<string, unknown>[], reasons: Reasons }} ctx - tree は verify-metadata.json の new.tree
 */
export function judgeRuntimeErrors(baseline, compared, { tree, approvals, reasons }) {
  if (baseline.declared !== true) return { judged: false, reason: String(baseline.reason) };
  if (!isPlainObject(compared)) {
    reasons.add(
      "remeasure",
      "runtime_errors",
      "比較の結果が無い（runtime-errors.mjs compare --write を通す）",
    );
    return { judged: false };
  }
  checkCompared(compared);
  // compare --tree で渡した、記録を採った新側のバージョン。古いバージョンで採った比較を、収束の根拠にしない
  // 古い比較は採り直すので、署名の分類からの差し戻しや承認待ちを重ねない（design_review・human_review と同じ扱い）
  if (!sameTree(reasons, "runtime_errors", { actual: compared.tree, expected: tree }))
    return { judged: false, reason: "比較の結果が new.tree のバージョンのものでない" };
  const sigs = compared.new_signatures;
  if (!isArray(sigs))
    throw new UsageError("verify-metadata.json の runtime_errors.new_signatures が配列でない");
  // 分類の欄は承認した人を持たないので、承認した人（approved_by）を書いた要素だけと照合する（絞り込みは approvalLogged が行う）
  judgeSignatures(sigs, { tree, approvals, reasons });
  judgeCompareLists(compared, reasons);
  return { judged: true, new_signatures: sigs.length };
}

/**
 * 承認の記録（承認した人・日時）が埋まっているか。
 * @param {unknown} a
 * @returns {boolean}
 */
function hasApproval(a) {
  return isPlainObject(a) && isFilled(a.approved_by) && isFilled(a.approved_at);
}

/** 承認の記録（approvals）の要素の kind。操作中のエラーの許容・デザインの指摘の受け入れ・人による確認の返事である。 */
const APPROVAL_KINDS = ["runtime_errors", "design_review", "human_review"];

/**
 * 承認の記録（verify-metadata.json の approvals）を読む。キーごと無い記録（approvals を書く前のもの）は、積まれた承認が 0 件として扱う。
 * 読まなかった要素の件数（ignored）は、収束の判定の checks.approvals に残す。
 * approvals は追記専用で、replace-strategy の append-only-check.mjs が縮んでいないかを確かめる（replace-strategy の assets/append-only-manifest.json）。
 * @param {unknown} list
 * @returns {{ entries: Record<string, unknown>[], ignored: number }}
 */
export function readApprovals(list) {
  if (list === undefined) return { entries: [], ignored: 0 };
  if (!isArray(list)) throw new UsageError("verify-metadata.json の approvals が配列でない");
  // 語彙の外の要素（kind が runtime_errors・design_review・human_review でない・オブジェクトでない）は、承認として数えずに件数だけを残す。
  // approvals は追記専用で要素を消せないので、ここで止めると、一度積んだ誤りの要素でいつまでも判定できなくなる
  /** @type {Record<string, unknown>[]} */
  const entries = [];
  for (const a of list)
    if (isPlainObject(a) && APPROVAL_KINDS.includes(String(a.kind))) entries.push(a);
  return { entries, ignored: list.length - entries.length };
}

/**
 * 承認の記録に、同じ承認（照合する欄がすべて同じ値）が積まれているか。
 * @param {Record<string, unknown>[]} approvals
 * @param {Record<string, unknown>} want - kind・tree と、照合する承認の欄
 * @returns {boolean}
 */
function logged(approvals, want) {
  return approvals.some((a) => Object.entries(want).every(([k, v]) => a[k] === v));
}

/**
 * デザインの点検の記録の形を確かめる。
 * @param {Record<string, unknown>} review
 * @returns {unknown[]}
 */
function reviewFindings(review) {
  if (review.source !== "web-design-guidelines" && review.source !== "bundled")
    throw new UsageError(
      `design_review.source が web-design-guidelines か bundled でない（${String(review.source)}）`,
    );
  if (!isArray(review.pages_reviewed) || review.pages_reviewed.length === 0)
    throw new UsageError("design_review.pages_reviewed が空か配列でない（点検したページを書く）");
  if (!isArray(review.findings)) throw new UsageError("design_review.findings が配列でない");
  return review.findings;
}

/**
 * デザインの指摘 1 件を判定する。受け入れる承認は、承認の記録（approvals）に、同じ指摘・同じバージョンで同じ値が積まれていることも求める。
 * @param {Record<string, unknown> & { id: string }} f
 * @param {{ tree: string, approvals: Record<string, unknown>[], reasons: Reasons, checkLog: boolean }} ctx - checkLog は点検の記録が new.tree のものか
 */
function judgeFinding(f, { tree, approvals, reasons, checkLog }) {
  const approval = isPlainObject(f.approval) ? f.approval : null;
  if (f.decision === "fix") reasons.add("send-back", "design_review", `直す指摘: ${f.id}`);
  else if (f.decision !== "accept")
    reasons.add("approval", "design_review", `「直す」か「受け入れる」に分けていない指摘: ${f.id}`);
  else if (!approval || !hasApproval(approval) || !isFilled(approval.reason))
    reasons.add(
      "approval",
      "design_review",
      `受け入れる承認（承認した人・日時・理由）が無い指摘: ${f.id}`,
    );
  else if (
    checkLog &&
    !logged(approvals, {
      kind: "design_review",
      id: f.id,
      tree,
      approved_by: approval?.approved_by,
      approved_at: approval?.approved_at,
      reason: approval?.reason,
    })
  )
    reasons.add(
      "approval",
      "design_review",
      `受け入れる承認が、承認の記録（approvals）に同じ値で積まれていない指摘: ${f.id}（承認を書き換えたなら、利用者に承認し直してもらって approvals に追記する）`,
    );
}

/**
 * デザインの点検の記録を判定する。
 * @param {unknown} review
 * @param {{ tree: string, approvals: Record<string, unknown>[], reasons: Reasons }} ctx
 */
export function judgeDesignReview(review, ctx) {
  const { tree, reasons } = ctx;
  if (!isPlainObject(review) || !isFilled(review.completed_at)) {
    reasons.add("remeasure", "design_review", "デザインの点検の記録が無い（completed_at が無い）");
    return { judged: false };
  }
  const findings = reviewFindings(review);
  // 古いバージョンの記録は採り直すので、承認の記録との照合はしない（理由を重ねない）
  const fresh = sameTree(reasons, "design_review", { actual: review.tree, expected: tree });
  const ids = new Set();
  for (const [i, f] of findings.entries()) {
    if (!isPlainObject(f) || !nonEmptyString(f.id))
      throw new UsageError(`design_review.findings[${i}] に id が無い`);
    if (ids.has(f.id)) throw new UsageError(`design_review.findings の id が重複している: ${f.id}`);
    ids.add(f.id);
    judgeFinding({ ...f, id: f.id }, { ...ctx, checkLog: fresh });
  }
  return { judged: true, source: review.source, findings: findings.length };
}

/**
 * 人による確認の記録を判定する。
 * 承認は、承認の記録（approvals）に、同じバージョンで同じ値が積まれていることも求める。
 * @param {unknown} review
 * @param {{ tree: string, approvals: Record<string, unknown>[], reasons: Reasons }} ctx
 */
export function judgeHumanReview(review, { tree, approvals, reasons }) {
  if (!isPlainObject(review) || !isArray(review.screens) || review.screens.length === 0) {
    reasons.add("remeasure", "human_review", "人に見せた画面の記録（screens）が無い");
    return { judged: false };
  }
  // 古いバージョンの記録は採り直すので、承認の記録との照合はしない（理由を重ねない）
  const fresh = sameTree(reasons, "human_review", { actual: review.tree, expected: tree });
  const a = isPlainObject(review.approval) ? review.approval : null;
  if (a && a.verdict === "rejected" && hasApproval(a))
    reasons.add(
      "send-back",
      "human_review",
      `利用者が新側の画面を承認しなかった: ${typeof a.notes === "string" ? a.notes : ""}`,
    );
  else if (!a || a.verdict !== "approved" || !hasApproval(a))
    reasons.add(
      "approval",
      "human_review",
      "新側の画面を利用者が承認した記録（verdict: approved・承認した人・日時）が無い",
    );
  else if (
    fresh &&
    !logged(approvals, {
      kind: "human_review",
      tree,
      verdict: "approved",
      approved_by: a?.approved_by,
      approved_at: a?.approved_at,
    })
  )
    reasons.add(
      "approval",
      "human_review",
      "新側の画面の承認が、承認の記録（approvals）に同じ値で積まれていない（承認を書き換えたなら、利用者に確かめ直して approvals に追記する）",
    );
  return { judged: true, screens: review.screens.length };
}

/**
 * 未検証の一覧に、必ず載せる項目が理由付きで載っているかを判定する。
 * @param {unknown} list
 * @param {string[]} required
 * @param {Reasons} reasons
 */
export function judgeUnverified(list, required, reasons) {
  if (!isArray(list)) throw new UsageError("verify-metadata.json の unverified が配列でない");
  const items = new Set();
  for (const [i, u] of list.entries()) {
    if (!isPlainObject(u) || !nonEmptyString(u.item) || !nonEmptyString(u.reason))
      throw new UsageError(`unverified[${i}] に item か reason が無い`);
    // 雛形の値（<...>）のままの理由は、書いていないものとして扱う
    if (isFilled(u.reason)) items.add(u.item);
  }
  for (const item of required) {
    if (!items.has(item))
      reasons.add(
        "remeasure",
        "unverified",
        `未検証の一覧に ${item} が無い（確かめていないことを理由と一緒に書く）`,
      );
  }
  return { items: [...items].sort(byText) };
}

/**
 * 未解決の保留を数える。
 * @param {unknown} list
 * @param {Reasons} reasons
 */
export function judgePending(list, reasons) {
  if (!isArray(list))
    throw new UsageError(
      "verify-metadata.json の pending_decisions が配列でない（保留が無ければ [] を書く）",
    );
  // 数え方は replace-strategy の pending-decisions-check.mjs と同じ（lib/pending-state.mjs に同じ中身で持つ）
  const open = list.filter((p) => classifyDecision(p).state !== "settled");
  for (const p of open)
    reasons.add(
      "approval",
      "pending_decisions",
      `未解決の保留: ${isPlainObject(p) ? String(p.id) : "読めない要素"}`,
    );
  return { open: open.length };
}

/** 未測定の宣言の disposition の語彙。語彙の外の値は blocking として数える。 */
const UNMEASURED_DISPOSITIONS = ["blocking", "accepted"];

/**
 * 未測定の宣言 1 件を判定する。blocking（語彙の外・承認の記録が空の accepted を含む）は収束を止める。
 * @param {unknown} entry
 * @param {{ index: number, seen: Set<string> }} ctx - seen は既に読んだ item（重複の検出に使い、この関数が足す）
 * @param {Reasons} reasons
 * @returns {boolean} blocking として数えたか
 */
function judgeUnmeasuredEntry(entry, { index, seen }, reasons) {
  if (!isPlainObject(entry))
    throw new UsageError(`metadata.json の unmeasured.entries[${index}] がオブジェクトでない`);
  const item = nonEmptyString(entry.item) ? String(entry.item).trim() : null;
  /** @param {string} message */
  const invalid = (message) => {
    reasons.add("remeasure", "unmeasured", message);
    return true;
  };
  if (item === null) return invalid(`未測定の宣言 ${index} 件目の item が空（照合キーが無い）`);
  if (seen.has(item)) return invalid(`未測定の項目が重複している: ${item}`);
  seen.add(item);
  if (!nonEmptyString(entry.reason)) return invalid(`未測定の理由が空: ${item}`);
  const disposition = entry.disposition;
  if (typeof disposition !== "string" || !UNMEASURED_DISPOSITIONS.includes(disposition)) {
    return invalid(`未測定の disposition が blocking か accepted でない: ${item}`);
  }
  if (disposition === "blocking") {
    reasons.add("remeasure", "unmeasured", `未測定が残っている（disposition: blocking）: ${item}`);
    return true;
  }
  if (!isFilled(entry.approved_by) || !isFilled(entry.approved_at)) {
    reasons.add(
      "approval",
      "unmeasured",
      `accepted なのに承認した人・日時が無い（blocking として数える）: ${item}`,
    );
    return true;
  }
  return false;
}

/**
 * 未測定の宣言（metadata.json の unmeasured）を判定する。parity-diff の収束の判定（artifact-health-check.mjs --stage diff）と同じ扱いにする。
 * キーごと無い成果物（宣言の導入前）と declared: false は判定せず、理由を残す。
 * @param {Record<string, unknown>} metadata
 * @param {Reasons} reasons
 */
export function judgeUnmeasured(metadata, reasons) {
  if (!("unmeasured" in metadata))
    return { judged: false, reason: "unmeasured をキーごと持たない成果物のため判定しない" };
  const decl = metadata.unmeasured;
  if (!isPlainObject(decl))
    throw new UsageError("metadata.json の unmeasured がオブジェクトでない");
  if (typeof decl.declared !== "boolean")
    throw new UsageError("metadata.json の unmeasured.declared が真偽値でない");
  if (!decl.declared) {
    if (!nonEmptyString(decl.reason))
      throw new UsageError("metadata.json の unmeasured.declared: false なのに reason が空");
    return { judged: false, reason: String(decl.reason).trim() };
  }
  if (!isArray(decl.entries))
    throw new UsageError("metadata.json の unmeasured.entries が配列でない");
  const seen = new Set();
  let blocking = 0;
  for (const [index, entry] of decl.entries.entries())
    if (judgeUnmeasuredEntry(entry, { index, seen }, reasons)) blocking += 1;
  return { judged: true, entries: decl.entries.length, blocking };
}

/**
 * parity-replace が、verify するバージョンの新側を green にした記録（replace-metadata.json）があることを確かめる。
 * 記録を識別する鍵（slug・new.target・new.tree）を、metadata.json の slug・--target・verify-metadata.json の new.tree と 1 つずつ厳密に比べる。
 * new.commit は人が追うための値なので比べない（記録を commit して HEAD が進んでも、new.tree は変わらない）。
 * 欠落・型の誤り・別の値は、どれも一致しないものとして扱う。
 * 鍵が違えば、verify の手順をやり直しても replace-metadata.json は変わらないので、やり直しの理由にせず前提の欠落にする。
 * @param {unknown} rm
 * @param {{ slug: string, target: string, tree: string }} want - verify の slug・--target・verify-metadata.json の new.tree（none でない）
 */
function checkNewGreen(rm, want) {
  const hint = `parity-replace で、--target ${want.target} の verify するバージョンの新側を green にしてから verify する`;
  if (!isPlainObject(rm) || !isPlainObject(rm.suite) || rm.suite.new_green !== true)
    throw new UsageError(`replace-metadata.json の suite.new_green が true でない（${hint}）`);
  const n = isPlainObject(rm.new) ? rm.new : {};
  // 鍵を dirty より先に比べる。別の機能・target の記録なら、commit しても直らないので、鍵の違いを先に示す
  /** @type {[string, unknown, string, string][]} */
  const keys = [
    ["slug", rm.slug, want.slug, "metadata.json の slug"],
    ["new.target", n.target, want.target, "--target"],
    ["new.tree", n.tree, want.tree, "verify-metadata.json の new.tree"],
  ];
  const bad = keys.filter(([, got, expected]) => got !== expected);
  // new.tree を持たない記録は、new.tree を記録する前に書いたもの。new.commit が同じでも代わりにせず、green を記録し直させる
  const stale =
    n.tree === undefined
      ? "。new.tree が無い記録は、もう一度 parity-replace で green を記録し直す"
      : "";
  if (bad.length > 0)
    throw new UsageError(
      `replace-metadata.json の ${bad.map(([k, got, expected, from]) => `${k}（${JSON.stringify(got)}）が ${from}（${expected}）と違う`).join("、")}（${hint}${stale}）`,
    );
  if (n.dirty !== false)
    throw new UsageError(
      `replace-metadata.json の new.dirty が false でない（commit していない変更で green にした記録は、バージョンを特定できない。新側を commit してから、${hint}）`,
    );
}

/**
 * 強度の計画と結果から、強度の確認を判定し直す。metadata.json の strength.validated を手で true にしても通さない。
 * @param {{ plan: unknown, report: unknown }} strength
 * @param {string} slug
 */
function checkStrength({ plan, report }, slug) {
  const p = readPlan(plan);
  if (p.slug !== slug)
    throw new UsageError(`strength-plan.json の slug（${p.slug}）が ${slug} でない`);
  const judged = judgeStrength(p, readStrengthReport(report));
  if (!judged.validated)
    throw new UsageError(
      `strength-plan.json と strength-report.json から判定し直すと、強度の確認が通らない（対照 ${judged.counts.controls_green}/${judged.counts.controls}・赤 ${judged.counts.red}/${judged.counts.faults}。strength-check.mjs で直してから verify する）`,
    );
}

/**
 * verify-metadata.json が対象の slug と target のもので、確かめる新側のバージョン（new.tree）を持つことを確かめる。
 * @param {unknown} v
 * @param {{ slug: string, target: string }} key
 * @returns {{ v: Record<string, unknown>, head: Record<string, unknown>, tree: string }}
 */
function readVerifyHead(v, { slug, target }) {
  if (!isPlainObject(v) || v.slug !== slug || v.target !== target)
    throw new UsageError(`verify-metadata.json の slug と target が ${slug} / ${target} でない`);
  const head = isPlainObject(v.new) ? v.new : {};
  const tree = head.tree;
  // new.tree を持たない記録（new.tree を記録する前の verify-metadata.json）は、new.commit があっても代わりにしない
  if (!isFilled(tree))
    throw new UsageError(
      "verify-metadata.json の new.tree が無い（雛形の値のままを含む。verify の手順 1 から、もう一度測る）",
    );
  // none は新側が git で管理されていないことを表し、どの記録のバージョンも特定できない（none どうしの比較は常に一致する）
  if (tree === "none")
    throw new UsageError(
      "verify-metadata.json の new.tree が none（新側を git で管理し、commit したバージョンで verify する）",
    );
  return { v, head, tree };
}

/**
 * verify-metadata.json の new.dirty が false であることを確かめる（replace-metadata.json の new.dirty と同じ扱い）。
 * commit していない変更を含む新側で採った記録は、new.tree のバージョンの記録と言えない。
 * green の記録の確認（checkNewGreen）の後に呼ぶ。鍵の違いは commit しても直らないので、そちらを先に示す。
 * @param {Record<string, unknown>} head - readVerifyHead が読んだ verify-metadata.json の new
 */
function checkVerifyClean(head) {
  if (head.dirty !== false)
    throw new UsageError(
      "verify-metadata.json の new.dirty が false でない（commit していない変更を含む新側で確かめた記録は、バージョンを特定できない。" +
        "変更を退避して green にしたバージョンに戻してから verify をやり直すか、変更を commit して parity-replace で green を記録し直してから verify する。" +
        "退避は .replace/ を除いた pathspec で行う（replace-strategy の references/project-config.md「新側のバージョンの記録」）。" +
        "commit してから verify をやり直すだけでは、new.tree が green の記録と違うので止まる）",
    );
}

/**
 * 収束を判定する。
 * @param {{ slugDir: string, target: string, metadata: unknown, strengthPlan: unknown, strengthReport: unknown, replaceMetadata: unknown, verify: unknown, currentReport: unknown, newReport: unknown, measurements: unknown, perf?: { metadata: unknown, current: unknown, next: unknown } }} input - perf を省くと、性能の基準が無いものとして扱う
 */
export function judgeConvergence(input) {
  const metadata = checkSuiteMetadata(input.metadata, input.slugDir);
  const slug = String(metadata.slug);
  checkStrength({ plan: input.strengthPlan, report: input.strengthReport }, slug);
  const { v, head, tree } = readVerifyHead(input.verify, { slug, target: input.target });
  checkNewGreen(input.replaceMetadata, { slug, target: input.target, tree });
  checkVerifyClean(head);
  const reasons = makeReasons();
  const suiteRecord = isPlainObject(v.suite) ? v.suite : {};
  sameTree(reasons, "suite", { actual: suiteRecord.tree, expected: tree });
  const suiteMeta = isPlainObject(metadata.suite) ? metadata.suite : {};
  const reports = readReports(input, suitePrefix(suiteMeta.dir), reasons);
  const suite = judgeSuite(reports.current, reports.next, reasons);
  const approvalLog = readApprovals(v.approvals);
  const approvals = approvalLog.entries;
  const screen = metadata.mode === "feature";
  const { runtimeErrors, performance, required } = judgeBaselines(
    { metadata, input, v, tree, approvals, screen },
    reasons,
  );
  const checks = {
    suite,
    runtime_errors: runtimeErrors,
    performance,
    ...judgeScreen({ metadata, input, v, tree, approvals, screen }, reasons),
    unverified: judgeUnverified(v.unverified, required, reasons),
    approvals: { entries: approvals.length, ignored: approvalLog.ignored },
    pending_decisions: judgePending(v.pending_decisions, reasons),
    unmeasured: judgeUnmeasured(metadata, reasons),
  };
  return {
    tool: "convergence-check",
    version: VERSION,
    slug,
    target: input.target,
    tree,
    commit: nonEmptyString(head.commit) ? head.commit : null,
    converged: reasons.list.length === 0,
    send_back: reasons.list.some((r) => r.category === "send-back"),
    reasons: reasons.list,
    checks,
  };
}

/**
 * 画面にだけ当てる 3 つ（横のはみ出し・デザインの点検・人による確認）を判定する（NOT_APPLICABLE）。
 * @param {{ metadata: Record<string, unknown>, input: { target: string, measurements: unknown }, v: Record<string, unknown>, tree: string, approvals: Record<string, unknown>[], screen: boolean }} ctx
 * @param {Reasons} reasons
 */
function judgeScreen({ metadata, input, v, tree, approvals, screen }, reasons) {
  if (!screen)
    return {
      overflow: NOT_APPLICABLE,
      design_review: NOT_APPLICABLE,
      human_review: NOT_APPLICABLE,
    };
  return {
    overflow: judgeOverflowRecord({ metadata, input, tree }, reasons),
    design_review: judgeDesignReview(v.design_review, { tree, approvals, reasons }),
    human_review: judgeHumanReview(v.human_review, { tree, approvals, reasons }),
  };
}

/**
 * 現行の基準と比べる 2 つ（操作中のエラーと性能）を判定し、基準が無いために未検証の一覧に求める項目を返す。
 * 性能は画面のある機能（screen）だけで判定し、それ以外では未検証の一覧にも求めない（NOT_APPLICABLE）。
 * @param {{ metadata: Record<string, unknown>, input: { target: string, perf?: { metadata: unknown, current: unknown, next: unknown } }, v: Record<string, unknown>, tree: string, approvals: Record<string, unknown>[], screen: boolean }} ctx
 * @param {Reasons} reasons
 */
function judgeBaselines({ metadata, input, v, tree, approvals, screen }, reasons) {
  const baseline = isPlainObject(metadata.runtime_errors) ? metadata.runtime_errors : {};
  const runtimeErrors = judgeRuntimeErrors(baseline, v.runtime_errors, {
    tree,
    approvals,
    reasons,
  });
  const performance = !screen
    ? null
    : judgePerformance(
        {
          perf: input.perf ?? { metadata: null, current: null, next: null },
          // 基準が無い機能では組の定義を読まない（capture_conditions の不備で、性能と関係なく止めない）
          capture: () => capturePairs(metadata).capture,
          record: v.performance,
          tree,
          target: input.target,
        },
        reasons,
      );
  const required = [
    ...(performance && !performance.baseline ? ["performance"] : []),
    ...(baseline.declared === true ? [] : ["runtime_errors"]),
  ];
  return { runtimeErrors, performance: performance ?? NOT_APPLICABLE, required };
}

/**
 * 読んだ採取の指紋。perf-stats.mjs の samplesFingerprint は JSON の文字列から指紋を取るので、文字列に戻して渡す。
 * @param {unknown} doc
 * @returns {string}
 */
function samplesSha(doc) {
  return samplesFingerprint(JSON.stringify(doc));
}

/**
 * 現側の性能の基準があるか（perf-metadata.json の performance.declared が true）。
 * @param {unknown} perfMetadata
 * @returns {perfMetadata is Record<string, unknown> & { performance: Record<string, unknown> }}
 */
export function hasPerfBaseline(perfMetadata) {
  return (
    isPlainObject(perfMetadata) &&
    isPlainObject(perfMetadata.performance) &&
    perfMetadata.performance.declared === true
  );
}

/**
 * 性能を、新側の採取から比べ直して判定する。現側の基準が無ければ判定せず、未検証の一覧に載せることを求める（baseline: false）。
 * 保存された ok は信じない。perf-stats.mjs compare を同じ入力で実行し直す。
 * capture は metadata.json の capture_conditions から作った組の定義で、基準の組（perf-metadata.json の capture_conditions）と違えば採り直す。
 * @param {{ perf: { metadata: unknown, current: unknown, next: unknown }, capture: () => unknown, record: unknown, tree: string, target: string }} ctx
 * @param {Reasons} reasons
 */
export function judgePerformance({ perf, capture, record, tree, target }, reasons) {
  if (!hasPerfBaseline(perf.metadata)) return { baseline: false, judged: false };
  if (JSON.stringify(perf.metadata.capture_conditions) !== JSON.stringify(capture()))
    reasons.add(
      "remeasure",
      "performance",
      "metadata.json の capture_conditions（ページと幅）が、性能の基準を採った組と違う（現行の性能を採り直してから新側を比べる）",
    );
  if (!isPlainObject(record)) {
    reasons.add(
      "remeasure",
      "performance",
      "新側の性能の比較の結果が無い（perf-records.mjs で採取を作り、perf-stats.mjs compare --write で verify-metadata.json に書く）",
    );
    return { baseline: true, judged: false };
  }
  if (perf.next === null) {
    reasons.add(
      "remeasure",
      "performance",
      `新側の採取（${String(record.new_samples)}）が無いか読めない`,
    );
    return { baseline: true, judged: false };
  }
  if (samplesSha(perf.next) !== record.new_samples_sha256)
    reasons.add(
      "remeasure",
      "performance",
      "比べた後に新側の採取が変わった（perf-stats.mjs compare --write をやり直す）",
    );
  sameTree(reasons, "performance", {
    actual: isPlainObject(perf.next) ? perf.next.tree : undefined,
    expected: tree,
  });
  const result = rerunPerfCompare(perf.metadata, { ...perf, target }, reasons);
  if (result === null) return { baseline: true, judged: false };
  for (const r of result.regressed)
    reasons.add(
      "send-back",
      "performance",
      `性能の悪化: ${String(r.page)} ${String(r.viewport)} ${String(r.metric)}`,
    );
  if (!result.ok && result.regressed.length === 0)
    reasons.add(
      "remeasure",
      "performance",
      `性能を判定できない組か環境の違いがある（${JSON.stringify(result.counts)}。環境の違い: ${result.environment_differences.join(", ") || "なし"}）`,
    );
  return { baseline: true, judged: true, ok: result.ok, counts: result.counts };
}

/**
 * perf-stats.mjs compare を実行し直す。基準か採取の形の誤りは、採り直しの理由にする。
 * @param {Record<string, unknown>} metadata - perf-metadata.json
 * @param {{ current: unknown, next: unknown, target: string }} perf
 * @param {Reasons} reasons
 */
function rerunPerfCompare(metadata, { current, next, target }, reasons) {
  try {
    return comparePerf(metadata, next, {
      currentSamplesSha256: current === null ? null : samplesSha(current),
      currentSamplesDoc: current,
      target,
    });
  } catch (e) {
    reasons.add(
      "remeasure",
      "performance",
      `性能の基準か新側の採取を比べられない（${e instanceof Error ? e.message : String(e)}）`,
    );
    return null;
  }
}

/**
 * 横のはみ出しを、測定の記録から判定し直す。
 * 測定の記録の commit には、測るときに PARITY_COMMIT で渡した値が入る。新側の測定では new.tree の値を渡す取り決めなので、new.tree と比べる。
 * 雛形のキーと環境変数の名前は、利用者のプロジェクトにコピー済みの雛形を直さずに続けられるよう、変えない。
 * @param {{ metadata: Record<string, unknown>, input: { target: string, measurements: unknown }, tree: string }} ctx
 * @param {Reasons} reasons
 */
function judgeOverflowRecord({ metadata, input, tree }, reasons) {
  if (input.measurements === null) {
    reasons.add("remeasure", "overflow", "測定の記録（overflow.json）が無い");
    return { judged: false };
  }
  const decl = readDeclaration(metadata);
  const m = readMeasurements(input.measurements, { slug: decl.slug, target: input.target });
  sameTree(reasons, "overflow", { actual: m.commit, expected: tree });
  const result = judgeOverflow(decl, m.records);
  for (const r of result.overflowing)
    reasons.add(
      "send-back",
      "overflow",
      `はみ出し: ${r.page} ${r.viewport.width}x${r.viewport.height}`,
    );
  for (const r of result.missing)
    reasons.add(
      "remeasure",
      "overflow",
      `未測定: ${r.page} ${r.viewport.width}x${r.viewport.height}`,
    );
  for (const r of [...result.width_mismatch, ...result.extra])
    reasons.add(
      "remeasure",
      "overflow",
      `幅の不一致か宣言に無い組: ${r.page} ${r.viewport.width}x${r.viewport.height}`,
    );
  return { judged: true, counts: result.counts };
}

const USAGE =
  "usage: convergence-check.mjs --slug-dir .replace/parity/<slug> --target <新側の target> [--write]";

/**
 * 前提のファイルを読む。無ければ前提の欠落として UsageError を投げる。
 * @param {string} path
 * @param {string} hint
 * @param {import("./lib/read-json.mjs").JudgeIo} io
 */
function requireJson(path, hint, io) {
  if (!io.exists(resolve(io.cwd, path))) throw new UsageError(`${path} が無い（${hint}）`);
  return readJsonFile(path, io);
}

/**
 * 引数を読む。
 * @param {string[]} argv
 * @returns {{ dir: string, target: string, write: boolean }}
 */
function parseArgs(argv) {
  const parsed = parseFlags(argv, { values: ["--slug-dir", "--target"], bools: ["--write"] });
  if (parsed.error !== undefined) throw new UsageError(parsed.error);
  const opts = stripDashes(parsed.strings);
  const dir = opts["slug-dir"];
  if (!nonEmptyString(dir)) throw new UsageError("--slug-dir が要る");
  if (!nonEmptyString(opts.target) || !/^[a-z0-9][a-z0-9-]*$/.test(opts.target))
    throw new UsageError("--target が要る（小文字の英数字とハイフン）");
  return { dir, target: opts.target, write: parsed.bools["--write"] === true };
}

/**
 * 判定に使うファイルを読む。verify-metadata.json は、読めたら先に onVerify へ渡す（判定できないときにも書き戻すため）。
 * @param {{ dir: string, target: string }} args
 * @param {import("./lib/read-json.mjs").JudgeIo} io
 * @param {(path: string, doc: unknown) => void} onVerify
 */
function loadInput({ dir, target }, io, onVerify) {
  const newDir = join(dir, "new", target);
  const verifyPath = join(newDir, "verify-metadata.json");
  const verify = requireJson(verifyPath, "assets/verify-metadata-template.json から作る", io);
  onVerify(verifyPath, verify);
  const measurementsPath = join(newDir, "overflow.json");
  return {
    slugDir: dir,
    target,
    verify,
    metadata: requireJson(join(dir, "metadata.json"), "spec-parity suite を先に終える", io),
    strengthPlan: requireJson(
      join(dir, "strength-plan.json"),
      "spec-parity suite で強度の計画を書く",
      io,
    ),
    strengthReport: requireJson(
      join(dir, "strength-report.json"),
      "spec-parity suite で強度の実行の結果を保存する",
      io,
    ),
    replaceMetadata: requireJson(
      join(newDir, "replace-metadata.json"),
      "parity-replace で新側を green にする",
      io,
    ),
    currentReport: requireJson(
      join(dir, "suite-report.json"),
      "suite で現行の e2e の結果を保存する",
      io,
    ),
    newReport: requireJson(
      join(newDir, "suite-report.json"),
      "verify で新側の e2e の結果を保存する",
      io,
    ),
    measurements: io.exists(resolve(io.cwd, measurementsPath))
      ? readJsonFile(measurementsPath, io)
      : null,
    perf: loadPerf(dir, verify, io),
  };
}

/**
 * 性能の判定に使うファイルを読む。perf-metadata.json が無ければ、基準が無いものとして扱う。
 * 採取のパスは、perf-stats.mjs と同じくリポジトリのルートからの相対パスである（convergence-check もルートで実行する）。
 * 採取を読めないときは null にし、判定で採り直しの理由にする。
 * @param {string} dir
 * @param {unknown} verify
 * @param {import("./lib/read-json.mjs").JudgeIo} io
 * @returns {{ metadata: unknown, current: unknown, next: unknown }}
 */
function loadPerf(dir, verify, io) {
  const metaPath = join(dir, "perf-metadata.json");
  if (!io.exists(resolve(io.cwd, metaPath))) return { metadata: null, current: null, next: null };
  const metadata = readJsonFile(metaPath, io);
  const perf = isPlainObject(metadata) ? metadata.performance : null;
  const record = isPlainObject(verify) ? verify.performance : null;
  return {
    metadata,
    current: optionalJson(isPlainObject(perf) ? perf.samples : null, io),
    next: optionalJson(isPlainObject(record) ? record.new_samples : null, io),
  };
}

/**
 * パスが文字列で、ファイルがあれば読む。無いか読めなければ null。
 * @param {unknown} path
 * @param {import("./lib/read-json.mjs").JudgeIo} io
 */
function optionalJson(path, io) {
  // perf-stats.mjs と同じく、リポジトリの外の JSON（絶対パスと ..）を採取として読まない
  if (!nonEmptyString(path) || isAbsolute(path) || path.split(/[\\/]/u).includes("..")) return null;
  if (!io.exists(resolve(io.cwd, path))) return null;
  try {
    return readJsonFile(path, io);
  } catch {
    return null;
  }
}

/**
 * verify-metadata.json に converged と convergence を書く。
 * @param {{ path: string, doc: Record<string, unknown> }} target
 * @param {Record<string, unknown> & { converged: boolean }} convergence
 * @param {import("./lib/read-json.mjs").JudgeIo} io
 */
function writeConvergence(target, convergence, io) {
  target.doc.converged = convergence.converged;
  target.doc.convergence = convergence;
  writeJsonFile(io, target.path, target.doc);
}

/**
 * @param {string[]} argv - process.argv.slice(2)
 * @param {Partial<import("./lib/read-json.mjs").JudgeIo>} [deps]
 * @returns {number}
 */
export function main(argv, deps = {}) {
  const io = judgeIo(deps);
  /** @type {{ path: string, doc: Record<string, unknown> }[]} */
  const writable = [];
  // 判定できなかったときは、前の実行が残した converged: true を残さない
  const onUsageError = (/** @type {Error} */ e) => {
    const failed = {
      tool: "convergence-check",
      version: VERSION,
      converged: false,
      judged: false,
      error: e.message,
    };
    for (const w of writable) writeConvergence(w, failed, io);
  };
  return runJudge({ io, usage: USAGE, onUsageError }, () => {
    const args = parseArgs(argv);
    const input = loadInput(args, io, (path, doc) => {
      if (args.write && isPlainObject(doc)) writable.push({ path, doc });
    });
    const result = judgeConvergence(input);
    io.stdout(jsonText(result));
    for (const w of writable) writeConvergence(w, result, io);
    if (result.converged) return 0;
    const text = result.reasons.map((r) => `[${r.category}] ${r.message}`).join(" / ");
    io.stderr(`error: 収束していない。${text}\n`);
    return 1;
  });
}

if (isCliEntry(import.meta.url)) {
  // process.exit は書き込み中の stdout を捨てるため、終了コードだけ設定して自然終了させる。
  process.exitCode = main(process.argv.slice(2));
}
