---
date: 2026-12-03
type: config
priority: high
confidence: high
status: applied
applied-to: [.config/skills/shoji9x9/kaizen.jsonc]
session: claude-code
---

# kaizen の commit 前のチェックで、lifecycle の検査が負荷の高いときに 8 秒の締め切りを超える

## 事象

Issue #1154 の commit で、kaizen の commit 前のチェックが 3 回続けて「lifecycle 検査がチェックの締め切り（8 秒）までに終わりませんでした」で止めた。
同じマシンで Android エミュレータと Gradle が動いていて、load average は 13 だった。
`kaizen-status-check.sh` を単独で実行すると、負荷が高いときは 9.5 秒、負荷が下がった後（load average 3）は 3.8 秒かかった。
利用者に確かめ、負荷が下がるのを待ってから commit した。

同じ日の Issue #1043 の commit で、同じ理由で 2 回続けて止められた。load average は 13.98 だった。
利用者に確かめて負荷が下がるのを待ち、その間は PR の作成と pr-finalize-loop に進めなかった。

Issue #1295 の commit で、同じ理由で 1 回止められた。load average は 6.95 で、前の 2 回（13 前後）より低い負荷でも締め切りを超えた。
もう一度 commit を実行すると、lifecycle の検査は締め切りまでに終わった。

## 根本原因

- なぜ止まったか → lifecycle の検査が締め切りの 8 秒を超え、チェックが判定できないとしてブロックした
- なぜ超えたか → 検査は `.kaizen/` の 218 件の学びをすべて読み、負荷の低いときでも 3.8 秒かかる。締め切りとの差は 2 倍ほどしかなく、別の作業でマシンの負荷が上がると超える
- なぜ差が小さいか → 締め切りはデフォルトの 8 秒のままで、学びの件数と、同じマシンで別の重い作業を動かす使い方を見込んでいない

## 根拠

確信度は high。#1154 の記録と同じ原因（締め切りがデフォルトの 8 秒のままで、負荷の高いときに lifecycle の検査が超える）で再発した。
所要時間は同じマシンで負荷の高いときと低いときの両方を測った。
学びの件数が増えると所要時間がどう増えるかは測っていない。
最初の記録の時点では、KEDB 照合（「締め切り」と `kaizen-precommit-gate`、「lifecycle」と `precommit_deadline_seconds`）で同じ事象の記録は見つからなかった。
Issue #1043 での再発では、同じ KEDB 照合がこのノートに一致した。`kaizen.jsonc` に `precommit_deadline_seconds` はまだ無い。
Issue #1295 での再発（3 回目）も、同じ原因（締め切りがデフォルトの 8 秒のまま）で、load average 6.95 で起きた。負荷が 13 に届かなくても超えることが分かった。

## 既存の規約

- 扱い: なし
- 場所: `.config/skills/shoji9x9/kaizen.jsonc` に `precommit_deadline_seconds` が無く、デフォルトの 8 秒を使っている
- 照合した範囲: `.config/skills/shoji9x9/kaizen.jsonc`・`.kaizen/`

## 食い違い

- 相手: なし
- 判断: なし

## 提案

`.config/skills/shoji9x9/kaizen.jsonc` に `precommit_deadline_seconds` を足し、負荷の高いときの所要時間（9.5 秒）に余裕を持たせた値（20 秒など）にする。

- 判定の内容は変わらず、待つ時間だけが延びる。commit のたびに待つ時間の上限が延びるので、値は所要時間を測り直して決める
- 代わりに、`kaizen-status-check.sh` が学びをすべて読む処理を速くする案もある。どちらにするかは適用するときに決める
