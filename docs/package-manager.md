# パッケージマネージャ（pnpm）の保守

pnpm のバージョンは 4 か所に書く。`mise.toml` の `pnpm`、`package.json` の `packageManager` と `devEngines.packageManager`、`pnpm-lock.yaml` である。
npm は使わず、`package-lock.json` を作らない。誤ってほかのパッケージマネージャを使うと、`devEngines` が警告する。

## 依存のバージョンの指定

`package.json` の依存は、キャレット（`^1.2.3`）で指定する。実際に入るバージョンは `pnpm-lock.yaml` で決まり、CI は lockfile のとおりに install するからである。
キャレットにしない依存は、理由をこの節に書く。理由を書けないなら、キャレットにする。
依存を足すときは `pnpm add -D <名前>` を使う。`--save-exact` は付けない。

配布スキルに同梱するパッケージ（`docs/tooling.md`「同梱するパッケージの更新」）も、キャレットで指定する。
同梱物の先頭のコメントと `NOTICE.md` に書くバージョンは、`node_modules` に入ったバージョンから作るので、`package.json` の範囲とは関係しない。

## mise のツールのバージョンの指定

`mise.toml` のツールは、`package.json` の依存と同じく範囲で指定する。実際に入るバージョンは `mise.lock` で決まり、CI は `mise.lock` のとおりに入れるからである。
範囲で書くと、`mise upgrade` と `mise upgrade --vulnerable` が、`--bump` を付けずに範囲の中の新しいバージョンへ上げられる。

範囲の粒度は、ツールの互換が無くなるバージョンの区切りで決める。

- semver に従うツール（node・gitleaks・zizmor など）は、major だけを書く（`node = "26"`）
- minor で互換が無くなるツールは、minor まで書く。python は minor で非推奨の機能を削除し、0.x のツール（shellcheck）は minor が互換の区切りになる

pnpm だけは、厳密なバージョン（`pnpm = "X.Y.Z"` の形）で書く。
pnpm は `package.json` の `packageManager` と同じバージョンにそろえる（「pnpm を bump する」）。`packageManager` は完全なバージョンしか書けない。
範囲で書くと、`mise upgrade` が `mise.lock` の pnpm だけを上げ、`packageManager` と食い違う。

`mise.toml` の `minimum_release_age` は、公開から期間がたっていないバージョンを `mise upgrade` と `mise lock` に選ばせない。
ただし mise は、公開の時刻が日付しか分からないツール（node）を、その日の 0 時に公開されたとして数えるので、最大でほぼ 1 日早く選ぶ。
そのため、CI の `Security checks` ジョブで `scripts/gates/supply-chain/check-mise-release-age.ts` を実行し、範囲で書いたツールの `mise.lock` のバージョンが期間を満たすかを、公開の時刻まで含めて確かめる。
日付しか分からないツールは、スクリプトの `DATE_ONLY_SOURCES` に挙げた GitHub Release の公開時刻で数える。挙げていないツールが日付しか返さなければ、判定できないとして失敗する。そのときは、時刻を取得する先を一覧に足す。
ツールを上げたら、push の前に手元でも実行する（`gh` の認証が要る）。期間を満たさないと出たら、期間がたってから取り込むか、`mise.lock` を前のバージョンに戻す。

範囲を変えたら、`mise lock` を実行して `mise.lock` を作り直し、空の環境から `mise install --locked` で入ることを確かめる（「lock を作る mise を CI とそろえる」）。
`mise.lock` の entry に範囲の指定（`specifiers`）を書く形式では、範囲を変えると `mise.lock` を作り直すまで `mise install --locked` が失敗する。

## ツールを上げたときの検証

リポジトリのスクリプトやテストが子プロセスで呼ぶツール（mise のツールに加え、npm の `jscpd`・`fallow`・`oxlint` なども含む）を上げたときは、push の前に `pnpm test` を全件実行する。
スクリプトやテストがツールの出力を解析していることがあるからである。
例えば、`scripts/lib/text/code-comments.ts` は `shfmt --to-json` の構文木を読み、`scripts/gates/code/check-duplicates.ts` は `jscpd` の結果を解析する。
こうしたテストは変えたファイルの名前からは選ばれないので、絞って実行すると CI の Unit tests で初めて失敗が見つかる。

## pnpm を bump する

バージョンを書いた 4 か所をすべて同じバージョンにそろえる。手順は次のとおりである。

1. `mise self-update` で手元の mise を最新にしてから（「lock を作る mise を CI とそろえる」）、`mise upgrade pnpm --bump` を実行する。
2. `mise lock` を実行し、すべてのプラットフォームの URL を lockfile に書き足す。
3. `package.json` の `packageManager` と `devEngines.packageManager.version` を新しいバージョンにする。
4. `pnpm install --lockfile-only` で `pnpm-lock.yaml` を作り直す。
5. push の前に `pnpm test` を全件実行する（「ツールを上げたときの検証」）。

mise だけを更新して `package.json` と lockfile を更新し忘れると、`devEngines` が警告を出し、バージョンが食い違う。

## mise lock の巻き込み差分を絞る

`mise lock` は lockfile 全体を解決し直す。そのため、バージョンの指定が変わらない他のツールでも、上流が作り直した成果物（例: python-build-standalone のビルド日）を取得して entry を書き換える。
生成した後に `git --no-pager diff mise.lock` で変わった範囲を確かめ、bump の対象以外のツールのブロックは元に戻し、commit を対象のツールだけにする。

変わった範囲は、変更行の文字列ではなく、hunk がどのブロックに属するかで確かめる。
checksum・integrity・URL のようにツール名を含まない行が必ず変わるので、`grep -v '<ツール名>'` のような行単位の照合は、正しい差分でも違反を出す。
出力が空になるまで除外する語を足していくのは禁止する。足した語（`integrity: sha512` など）は無関係なパッケージの変更行そのものなので、目的の異常を検出できなくなるからである。
差分全体を読み、hunk のヘッダと直前の節の見出し（`[[tools.X]]` やパッケージの entry）から、変更が対象のブロックの中に収まっていることを確かめる。

## lock を作る mise を CI とそろえる

`jdx/mise-action` に mise のバージョンを指定しないワークフローは、最新の mise を使う。
mise は、ツールを検証する方法（lockfile の `provenance`）を、本体に組み込んだ aqua registry から決める。
手元の mise が古いと、上流が検証の方法を変えたツールで、検証用のファイルが公開されていない方法を lockfile に書く。
ghalint は v1.5.7 から SLSA の検証用のファイルを公開していないが、mise 2026.5.16 は、それより後のバージョンの entry にも `provenance = "slsa"` を書いた（1.6.0 で確かめた）。
その lockfile では、空の環境からの `mise install --locked` が検証用のファイルを取得できずに失敗した。

そのため、`mise upgrade` や `mise lock` を実行する前に、`mise self-update` で手元の mise を最新にする。
パッケージマネージャ（Homebrew など）で入れた mise は `mise self-update` で更新できないので、そのパッケージマネージャで更新する。
既にある entry の `provenance` は、`mise lock <tool>` を実行しても作り直されない。古い mise で作った entry は、そのツールのブロックを `mise.lock` から消してから `mise lock <tool>` を実行する。
lock を作ったら、空のデータディレクトリで入れ直し、lockfile のとおりに入ることを確かめる。

```bash
d=$(mktemp -d)
MISE_DATA_DIR="$d/data" MISE_CACHE_DIR="$d/cache" mise install --locked <tool>... </dev/null
rc=$?
rm -rf "$d"
(exit "$rc")  # 後片付けの終了コードで、入れ直しの失敗を隠さない
```

## broken バージョンを避ける

採用する前に、選んだバージョンが deprecated や broken になっていないかを `pnpm view pnpm@<バージョン> deprecated` で確かめる。
broken なら、修正版を厳密なバージョンの指定で採用する。`minimum_release_age` の 7 日のフィルタは、厳密に指定したバージョンには当てはまらない。
`mise upgrade --bump` は 7 日を過ぎた最新版を選ぶだけで、broken なバージョンを除かない。そのため、修正版が出て 7 日たっていないと、broken なバージョンを選んでしまう。
