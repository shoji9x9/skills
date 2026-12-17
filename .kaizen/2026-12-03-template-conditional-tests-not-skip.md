---
date: 2026-12-03
type: doc
priority: medium
confidence: medium
status: forgotten
applied-to: []
session: claude-code
---

# 雛形で決まった実行だけに当てるテストは、test.skip でなく、その実行でだけテストを作る

## 事象

Issue #1210 で、spec-parity に故障注入の雛形（`strength-api.e2e.template.ts`）を足した。
既存の strength の雛形に合わせて `test.skip` で書き、`.config/fallow/base.jsonc` の `weakened-tests` の上書きに足した。
手元の `fallow audit --base origin/main` が、上書きの追加（`rule-severity`）そのものをテストを弱める変更として検出した。
`PARITY_STRENGTH=1` のときだけ `test` を作る形（`perf.e2e.template.ts` と同じ）に変え、上書きを戻した。push の前に直した。

## 根本原因

- なぜ検出されたか → `weakened-tests` を外す上書きを足すことも、`fallow audit` はテストを弱める変更として数える
- なぜ上書きを足したか → 既存の雛形 2 つ（overflow・strength）が `test.skip` と上書きの組で、それを手本にした
- なぜ手本にしたか → 後から入った perf の雛形が「その実行でだけテストを作る」形で上書きを不要にしたことを、`suite-authoring.md` も `base.jsonc` の注記も書いていない

## 根拠

確信度は medium。`fallow audit` の出力は `weakened-tests:.fallowrc.json:0:weakened-tests error -> off for ...strength-api.e2e.template.ts...,kind=rule-severity` だった。
形を変えて上書きを戻した後、`fallow audit` は exit 0 になり、recipe-box での強度の確認も `validated: true` のままだった。観測は 1 回である。
KEDB 照合（「weakened-tests」と「fallow」、「test.skip」と「雛形」）で、次の 2 件が一致した。
`2026-11-06-ci-only-fallow-audit-not-run-before-push.md` と `2026-12-02-generated-config-edited-directly.md` である。
前者の提案（push の前に手元で `fallow audit` を実行する）は今回の検出に役立ったが、原因は別である。
後者は生成物を直接直した事象で、原因が違う。

## 既存の規約

- 扱い: なし
- 場所: `docs/tooling.md` の fallow の節は、意図して弱めるときに理由付きの `fallow-ignore-next-line weakened-tests` を書くと定める。雛形で上書きを足さない書き方は書いていない
- 照合した範囲: `AGENTS.md`・`docs/`・`.agents/rules/`・`skills/spec-parity/` を「weakened-tests」で検索した

## 食い違い

- 相手: なし
- 判断: なし

## 提案

spec-parity の `references/suite-authoring.md`「置き場所」と `.config/fallow/base.jsonc` の注記に、決まった環境変数の実行でだけ動くテストは、その実行でだけ `test` を作り、上書きを足さないと書く。

- overflow と strength の雛形も同じ形に寄せ、上書きを消せるかを確かめる
- 機構は作らない（`fallow audit` が既に検出する）
