---
date: 2026-12-08
type: rule
priority: medium
confidence: high
status: rejected
applied-to: ["rejected: 既存の規約 .agents/rules/external-tool-format-verification.md が扱う（Issue #1313）"]
session: claude-code
---

# agy の Stop の continue を実機で試さず、continuationActive だけで続けたかを決めた

## 事象

Issue #1245 で、Claude Code 向けの Hook を agy から呼ぶための変換の処理（`scripts/hooks/agy-hook-adapter.sh`）を書いた。
実際の `agy -p` で確かめたのは、PreToolUse の deny と SessionStart の injectSteps と、何も返さない Stop だけだった。
PR #1257 のレビューで、ask・allow と Stop の continue を実機で確かめていないと指摘された。
試すと、Stop の Hook が continue で続けさせた後も、次の Stop の入力の `continuationActive` は `false` のままで、`executionNum` だけが 1・2・3 と増えた。
変換の処理は `continuationActive` だけで `stop_hook_active` を決めていたので、包んだ Hook が書き直しを求め続け、`agy -p` が上限の時間まで終わらなかった。

## 根本原因

外部ツールの入力の欄の意味を、公式のドキュメントの記述だけで決めた。
なぜ実機で確かめなかったか。変換した出力の種類ごとに確かめる取り決めが無く、代表の deny が止まったことで、他の出力も受け付けられると見込んだ。
なぜ見込みで足りると思ったか。テストは変換の出力の形を固定するだけで、受け取る側の振る舞い（続けたかの印を立てるか）を確かめられないことを、テストを書いた時点で区別しなかった。

## 根拠

確信度の理由: 同じ Stop の Hook を、変換を通さずに直接登録して `continue` を返しても、`continuationActive` が `false` のまま `executionNum` が増えることを記録で確かめた。
`executionNum` も見るように直した後は、2 回目の Stop で `stop_hook_active` が true になり、`agy -p` が終わった。
KEDB 照合（「continuationActive」「実機」「stop_hook_active」）で、同じ原因の学びは見つからなかった。

## 既存の規約

- 扱い: 埋もれている
- 場所: `AGENTS.md`「確かめ方」の「新しく作った分岐や、新しく受け付ける入力は、その状態を実際に作って確かめる」と、`.agents/rules/external-tool-format-verification.md`
- 照合した範囲: `AGENTS.md`、`.agents/rules/`、`.kaizen/` を「実機」「実際に作って」で検索した

## 食い違い

- 相手: なし
- 判断: なし

## 提案

外部ツールの Hook の入出力を変換する処理を書いたら、変換する出力の種類ごと（deny・allow・ask・continue・注入）に実機で 1 回ずつ受け付けられることを確かめ、ループを止める印に使う欄は実測した値で決める。

- 適用先の候補は、`.agents/rules/external-tool-format-verification.md` に、ドキュメントで形を確かめた後も出力の種類ごとに実機で確かめることを足す形である。
