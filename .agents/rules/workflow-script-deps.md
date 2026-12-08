---
paths:
  - ".github/workflows/**"
  - "scripts/weekly/**"
  - "scripts/monthly/**"
  - "scripts/mutation/**"
  - "scripts/lib/**"
applyTo: ".github/workflows/**,scripts/weekly/**,scripts/monthly/**,scripts/mutation/**,scripts/lib/**"
trigger: model_decision
description: "ワークフローが起動するスクリプトの依存。対象: .github/workflows/**, scripts/weekly/**, scripts/monthly/**, scripts/mutation/**, scripts/lib/**"
---

# ワークフローが起動するスクリプトの依存

外部のパッケージ（`typescript`・`js-yaml` など）を import するスクリプトを `node` で起動するワークフローには、起動の前に依存を入れるステップ（`pnpm install`）を置く。
手元と CI のテストは依存を入れた作業ツリーで実行するので、このステップが無いことはマージの後の実行まで見つからない。

- スクリプトか、スクリプトが読み込むファイル（`scripts/lib/` の共有モジュールなど）に外部のパッケージの import を足したときは、それを読み込むスクリプトを起動するワークフローを `.github/workflows/` の grep で挙げる。依存を入れるステップがあるかは、ジョブごとに確かめる。
- 依存を入れるステップが無いワークフローから起動するスクリプトは、依存なしで動くことを、マージの前に確かめる。`pnpm install` をしていない使い捨ての作業ツリー（`git worktree add` だけで作るもの）で、ワークフローと同じ呼び出しで起動する。
