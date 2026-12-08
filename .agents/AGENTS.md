# Antigravity CLI が読む規約

Antigravity CLI（`agy`）は、リポジトリのルートの `AGENTS.md` に加えてこのファイルを読む。
`agy` は `AGENTS.md` の `@path` の取り込みを展開しないので、`AGENTS.md` が取り込む文章の規約と使わない語の一覧を、ここで `@[label](path)` の形で取り込む。
作業の原則は `.agents/GEMINI.md` で取り込む。`agy` は取り込みを展開した後の大きさで 1 ファイルを 24,000 バイトまで読むので、ファイルを分けている。
取り込む文書を変えたら、2 つのファイルの取り込みを合わせて `AGENTS.md` の取り込みと同じ一覧にそろえる。

@[文章の規則](../skills/writing-style/references/rules.md)

@[このリポジトリでの文章の規則の対象](../docs/writing-style.md)

@[使わない語](../.textlint/word-list.md)
