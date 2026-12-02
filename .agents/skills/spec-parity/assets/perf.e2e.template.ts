/**
 * 性能を採るテスト（雛形）— spec-parity
 *
 * このファイルは、プロジェクトへコピーして使う雛形である。コピー先は `tests/<slug>/perf.e2e.ts` にする。
 * `<slug>` は対象機能の slug に置き換える（import のパスは、tests/parity/ を指すように直す）。
 *
 * metadata.json の capture_conditions に宣言したページ（pages）と幅（viewports）の組ごとに、テストを 1 つ作る。
 * 1 回のテストで 1 回だけ読み込み、次の 4 つを読んで、1 回分の記録を 1 ファイルに書く。
 *   lcp  … 最後の largest-contentful-paint の startTime（ms）。候補が出ない頁は null。
 *   cls  … layout-shift をセッションウィンドウ（直前のずれから 1 秒以内・最初のずれから 5 秒以内）にまとめた合計の最大値。
 *          入力の直後のずれは除く（https://web.dev/articles/cls の定義）。
 *   tbt  … longtask の (duration − 50ms) の合計（ms。TBT 相当。FCP から TTI までに限らない）。
 *   ttfb … navigation の responseStart（ms）。
 * 読み方は parity-suite の性能の採取と同じである。値は読み込みから PARITY_PERF_SETTLE_MS の間に出たエントリを、
 * PerformanceObserver の buffered で読む。
 *
 * 回数は e2e の --repeat-each で決める。e2e は試行ごとにブラウザのコンテキストを作り直すので、各回はキャッシュの無い状態で読み込む。
 * 1 回目はウォームアップとして、spec-parity に同梱した perf-records.mjs が捨てる。
 * 判定はしない。記録を集めて採取（perf-samples.json）にするのは perf-records.mjs で、比べるのは同梱の perf-stats.mjs である。
 * 採るのは PARITY_PERF_CAPTURE=1 の実行だけで、それ以外の実行（スイートの green の確認）ではテストを作らない。
 * スイートのほかのテストと一緒に実行すれば、このファイルにテストが無くても e2e は失敗しない（e2e 0.24.0 で確かめた）。
 *
 * 環境変数は次のとおりである。
 *   PARITY_PERF_CAPTURE   … "1" の実行でだけ採る。
 *   PARITY_SLUG           … 対象機能の slug（採るときは必須）。
 *   PARITY_NEW_TARGET     … new で採るとき必須（replace-strategy の target の名前）。
 *   PARITY_PERF_SETTLE_MS … 読み込みの後、値を読むまでの時間（デフォルト 3000）。
 *   PARITY_REPO_ROOT      … .replace/ を持つリポジトリのルート（省略時は cwd）。
 * 出力先は、現側が `.replace/parity/<slug>/perf-runs/`、新側が `.replace/parity/<slug>/new/<target>/perf-runs/` である。
 * 雛形は出力先を消さない。採る前に利用者が消す（spec-parity の references/performance.md の手順）。
 * 前の実行の記録が残っていると、perf-records.mjs が採り直しを求めて止まる。
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { arch, cpus, platform } from "node:os";
import { join } from "node:path";
import { sideOf } from "../parity/sides.ts";
import { test } from "../parity/test.ts";

// perf-records.mjs の RUN_VERSION と同じ値にする
const PERF_RUN_VERSION = "1";

// TODO: ログインが要るページを測るなら、スイートの test.setup で保存したロール名を書く（spec-parity の references/suite-authoring.md「認証」）。
// e2e は、選んだテストが使うセッションの setup を、別のファイルにあっても実行する。ロールを書かないと、ログインの画面を測ることになる
// （そのときは下の到達の確認でテストが失敗し、記録を書かない）。
const SESSION_ROLE: string | null = null;

type Viewport = { width: number; height: number };
type Shift = { at: number; value: number };
// ページの中で読んだ値。cls はずれの一覧から Node の側でまとめる
type PageReading = { lcp: number | null; shifts: Shift[]; tbt: number; ttfb: number };
// ページの中で読んだ、コンテキストの設定。違えば別の内容や描画を測るので、perf-stats.mjs が両側で突き合わせる
type PageContext = {
  location: string;
  userAgent: string;
  devicePixelRatio: number;
  language: string;
  timezone: string;
};

// テストが使う fixture の形（@e2e-dev/web の WebApp と Browser のうち、使うものだけ）
type Fx = {
  app: { baseUrl: string; open(path: string): Promise<void> };
  browser: {
    setViewport(size: Viewport): Promise<void>;
    evaluate<T>(fn: (arg: number) => T | Promise<T>, arg: number): Promise<T>;
  };
};

function requireName(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} が未設定`);
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(v))
    throw new Error(`${name} がディレクトリ名の形でない: ${v}`);
  return v;
}

// オブジェクトなら key の値を、そうでなければ undefined を返す
function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined;
}

// 宣言の形は overflow-check.mjs と perf-records.mjs が確かめるので、ここでは読めることだけを確かめる
function declaration(root: string): { pages: string[]; viewports: Viewport[] } {
  const cc = field(
    JSON.parse(readFileSync(join(root, "metadata.json"), "utf8")),
    "capture_conditions",
  );
  const pages = field(cc, "pages");
  const viewports = field(cc, "viewports");
  if (!Array.isArray(pages) || !Array.isArray(viewports))
    throw new Error("metadata.json の capture_conditions に pages と viewports が無い");
  return {
    pages: pages.map(String),
    viewports: viewports.map((v) => ({ width: Number(v.width), height: Number(v.height) })),
  };
}

function settleMs(): number {
  const v = Number(process.env.PARITY_PERF_SETTLE_MS ?? "3000");
  if (!Number.isInteger(v) || v < 0)
    throw new Error(`PARITY_PERF_SETTLE_MS は 0 以上の整数: ${String(v)}`);
  return v;
}

// 対象の置き場所。違えばネットワークの遅れが TTFB・LCP に入るので、perf-stats.mjs が両側で突き合わせる
function placement(baseUrl: string): "loopback" | "remote" {
  const host = new URL(baseUrl).hostname;
  return host === "localhost" || host === "[::1]" || host.startsWith("127.")
    ? "loopback"
    : "remote";
}

// ページの中で実行する。evaluate は関数を文字列にしてページへ渡すので、この関数の外の名前を参照しない。
// 出典: https://developer.mozilla.org/docs/Web/API/PerformanceObserver/observe（buffered）、
// https://web.dev/articles/lcp・https://web.dev/articles/cls・https://web.dev/articles/tbt
function readInPage(settle: number): Promise<PageReading> {
  return new Promise<PageReading>((resolve) => {
    const out: PageReading = { lcp: null, shifts: [], tbt: 0, ttfb: 0 };
    const nav = performance.getEntriesByType("navigation")[0];
    out.ttfb = nav instanceof PerformanceNavigationTiming ? nav.responseStart : 0;
    const onLcp = (entries: PerformanceEntryList) => {
      const last = entries.at(-1);
      if (last) out.lcp = last.startTime;
    };
    // LayoutShift は TypeScript の DOM の型に無いので、使う欄を持つかで確かめる
    const isLayoutShift = (
      e: PerformanceEntry,
    ): e is PerformanceEntry & { value: number; hadRecentInput: boolean } =>
      "value" in e && "hadRecentInput" in e;
    const onShift = (entries: PerformanceEntryList) => {
      for (const e of entries) {
        if (isLayoutShift(e) && !e.hadRecentInput)
          out.shifts.push({ at: e.startTime, value: e.value });
      }
    };
    const onLongTask = (entries: PerformanceEntryList) => {
      for (const e of entries) out.tbt += Math.max(0, e.duration - 50);
    };
    const observers: [PerformanceObserver, (e: PerformanceEntryList) => void][] = [
      [new PerformanceObserver((l) => onLcp(l.getEntries())), onLcp],
      [new PerformanceObserver((l) => onShift(l.getEntries())), onShift],
      [new PerformanceObserver((l) => onLongTask(l.getEntries())), onLongTask],
    ];
    observers[0][0].observe({ type: "largest-contentful-paint", buffered: true });
    observers[1][0].observe({ type: "layout-shift", buffered: true });
    observers[2][0].observe({ type: "longtask", buffered: true });
    setTimeout(() => {
      // コールバックは非同期なので、まだ渡されていないエントリを取り出してから返す
      for (const [observer, handle] of observers) {
        handle(observer.takeRecords());
        observer.disconnect();
      }
      resolve(out);
    }, settle);
  });
}

// ページの中で実行する。evaluate に渡すので、この関数の外の名前を参照しない（引数は使わない）
function readContext(_unused: number): PageContext {
  return {
    location: location.href,
    userAgent: navigator.userAgent,
    devicePixelRatio: window.devicePixelRatio,
    language: navigator.language,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  };
}

// セッションウィンドウ: 直前のずれから 1 秒を超えるか、最初のずれから 5 秒を超えたら次の窓にする
function sessionWindowCls(shifts: Shift[]): number {
  let max = 0;
  let sum = 0;
  let first = -Infinity;
  let prev = -Infinity;
  for (const s of [...shifts].sort((a, b) => a.at - b.at)) {
    if (s.at - prev > 1000 || s.at - first > 5000) {
      sum = 0;
      first = s.at;
    }
    sum += s.value;
    prev = s.at;
    max = Math.max(max, sum);
  }
  return max;
}

// 1 回分の記録を、書きかけを残さずに書く
function writeRun(dir: string, doc: Record<string, unknown>): void {
  mkdirSync(dir, { recursive: true });
  const out = join(dir, `${randomUUID()}.json`);
  const tmp = `${out}.tmp-${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(doc, null, 2)}\n`);
  renameSync(tmp, out);
}

// 開いたページが測るはずのページか（ログインの画面などへ移されていないか）。
// 期待する URL は、app.open と同じく baseUrl の後ろに path を付けて組み立て、origin・pathname・search・hash をそれぞれ完全一致で比べる。
// hash も比べるのは、ハッシュで画面を切り替えるアプリ（/#/orders）で、/#/login へ移されたのを見逃さないためである
function reached(href: string, baseUrl: string, page: string): boolean {
  const got = new URL(href);
  const want = new URL(`${baseUrl}${page}`);
  return (
    got.origin === want.origin &&
    got.pathname === want.pathname &&
    got.search === want.search &&
    got.hash === want.hash
  );
}

// 記録のうち、ページと機械から読んだ値。機械の指紋が読めない環境（cpus() が空を返すコンテナなど）では、比べられる記録を書けないので失敗させる
function measured(reading: PageReading, context: PageContext): Record<string, unknown> {
  const cpuList = cpus();
  const cpuModel = cpuList[0]?.model;
  if (!cpuModel) throw new Error("CPU の情報を読めない（os.cpus() が空）ので、性能を比べられない");
  return {
    values: {
      lcp: reading.lcp,
      cls: sessionWindowCls(reading.shifts),
      tbt: reading.tbt,
      ttfb: reading.ttfb,
    },
    context: {
      user_agent: context.userAgent,
      device_pixel_ratio: context.devicePixelRatio,
      language: context.language,
      timezone: context.timezone,
    },
    runner: { platform: platform(), arch: arch(), cpu_model: cpuModel, cpu_count: cpuList.length },
  };
}

// 1 組を 1 回測って記録を書くテストの本体
function measure(
  ctx: { slug: string; root: string; settle: number },
  pair: { page: string; viewport: Viewport },
) {
  return async ({ app, browser }: Fx) => {
    const { slug, root, settle } = ctx;
    const { page, viewport } = pair;
    const side = sideOf(app.baseUrl);
    const target = side === "new" ? requireName("PARITY_NEW_TARGET") : null;
    const dir = target === null ? join(root, "perf-runs") : join(root, "new", target, "perf-runs");
    await browser.setViewport(viewport);
    const startedAt = Date.now();
    await app.open(page);
    const reading = await browser.evaluate(readInPage, settle);
    const context = await browser.evaluate(readContext, 0);
    const finishedAt = Date.now();
    if (!reached(context.location, app.baseUrl, page))
      throw new Error(
        `測るはずの ${page} ではなく ${context.location} を開いた（ログインが要るなら SESSION_ROLE を書く）`,
      );
    writeRun(dir, {
      version: PERF_RUN_VERSION,
      side,
      slug,
      target,
      page,
      viewport,
      started_at_ms: startedAt,
      finished_at_ms: finishedAt,
      settle_ms: settle,
      ...measured(reading, context),
      target_placement: placement(app.baseUrl),
    });
  };
}

if (process.env.PARITY_PERF_CAPTURE === "1") {
  const slug = requireName("PARITY_SLUG");
  const root = join(process.env.PARITY_REPO_ROOT ?? process.cwd(), ".replace", "parity", slug);
  const ctx = { slug, root, settle: settleMs() };
  const { pages, viewports } = declaration(root);
  for (const viewport of viewports) {
    for (const page of pages) {
      // テストの名前は perf-records.mjs が結果の JSON の中の組を探すのに使う。形を変えない
      const title = `性能の採取 ${page} ${viewport.width}x${viewport.height}`;
      const body = measure(ctx, { page, viewport });
      if (SESSION_ROLE === null) test(title, body);
      else test(title, { session: SESSION_ROLE }, body);
    }
  }
}
