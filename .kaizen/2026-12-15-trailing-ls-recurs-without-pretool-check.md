---
date: 2026-12-15
type: hook
priority: medium
confidence: high
status: rejected
applied-to: ["rejected: 実行前に検出する Hook は、効果と費用が見合わない（Issue #1298）"]
recurrence-of: [2026-09-29-probe-ls-at-exit-position.md]
session: claude-code
---

# 呼び出しの最後に置いた ls の有無の確認が、6 回目も exit 2 で呼び出し全体を失敗させた

## 事象

Issue #1299 で vitest の設定と setupFiles を読む呼び出しの最後に、`ls scripts/lib/testing/*.mutations.json 2>/dev/null` を置いた。
ミューテーションテストの定義ファイルが無かったので `ls` が exit 2 で終わり、設定は読めていたのに呼び出し全体がエラーとして記録された。
エラーの後に、`tool-error-guides.json` の `check-at-exit-position` の案内が表示された。

## 根本原因

- なぜ exit 2 になったか: 終了コードを決める最後の位置に、無いことがありうるパスへの `ls` を置いた。
- なぜ置いたか: 「ついでに有無も見る」確認を、読む処理の後ろに足した。確認の失敗が呼び出し全体の失敗になることを、書く時点で考えなかった。
- なぜ防げなかったか: 今ある仕組みは、エラーになった後に案内を出す `check-at-exit-position` だけで、実行する前には何も検出しない。
  `2026-09-29-probe-ls-at-exit-position.md` の 2026-11-23 の追記は、実行前に検出する仕組みを先に検討すると決めたが、作られていない。

## 根拠

今回の呼び出しが `Exit code 2` で終わり、`check-at-exit-position` の案内が出たことで確かめた。
KEDB 照合（「終了コード」「ls」と「exit-position」「ls」）で `2026-09-29-probe-ls-at-exit-position.md`（applied）が一致した。
根本原因（最後の位置の `ls` の有無の確認）が同じなので、同じ原因の再発として扱う。この学びの再発は 6 回目である。

## 既存の規約

- 扱い: 強制なし
- 場所: `docs/agent-principles.md`「シェルの書き方」の「終了コードを決める最後の位置に条件式を置かない」と「結果として期待される 0 以外の終了コード（grep の該当なしなど）は、値を保存して分岐し、呼び出し全体の終了コードにしない」。`AGENTS.md` が取り込むので、セッションの開始時に読み込まれる。
- 照合した範囲: `AGENTS.md`・`docs/agent-principles.md`・`scripts/hooks/tool-error-guides.json` を「最後の位置」「exit-position」で検索した。実行前に検出する Hook は無い。

## 食い違い

- 相手: なし
- 判断: なし

## 提案

Bash の PreToolUse で、呼び出しの最後の文が `ls <パス>` か `[ ... ] && ...` の形なら止め、`if [ -e <パス> ]; then ...; fi` の形を案内する検査を足すかを、効果と費用で決める。

- 効果: 同じ原因の再発が 6 回あり、規約と事後の案内では防げていない。誤ると kaizen の commit 前のチェックが止まり、抽出の手間がかかる。
- 費用: 判定の正規表現は `tool-error-guides.json` の `check-at-exit-position` の `input` と同じ形を使える。誤検知（意図して最後に置いた `ls`）は、止めずに案内を出すだけにすれば影響が小さい。

## 判断（2026-12-15・Issue #1298）

実行前に検出する Hook は作らない。利用者が決めた。
このリポジトリの手元の会話の記録で Bash の呼び出し 13,439 件を数えると、最後が `ls <パス>` か `[ ... ] && ...` の呼び出しは 203 件で、失敗は 19 件、成功は 184 件だった。
止める Hook にすると、失敗 19 件を防ぐために、成功した 184 件も止めることになる。
止めずに案内だけを出す Hook も、成功した 184 件に案内が出るので作らない。この案も示したうえで、利用者は作らない方を選んだ。
失敗した 1 件の損失は呼び出し 1 回分で、前の処理の出力は読める。失敗の後には `tool-error-guides.json` の `check-at-exit-position` の案内が出る。
