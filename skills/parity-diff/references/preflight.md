# 前提確認・古くなった成果物の検出・条件一致の検証

前提が欠けていたら、作り出さずに止まる。依存の順（`replace-strategy setup` → `golden-dataset` → 対象の slug の `parity-suite` → `parity-replace`）に案内する。
検出の結果・成果物・ベースラインを作り出さない。判定は、指定したパスを Read して行う（jq は必須ではない）。

## スタイルの方針の確認（最初）

target を解決する前に、設定の `style_policy` を読む（`skill-config.mjs get replace-strategy style_policy --raw`。キーが無ければ `reproduce`）。
意味の原本は `replace-strategy` の `references/project-config.md`「スタイルの方針」である。

- `free` なら、対象の slug に関わらず（画面のある機能・横断 API・バッチ）、成果物を作らずに止まる。案内の先は、`.replace/parity/<slug>/metadata.json` で決める。
  - `spec-parity suite` の成果物（`style_policy: free`・`suite.runner: e2e`）なら、同じ target の `spec-parity verify --feature <slug> --target <target>` を案内する。
    `spec-parity` は新側の記録を target ごとに分けて置くので、target を省いた案内では、利用者が別の target で確かめうる。
  - ファイルが無ければ、`spec-parity suite --feature <slug>` を案内する。
  - それ以外（`parity-suite` が Playwright で作った成果物で `style_policy: free` を持たないものなど）は、`metadata.json` の `mode` で分ける。
    横断 API（`api-resource`）とバッチ（`batch`）なら、`spec-parity suite --feature <slug>` での採り直しを案内する。
    画面のある機能（`feature`）なら、`style_policy` を着手の後に変えた食い違いとして報告し、作り直すかを利用者に確かめるよう案内する。作り直すと決めたときの実行先が `spec-parity suite` である。
    どちらも原本は `replace-strategy` の `references/project-config.md`「スタイルの方針」である。
  - `spec-parity suite` の成果物は、このスキルが比べる視覚ベースラインもノイズ基準値も持たない。Playwright の成果物は `free` では採り直す対象なので、このスキルは比べない。
- `free` では、`--component-change` も止まる。共通部品を画面より先に作る方針（`parity-component`）を使わないので、再検証する部品の照合が無いからである。
- 読み取りがエラー（終了コード 1）なら、`reproduce` と見なして続けずに止まる。
- この確認は設定と成果物だけで済むので、target の起動より先に行う。止まる機能のために新側を起動しない。

## 対象 target の解決（前提確認より先）

成果物のパスも疎通先も target で決まるので、最初に対象の環境を決める。候補は、`replace-strategy.jsonc` の `targets` のうち `side: new` のものだけである。

- 選び方（`--target` を省いたときのデフォルト、候補の提示、存在しない名前や側が違う名前で止まること）は、`replace-strategy` の `references/project-config.md`「実行対象環境」の「選択規則」に従う。ここへ転記しない
- `url_command` の target は、ここで 1 回だけコマンドを実行して URL を解決する（失敗したときと、出力が空のときは止まる）。後の工程（疎通・撮影・API の呼び出し）は、解決した値を使い回す
- 旧スキーマと旧レイアウトは、代わりに読むことをしない。見つけたら移行を案内して止まる（自動で移さない。両方を読まない）。
  検出する旧キーと旧レイアウトの一覧と、移行の手順は、`replace-strategy` の `references/project-config.md`「移行」を原本として参照する（ここで 1 つずつ挙げない）

## 対象 target の起動と稼働の確認（疎通の確認より先）

選んだ target の `check_urls`（省いたときは `url`。`url_command` の target は解決した後の URL）で、先に稼働を判定する。
落ちているときだけ、`pre_commands` → `start` の順に起動し、もう一度疎通を確かめる。
各キーの意味、条件付きの実行の順序、失敗したときに早めに止まることの原本は、`browser-test` の `references/project-config.md` にある。

- 稼働していれば、`pre_commands` と `start` はどちらも実行しない（`pre_commands` は `start` の前提なので、稼働中の環境に build などの副作用を起こさない）
- 最初の稼働の判定で落ちていても、止まる条件ではなく、起動の合図である（`start` を持たない target は、そこで早めに止まる）
- `pre_commands` か `start` が失敗したとき、起動した後の稼働の確認が失敗したときは、どれも早めに止まる（撮り始めてから落ちるのを避ける）
- 配信型の target は `start` を持たないので、稼働の確認だけで判定する
- シークレットが要るコマンドには、`secrets.wrapper` を前に付ける（値は表示しない）

## 確認するキー（フルパス）

`<target>` は、解決した新側の target の名前である。現側の成果物（`metadata.json` と `baseline/`）は 1 つの環境のものなので、slug の直下に置いたままにする。
次の表は、すべてのモードに共通する前提である。

| 前提 | 確認するパスとキー | 欠けているか偽のときの差し戻し先 |
|---|---|---|
| replace-strategy setup | `.config/skills/shoji9x9/replace-strategy.jsonc` があり、`.replace/features.md` がある | `replace-strategy setup` |
| slug が正しい | `slug` が `.replace/features.md` に載っている（自分で番号を振らない） | 止まる（番号が無ければ `replace-strategy` へ） |
| parity-suite の完了 | `.replace/parity/<slug>/metadata.json` の `suite.current_green: true` と `differ.validated_by_strength_gate: true` | 対象の slug の `parity-suite` |
| 前提スキルの未解決の保留 | setup・`golden-dataset` のフェーズ A・選んだ target のフェーズ B・対象の slug の `parity-suite`・選んだ target の `parity-replace` について、範囲が一致する未解決の保留が無い。`.replace/parity/<slug>/new/<target>/pending-decisions.json` も含める。ファイルが無ければ保留は無い。`resolution` があっても、`blocks` の工程が済んでいなければ未解決である。見る記録先と範囲の原本は、`replace-strategy` の `references/autonomy.md`「下流の前提判定」である。数え方の原本は、同じファイルの「保留の状態」の `pending-decisions-check.mjs` である | 保留を抱えたスキル |
| parity-replace の新側の green | `.replace/parity/<slug>/new/<target>/replace-metadata.json` の `suite.new_green: true` | `parity-replace`（同じ `--target` で新側を green にする） |
| target の名前の一致 | 同じファイルの `new.target` が、解決した target の名前と一致する | 止まる（別の環境の green の証跡を使い回さない） |
| 新側のバージョンの一致 | 同じファイルの `new.tree`（green を取ったバージョン）が、これから撮る新側のバージョンと一致する（下の「新側のバージョンの一致」） | `parity-replace`（同じ `--target` で、撮るバージョンの green を記録し直す） |
| Node.js と新側への疎通 | Node.js が使え、選んだ target の `url`（`new.ui_url` と同じ）に疎通できる。api-resource モードでは、`api_url`（`new.api_url` と同じ。省いたときは `ui_url`）にも疎通できる。`url_command` の target は、解決した後の URL へ疎通する（`new.ui_url` の記録は `"runtime"`） | 止まる（環境を整える） |

- 選んだ target の `replace-metadata.json` が無いか、`suite.new_green` が偽なら、「その環境ではまだ green の証跡が無い」として止まる。別の環境の証跡で代えない（環境ごとに独立している）
- `parity-replace` の「完了」を待つのではなく、`suite.new_green` を前提にする。差分ゼロはこのスキルとの往復で達成するので、`parity-replace` 単体の完了の条件には差分ゼロが含まれない
- スイートは実行し直さない。新側に対して green かどうかは、`suite.new_green` のキーで判定する
- 基準にした現行のバージョンも照合する。`.replace/parity/<slug>/metadata.json` の `target` を、同梱の `scripts/source-version.mjs` の `--compare` で今の現行と照合する（`--repo <current.repo>`）。
  `--rev` を付けるかは、記録した target（`target.name`）の `start` と `commit_check` から決める（配信型の target は `commit_check` の出力を渡す。決め方の原本は下に挙げる節の「照合」）。
  `same` 以外でも止めない。新側との比較は記録したベースラインに対して行うので、結果そのものは誤らない。
  `differs` と `rerecord` は、基準にした現行が古いことを `diff.md` と報告に書き、`parity-suite` で記録を持ち越すか再取得するよう案内する。`unverifiable` は未検証として同じく書く。終了コードが 2 なら止まる。
  照合の形と、結果ごとの扱いの原本は `replace-strategy` の `references/project-config.md`「現行側のバージョンの記録」である

### 新側のバージョンの一致

`suite.new_green` は、その green を取ったバージョン（`new.tree`）でしか成り立たない。
新側のコードを変えた後にこのスキルだけを実行し直すと、採取・自己ノイズの 2 回の撮影・検出を最後まで実行した後で、収束の判定の `artifact-health-check` で失敗する。
撮る前に、ここで止める。

照合に使う値（`new.tree`・`new.dirty`）の取り方と照合の規則の原本は、`replace-strategy` の `references/project-config.md`「新側のバージョンの記録」である。ここへ転記しない。
記録と新側が同じ git のリポジトリにあっても、記録を書いただけでも記録を commit した後でも、`new.tree` は変わらないので止まらない。
このスキルが書く成果物は `.replace/` の下に置く。撮影のランナーの出力（Playwright の `test-results/` など）が新側のディレクトリの中にできるなら、新側の `.gitignore` に入れておく。
入れていないと、撮るたびに `dirty` が `true` になって止まる。

- 撮るバージョンは、次のように決まる。どれも `new.tree` と同じ取り方の tree で比べる。
  - ローカルで起動する target（`start` を持つ）は、新側のリポジトリ（設定の `new.repo`）の今の tree。
    同梱の [`../scripts/source-version.mjs`](../scripts/source-version.mjs) を、プロジェクトのルートで実行して取る。
    出力の `dirty` が `true` なら、撮らずに止まる（撮るバージョンを特定できない）。
  - 配信型の target（`start` を持たない）で `commit_check` を持つものは、URL の書き方（固定の `url` か `url_command` か）に関わらず、その出力の commit の tree。
    `source-version.mjs --rev <commit_check の出力>` で取る。記録を commit した HEAD をデプロイしても、ソースが同じなら tree は同じになる。
    その commit が手元のリポジトリに無ければ、`source-version.mjs` は exit 2 で終わるので、`git fetch` してからもう一度取る。
    照合の原本は [`capture-new.md`](capture-new.md)「URL の受け渡し」、`commit_check` の定義の原本は `replace-strategy` の `references/project-config.md` にある。
  - 配信型の target で `commit_check` を持たないものは、撮るバージョンを機械で知る方法が無い。
    「対象の環境に commit `<new.commit の SHA>` がデプロイ済みか」を利用者に確かめ、確認が取れるまで撮らない。一括の再検証では、`commits.after` を確かめる。
    利用者がデプロイ済みと答えた commit の完全な SHA（尋ねた commit そのものでも、別の commit でもよい）を、下の断片の `DEPLOYED_COMMIT` に入れて実行し直す。
    断片は、値をシェルのコマンドとして実行せず、完全な SHA の形かを先に確かめる。そのうえで、その commit の tree を照合相手（一括の再検証では `commits.after` の tree）と比べる。
    これは `parity-replace` の軽い方法と同じ扱いである。`--autonomous` では判断待ちの保留に記録し、この機能の撮影を始めない。確かめたことと回答は、`diff.md` の前提確認の表に書く
- `replace-metadata.json` が `new.tree` を持たない記録なら、合格として扱わず、同じ `--target` の `parity-replace` で green を記録し直すよう案内して止まる。
  `new.commit` が一致していても、代わりに使わない
- 部品の改修をまとめて再検証する場合（`--component-change`）は、照合相手が変更宣言の `commits.after` の tree になる。
  `new.tree` と `new.commit` は改修前の記録のままである（原本は [`component-change.md`](component-change.md)「使う場面と使わない場面」）。
  下の照合は、`CHANGE` に変更宣言のパスを入れると、`source-version.mjs --rev <commits.after>` の tree を照合相手にする。
  `new.tree` のまま照合すると、正しい一括の再検証でも止まってしまう
- 照合相手を原本から読み、撮るバージョンと突き合わせる（表示から書き写さない）。
  照合相手は、通常の実行では `replace-metadata.json` の `new.tree`、一括の再検証では `commits.after` の tree である。
  `commit_check` を持たない配信型の target は、`DELIVERED=1` にする（ローカルの値と比べず、利用者の確認が要るとして止まる）。

  ```bash
  CHANGE=""   # --component-change の実行だけ変更宣言のパス（続けて当てた宣言があるなら最後の宣言）。通常の実行は空のまま
  COMMIT_CHECK=""   # start を持たない配信型 target で commit_check を持つなら、そのコマンド（secrets.wrapper が要るなら前置する）。ローカルの target は空のまま
  DELIVERED=""      # start を持たない配信型 target なら 1（commit_check の有無に依らない）。ローカルの target は空のまま
  DEPLOYED_COMMIT="" # commit_check を持たない配信型 target で、利用者がデプロイ済みと答えた commit の完全な SHA。答えを得るまでは空のまま
  REPLACE_META=.replace/parity/<slug>/new/<target>/replace-metadata.json
  # 値の取り方と照合の規則の原本は、replace-strategy の references/project-config.md「新側のバージョンの記録」
  SV() { node <このスキルのディレクトリ>/scripts/source-version.mjs --repo <新側リポジトリ> "$@" </dev/null; }
  # 標準入力の JSON から 1 つのキーの値を出す。パスを渡すと、そのファイルの JSON から出す（a.b の形で入れ子を指す）
  FIELD() { node -e 'const f = process.argv[2]; const s = f ? require("fs").readFileSync(f, "utf8") : require("fs").readFileSync(0, "utf8"); const v = process.argv[1].split(".").reduce((o, k) => (o == null ? undefined : o[k]), JSON.parse(s)); process.stdout.write(v == null ? "" : String(v))' "$@"; }
  # 停止する分岐は非 0 で終える（手順に組み込んだときに停止を表示したまま撮影へ進ませない）。対話シェルを閉じないよう ( ) で囲む
  (
    if [ -n "$DELIVERED" ] && [ -z "$COMMIT_CHECK" ] && [ -z "$DEPLOYED_COMMIT" ]; then
      # 稼働中のバージョンを機械で確かめる手段が無い。ローカルの値はデプロイ済みのバージョンを表さないので比べない
      # 照合相手の tree を取る前に止まる（手元に無い commits.after の fetch を求めずに、利用者の確認へ案内する）
      if [ -n "$CHANGE" ]; then ASK=$(FIELD commits.after "$CHANGE"); else ASK=$(FIELD new.commit "$REPLACE_META"); fi
      echo "停止: commit_check が無い配信型 target。commit ${ASK:-（読めない）} がデプロイ済みか利用者に確認し、答えた commit を DEPLOYED_COMMIT に入れて実行し直す"; exit 1
    fi
    if [ -n "$CHANGE" ]; then
      AFTER=$(FIELD commits.after "$CHANGE")
      [ -n "$AFTER" ] || { echo "停止: 変更宣言に commits.after が無い"; exit 1; }
      WANT_JSON=$(SV --rev "$AFTER") || { echo "停止: commits.after（$AFTER）の tree を取れない。理由は上の source-version.mjs の出力にある（手元に無い commit なら git fetch する）"; exit 1; }
      WANT=$(printf '%s' "$WANT_JSON" | FIELD tree)
    else
      WANT=$(FIELD new.tree "$REPLACE_META")
    fi
    if [ -n "$COMMIT_CHECK" ] && [ -n "$DEPLOYED_COMMIT" ]; then
      # どちらの値で照合したかが分からなくなるので、片方だけを入れる
      echo "停止: COMMIT_CHECK と DEPLOYED_COMMIT の両方が入っている。commit_check を持つ target では DEPLOYED_COMMIT を空にする"; exit 1
    fi
    if [ -n "$DELIVERED" ] || [ -n "$COMMIT_CHECK" ] || [ -n "$DEPLOYED_COMMIT" ]; then
      # 配信型 target: 稼働中のコードの commit は、commit_check の出力か利用者の答えだけが知っている。その commit の tree で比べる
      if [ -n "$COMMIT_CHECK" ]; then
        # 終了コードはパイプへ流す前に検査する（パイプの末尾の tr に隠れて、失敗した確認を成功扱いしない）
        RAW=$(bash -c "$COMMIT_CHECK" </dev/null) || { echo "停止: commit_check が失敗した（撮るバージョンを特定できない）"; exit 1; }
      else
        # 利用者の答えはシェルのコマンドとして実行しない
        RAW=$DEPLOYED_COMMIT
      fi
      DEPLOYED=$(printf '%s' "$RAW" | tr -d '[:space:]')
      printf '%s' "$DEPLOYED" | grep -Eqix '[0-9a-f]{40}|[0-9a-f]{64}' || { echo "停止: デプロイ済みの commit が完全な SHA でない（$DEPLOYED）"; exit 1; }
      CAPTURE_JSON=$(SV --rev "$DEPLOYED") || { echo "停止: デプロイ済みの commit（$DEPLOYED）の tree を取れない。理由は上の source-version.mjs の出力にある（手元に無い commit なら git fetch する）"; exit 1; }
      CAPTURE=$(printf '%s' "$CAPTURE_JSON" | FIELD tree)
    else
      VERSION=$(SV) || { echo "停止: 新側のバージョンを取れない。理由は上の source-version.mjs の出力にある"; exit 1; }
      if [ "$(printf '%s' "$VERSION" | FIELD dirty)" != false ]; then
        echo "停止: 新側の作業ツリーに commit していない変更がある（撮るバージョンを特定できない）"; exit 1
      fi
      CAPTURE=$(printf '%s' "$VERSION" | FIELD tree)
    fi
    if [ -z "$CAPTURE" ]; then
      # リポジトリのパス違い・commit_check の失敗等で空になると、下の比較が空同士で「一致」として扱われる
      echo "停止: 撮るバージョンを読めない（source-version.mjs の出力が空）"; exit 1
    elif [ -z "$WANT" ]; then
      echo "停止: 照合相手（new.tree / commits.after の tree）が無い。new.tree を持たない古い記録なら、同じ --target の parity-replace で記録し直す"; exit 1
    elif [ "$WANT" = none ] && [ "$CAPTURE" = none ]; then
      echo "照合しない: 照合相手と撮るバージョンが none（バージョンの対応は反復回数で取る）"
    elif ! printf '%s' "$WANT" | grep -Eqx '[0-9a-f]{40}|[0-9a-f]{64}' || ! printf '%s' "$CAPTURE" | grep -Eqx '[0-9a-f]{40}|[0-9a-f]{64}'; then
      # 短縮した値・16 進でない値同士の一致（両方 deadbeef 等）をバージョンの一致にしない。片側だけ none も一致にしない
      echo "停止: 完全なハッシュでない（照合相手 $WANT / 撮るバージョン $CAPTURE）"; exit 1
    elif [ "$WANT" = "$CAPTURE" ]; then
      echo "一致: $CAPTURE"
    else
      echo "停止: 照合相手のバージョン $WANT と撮るバージョン $CAPTURE が違う"; exit 1
    fi
  )
  ```

- 一致しなければ撮らずに止まり、同じ `--target` で `parity-replace` を実行するよう案内する（撮るバージョンで新側の green を記録し直す）。
  照合相手が読めないときと、`new.tree` を持たない古い記録のときも、一致しないものとして扱う（合格として扱わない）
- 新側の変更を退避するよう案内するときは、記録を退避しない形（`replace-strategy` の `references/project-config.md`「新側のバージョンの記録」の pathspec 付きの `git stash`）で案内する
- 収束の判定の `artifact-health-check` の照合（[`convergence.md`](convergence.md)）は残す。撮った後にバージョンが変わったときに、ここで見つかる

## モード別の追加要求（`metadata.json.mode` で分岐）

画面の比較に関わる前提（ノイズの基準値・画面のベースライン・画素と特性の差分ツール）を求めるのは、`feature` モードだけである。
`api-resource` と `batch` は画面を比べる 3 つの比較方法を使わない。そのため、`parity-suite` がこれらを記録していないのが正常で、欠けていても止まる条件にしない（無いものを理由に差し戻さない）。

| モード | 追加で求めるもの | 欠けたときの差し戻し先 |
|---|---|---|
| feature | `metadata.json` に `capture_conditions.popup_inventory` のキーがあること（無い旧成果物は、静止を待つ処理を入れる前の採取である。承認済みの例外の扱いは [`capture-new.md`](capture-new.md)「条件一致の先行検証」）。`capture_conditions.determinism` のキーがあること（無い旧成果物は、時刻と乱数をどう扱って撮ったかが記録されていない。新側を同じ扱いで撮れないので止まる）。`noise_baseline[]` が対象の page・state・viewport の数だけあること。`artifacts_storage.baseline_pointer` の実体（`baseline/`）があること。下の「差分ツールのバージョンの一致確認」 | `parity-suite`（ノイズの基準値の測定は、現行のアプリを動かす `parity-suite` の仕事である） |
| api-resource | 現行の応答の record（`metadata.json.suite.specs` のスイートと録画）が実体としてある。比べるのは、同梱の `json-normalize-diff.mjs` などだけ | `parity-suite` |
| batch | 現行のバッチの出力のベースライン（DB の状態と生成ファイル）が実体としてある | `parity-suite` |

- ノイズを測るための 2 回目の採取物（現側の `noise-pass2/` と、新側の `new/<target>/noise-pass2/`）は、実体を求めない。
  基準値と自己ノイズは記録した数値であり、採取物は測った後に消す一時的なものである（原本は `parity-suite` の `references/baseline.md`、新側は [`capture-new.md`](capture-new.md)）。
  無いことを、差し戻しや測り直しの理由にしない

## データセットバージョンの三者整合

`.replace/dataset/metadata.json` の `changes[].affects` を、`golden-dataset` の `references/versioning.md` に従って読む。
`metadata.json.dataset_version` と `phase_b.<slug>.<target>.dataset_version`（選んだ新側 target のエントリ）のそれぞれについて、そのバージョンより後に、対象の slug に影響する変更が無いことを確かめる。
`version` は 1 から始まり単調に増える整数で、論理データが変わったときだけ 1 増える（フェーズ B では増えない）。
影響を判定する前に、dataset の今の version と各記録の version が整数で、各記録が `1..今の version` に収まることを確かめる。
今より先の version、0 以下、整数でない値、欠けた値のときは、整合が取れないものとして差分検出を始めずに止まる。

| 状態 | 意味 | 対応 |
|---|---|---|
| 両方の記録の後に、対象の slug に影響する変更が無い | ベースラインも新側への投入も、対象のデータに追いついている（数値が今のバージョンより古くてもよい） | 差分検出へ進む |
| ベースラインを記録した後の `affects` が、対象の slug と重なる | ベースラインの側が古くなった | `parity-suite` にベースラインをもう一度取得するよう促して止まる |
| phase B の記録が無いか、記録した後の `affects` が対象の slug と重なる | その target への新側の投入をしていないか、対象のデータが古い | `golden-dataset`（フェーズ B）へ、同じ target で差し戻して止まる |
| `changes` が無いか不正、または slug が実際に参照するテーブルを判定できない | 影響が無いことを示せない | 全体に影響するものとして扱い、記録の version が今より古い側（ベースラインなら `parity-suite`、phase B なら `golden-dataset` のフェーズ B）へ差し戻して止まる。`changes` と実際に参照するテーブルは、次に `golden-dataset` のフェーズ A を実行したときに作り直す（原本は `golden-dataset` の `references/versioning.md`） |
| どれかの記録の version が今の version より大きい、0 以下、整数でない | metadata が不正な値になっているか、dataset の metadata が前の状態に戻った | 整合が取れないものとして止まり、成果物と dataset の metadata を元に戻すか、作り直すよう促す |

- データが原因の差のうち、`.replace/dataset/verification.md` のフェーズ B の節で説明済みのものは許容する。説明されていないデータの差は、`golden-dataset`（フェーズ B）へ差し戻す（[`api-batch.md`](api-batch.md)）

### 選んだ target が投入の対象でない場合（phase B との整合の免除）

免除するのは、その target がゴールデンデータの投入の対象でないときだけである（投入の取り決めの原本は `replace-strategy` の `references/project-config.md`）。
判定は、設定の `dataset_mode` で変わる。

| `dataset_mode` | 選んだ新側の target | phase B との整合 |
|---|---|---|
| `db`（デフォルト） | `db` が定義されていない（DB に触れない）か、`db.env_vars` はあるが `seedable` が無い（読み取り専用） | 免除する（投入の対象外） |
| `db` | `db.seedable: true` | 求める |
| `static` | すべて | 求める（データはリポジトリの中にあり、target の `db` に依存しない） |

- 免除するときは、phase B との整合（`phase_b.<slug>.<target>`）を求めない。フェーズ B を実行していないことを理由に、`golden-dataset` へ差し戻さない
- 代わりに、「ゴールデンデータを投入していないので、データに依存する差分は、実装の差かデータの差かを区別できない。そのため未検証である」と `diff.md` の未検証領域に書く。
  確かめる範囲は、データに依存しない範囲（レイアウト・スタイル・構造など、投入したデータの内容に依存しない差分）に限る。
  `diff-metadata.json.dataset_version_exempt` に、免除した理由（DB が定義されていないのか、読み取り専用なのか）を記録する
- `seedable` が無いだけの target を、「投入の対象にできる」と読み替えない。設定を直すかどうかはユーザーが決める。
  免除して未検証と記録するか、ユーザーに `seedable: true` を足すよう促して止まるかのどちらかにし、勝手に投入しない
- ベースラインを記録した後の変更が対象の slug に影響しないことは、免除するかどうかに関わらず確かめる

## 差分ツールのバージョンの一致確認（feature モードのみ）

`parity-diff` は、`parity-suite` が強度チェックで健全なことを確かめた差分ツールを、そのまま使い回す。
ここが一致しないと「検証済み」という前提が成り立たなくなるので、一致を確かめる。
`api-resource` と `batch` は、画素と特性照合の差分ツールを使わないので、この節の確認はしない。
比べるのは同梱の `json-normalize-diff.mjs` で、そのバージョンは `diff-metadata.json.differ_versions` に記録する。

- プロジェクト側の `trait-compare.mjs` の `VERSION` が、`metadata.json.differ.trait_compare` に記録した値と等しい
- プロジェクト側の `trait-capture.mjs` の `VERSION` が、`metadata.json.traits.tool` に記録した値と等しい
- `metadata.json.differ.{pixel_tool,pixel_threshold,align_tolerance,aria_compare,validated_by_strength_gate}` がそろっている
- 一致しなければ `parity-suite` へ戻す（差分ツールを更新したなら、強度チェックを実行し直す必要がある）
- CLI で実行するときは、記録した値を必ず渡す（`trait-compare.mjs` は `--align-tolerance` を省くとデフォルトの 1 になる。`differ.align_tolerance` の記録値と一致させる）

## 反復上限

往復ループの反復の回数と上限は、`parity-replace` が記録する。
記録先は、選んだ target の `.replace/parity/<slug>/new/<target>/replace-metadata.json` の `loop.{iterations,max_iterations,last_diff_report}` である。
環境ごとに独立している。上限を管理する手順の原本は、`parity-replace` の `references/diff-loop.md` にある。

- `loop.iterations >= loop.max_iterations` のとき、このスキルは新しい差分検出をしてよい。ただし、対応が要る差分が残っても差し戻さずに止まり、ユーザーに判断を求める（最初から作り直さない）
- 差し戻してよいかの判定は [`convergence.md`](convergence.md) にある

## シークレットの扱い

`replace-strategy` の `references/project-config.md`「シークレットの扱い」に従う。
扱うのは環境変数の名前だけで、値をログ・標準出力・成果物に出さない。ユーザーが値を示しても、繰り返さない。
新側の URL への疎通と、DB の環境変数があることの確認は、値を表示せずに行う。
