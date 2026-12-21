---
date: 2026-12-09
type: rule
priority: medium
confidence: medium
status: applied
applied-to: [.agents/rules/eval-assertion-discrimination.md]
session: claude-code
---

# run の出力から足した eval の assertion が、スキルの条件付きの取り決めと合わなかった

## 事象

PR #1260 のレビューで、eval 3 に足した assertion（frontmatter に `trigger: model_decision` と「対象:」で終わる `description` がある）が指摘された。
`skills/multiagent-setup/references/rules.md:18` は「Antigravity を対象にするときは、`trigger` と `description` も書く」と条件付きで定めている。
eval 3 の prompt と fixture には、Antigravity を対象にする条件が無かった。
そのため、取り決めどおりに `trigger` を書かない run は落ち、条件を無視して常に書く run は通る assertion になっていた。
assertion を外し、prompt で Antigravity を対象にすると書いた eval 10 を足して直した（with_skill 4/4、without_skill 0/4）。

## 根本原因

- なぜ assertion が取り決めと合わなかったか: 前のレビューが「eval 3 で作られた rule が根拠だが assertion で固定されていない」と指摘した。そこで、iteration-16 の新版の run の出力（`trigger: model_decision` が付いた）をそのまま assertion にした。
- なぜ出力をそのまま assertion にしたか: run が取り決めどおりに動いた証拠だと受け取り、どの条件のときにその出力を求めているかを `rules.md` で読み直さなかった。
- なぜ読み直さなかったか: `rules.md` はこの PR で自分が書いた文書で、内容を覚えているつもりでいた。`eval-assertion-discrimination.md`「原本と合っているか」は fixture から要求を逆算することを禁じているが、run の出力から逆算する形は例に挙がっていない。

## 根拠

根本原因はこのセッションの振り返りで、同じ原因での再発は確かめていないので medium にした。

- レビューのスレッド PRRT_kwDOSszyIc7BfUJV（PR #1260 の `evals/multiagent-setup/evals.json:77`）。
- iteration-17 の eval 3 の run は 8/8 だったが、レビューの指摘どおり、条件を無視した run も同じく通る形だった。

## 既存の規約

- 扱い: 明確
- 場所: `.agents/rules/eval-assertion-discrimination.md`「原本と合っているか」（paths が `evals/**` に当たる）。「assertion が求める挙動がスキルの取り決めに実在するかを、`SKILL.md` と `references/` を開いて確かめる」「fixture に置いた値から逆算して要求を作らない」
- 照合した範囲: `AGENTS.md`・`docs/agent-principles.md`・`.agents/rules/`・`docs/` を「原本と合」「逆算」「条件付き」で検索した。
- 守られなかった理由: 規約は fixture の値からの逆算を挙げ、run の出力からの逆算を挙げていない。自分で書いた原本は読み直さなくてよいと判断した。

## 食い違い

- 相手: なし
- 判断: なし

## 失敗の種類

- 種類: 規則を破る
- 理由: `.agents/rules/eval-assertion-discrimination.md`「原本と合っているか」は明確にあったが、run の出力があることや自分で書いた原本であることを言い訳にして原本の条件を読み直さなかった

## 提案

`eval-assertion-discrimination.md`「原本と合っているか」に、run の出力から assertion を作るときも原本の条件（「〜を対象にするときは」など）を読み、prompt と fixture が条件を満たすかを確かめると足す。

- 破るときの言い訳と、それでも従う理由を添える。

- 言い訳 1: 「run がもう取り決めどおりに出力した」。run の出力は、その prompt で起きたことを示すだけで、スキルがどの条件でそれを求めるかを示さない。
- 言い訳 2: 「原本は自分が書いたので覚えている」。今回は自分で書いた 1 文の条件を落とした。書いた本人でも、assertion を書く時点で該当の節を開いて読む。
