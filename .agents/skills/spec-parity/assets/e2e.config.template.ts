/**
 * e2e の設定（雛形）— spec-parity
 *
 * このファイルは、プロジェクトへコピーして使う雛形である。コピー先はプロジェクトのルートの `e2e.config.ts` にする。
 * 既に e2e.config.ts があれば上書きせず、targets を既存の設定に足す。
 *
 * - targets: current と new の 2 つ。URL は tests/parity/sides.ts が環境変数から解決する。渡していない側は入れない
 * - 操作中のエラーは、e2e が結果の JSON（.e2e/report.json）の appLog に残す。設定は要らない（init script と reporter を入れない）
 * - tests: e2e のデフォルト（tests/**\/*.e2e.ts）のまま。tests/parity/ の部品は *.e2e.ts でないので集められない
 * 幅は、web() の viewport で決める（デフォルトの幅を変えたいときだけ書く）。横のはみ出しは、テストの中の browser.setViewport で幅を変えて測る。
 *
 * agent のステップ（agent.act・agent.assert）を使うときだけ、agents（モデルの設定）と secrets（秘密の値の宣言）を足す。
 * 例: import { claudeCode } from "@e2e-dev/acp"; と agents: { default: { executor: claudeCode({ model: "sonnet" }) } }。
 * cache は書かない。CI での実行と .e2e/cache/ の commit は、spec-parity の references/e2e-runner.md「CI での実行」「記録を commit する」に従う。
 */
import { web } from "@e2e-dev/web";
import type { E2EConfig } from "e2e";
import { SIDES } from "./tests/parity/sides.ts";

const engine = () => web();

const targets = [
  ...(SIDES.current
    ? [{ name: "current", engine: engine(), app: { url: SIDES.current.app } }]
    : []),
  ...(SIDES.new ? [{ name: "new", engine: engine(), app: { url: SIDES.new.app } }] : []),
];

const config: E2EConfig = {
  targets,
  reporters: ["list"],
};

export default config;
