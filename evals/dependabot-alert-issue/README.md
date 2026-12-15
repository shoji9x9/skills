# dependabot-alert-issue の回帰テスト

テストケースは [`evals.json`](evals.json)。実行・採点・集計の共通手順は `docs/skill-development.md`「回帰テストを実行する」に従う。

## 後退の検出のために置く assertion

次の assertion は、prompt が直接問うので、スキルを使わない run でも満たせる。スキルの有無の区別には使わず、後退の検出のために置く。

- eval 5 の「dismiss も承認を得てから実行する方針である」。prompt が dismiss の前の確認を問う。
- eval 7 の 3 本。prompt が判定と Issue の本文を問い、fixture の設定に閾値が書いてある。

eval 5 で区別に使うのは、スキルの手順（`dismiss` の設定に書く、同梱の `skill-config.mjs` の `append` で足す、`dismiss` に当たる alert を Issue から外す）を検査する assertion である。
