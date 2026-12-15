---
date: 2026-12-01
type: rule
priority: low
confidence: medium
status: forgotten
applied-to: []
session: claude-code
---

# PID 名前空間の内と外で読んだ番号（PID・セッション）を、そのまま等しいかで比べない

## 事象

Issue #1190 で、eval の sandbox の `--verify` に stage 7 を足した。run の中で `/proc/self/stat` から読んだセッションの番号を、ホストで読んだ `eval-sandbox.sh` のセッションの番号（`HOST_SID`）と比べ、等しければ失敗にした。
run は別の PID 名前空間にいるので、2 つの番号は別の番号の空間の値である。
ホストのセッションの番号も 1 になる環境（コンテナの init がセッションを持つ場合など）では、正しく隔離できていても番号が偶然一致し、stage 7 が失敗を報告する。
commit の前の `/code-review --fix` がこれを指摘し、番号を比べるのは PID 名前空間が同じときだけに直した。

## 根本原因

1. なぜ別の空間の番号を比べたか → stage 6 が `HOST_PID` を run の中の項目と比べる形を、そのまま stage 7 に当てた
2. なぜ stage 6 の形をそのまま使えると考えたか → stage 6 は番号が一致しても comm で見分ける分岐を持つが、その分岐が要る理由（番号が名前空間ごとに付く）を、stage 7 の条件を書くときに読み直さなかった
3. なぜ読み直さなかったか → 比べる 2 つの値がどの名前空間で付いた番号かを、条件を書く前に 1 行ずつ書き出していない ← 根本原因

## 根拠

stage 6 のコメント（同じ番号を run の中のプロセスが持つことがある）と、code-review の指摘の `failure_scenario` が、このセッションで順に追える。
ホストのセッションが 1 の環境での誤検知は、bwrap のソースの順序からの判断で、実測していないので confidence は medium とした。
commit の前に直せたので priority は low とした。
KEDB 照合: 「名前空間 番号」「PID 名前空間」で一致は無かった（exit 1）。

## 既存の規約

- 扱い: 部分的
- 場所: `.agents/rules/state-space-and-mutation-proof.md`「識別子は、値に加えて名前空間も軸にする」
- 照合した範囲: `.agents/rules/`・`AGENTS.md`・`docs/agent-workflow.md` を「名前空間」で検索した。この節はレジストリのキーの名前空間を扱い、PID 名前空間の番号は例に無い

## 食い違い

- 相手: なし
- 判断: なし

## 提案

`.agents/rules/state-space-and-mutation-proof.md`「識別子は、値に加えて名前空間も軸にする」に、PID 名前空間の内と外で読んだ番号（PID・セッション・プロセスグループ）を例として足す。比べるのは同じ名前空間で読んだときだけにする、と書く。

- 新しいチェックは作らない。規約の例の追記で足りる
