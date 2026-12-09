#!/usr/bin/env bash
# kaizen context inject (SessionStart hook)
#
# セッション開始時に `.kaizen/` の学びダイジェストを stdout に出力し、
# エージェントのコンテキストへ「参照データ」として供給する。これにより
# 各エージェント（Claude Code / Codex / Copilot / Antigravity CLI）が過去の学びを踏まえて
# タスクに着手できる（KEDB 照合の起点）。
#
# これは「kaizen を実行せよ」という行動のリマインダーではない。過去の学びの中身そのものを
# 供給する点が、echo のリマインダーと異なる（references/extract.md「使わない方式」を参照）。
# Claude Code は SessionStart の stdout を context に注入する。
# Codex は plain text の stdout を extra developer context として追加する。
# 出典は https://learn.chatgpt.com/docs/hooks#sessionstart である。
# Copilot は注入できるかがドキュメントからは分からないので、ベストエフォートで出す。
# 反映されれば役に立ち、反映されなくても害は無い。
# Antigravity CLI（agy）は、agy-hook-adapter.sh で包んで登録し、変換の処理が stdout を injectSteps の systemMessage にして渡す。
# 失敗してもセッションを止めないように、常に exit 0 で終える。
#
# SessionStart フックとして各エージェントに設定する（SKILL.md Step 3 参照）。
set -euo pipefail

# stdin の Hook JSON を先に読む（`source` 判定と、この後の session key / プロジェクトルート解決に使う）。
# stdin が tty の場合（手動実行など JSON が流れない呼び出し）は読み取り自体をスキップする
# （cat が入力待ちでブロックし、タイムアウトで kill されるとマーカー削除ごと行われなくなるのを防ぐ）。
input=""
if [ ! -t 0 ]; then
	input=$(cat 2>/dev/null || true)
fi

kaizen_lib="$(dirname "${BASH_SOURCE[0]}")/kaizen-hook-common.sh"
# 共通ライブラリは同梱物。source 先を静的追跡できない旨の SC1091 は仕様どおりなので抑止する。
# shellcheck source=./kaizen-hook-common.sh disable=SC1091
if [ -r "${kaizen_lib}" ]; then
	. "${kaizen_lib}"
else
	printf '%s: 共通ライブラリを読めないため、機能を減らして動きます: %s\n' "$(basename "${BASH_SOURCE[0]}")" "${kaizen_lib}" >&2
	# 共通ライブラリの削除の関数の簡略な代わり。パス・親・.kaizen のどれかが symlink なら消さない。
	# パスを上へたどる判定は共通ライブラリにしか無いので、たどらずに確かめられる形だけを安全とする。
	# 安全とするのは、`..` も入れ子の `.kaizen` も含まない `.kaizen` そのものと、その直下のパスだけで、それより深いパスは書かずに断る。
	kaizen_path_is_safe() {
		case "/${1:-}/" in
		*/../* | */.kaizen/*/.kaizen/*) return 1 ;;
		esac
		case "/${1:-}" in
		*/.kaizen) [ ! -L "$1" ] ;;
		*/.kaizen/*) [ "$(basename -- "$(dirname -- "$1")")" = .kaizen ] && [ ! -L "$1" ] && [ ! -L "$(dirname -- "$1")" ] ;;
		*) return 1 ;;
		esac
	}
	kaizen_safe_rm() { for kaizen_rm_path in "$@"; do kaizen_path_is_safe "$(dirname -- "${kaizen_rm_path}")" && rm -f -- "${kaizen_rm_path}"; done; }
fi

# Claude Code 用の登録（`.claude/settings.json`）を GitHub Copilot CLI が呼んだときは、何もせずに終える。
# Copilot は同じセッションの開始で `.github/hooks/` の sessionStart の登録も実行するので、続けると
# マーカーの無効化と学びの出力が 2 回行われる。Copilot 用の処理は、そちらの登録が行う。
# 判定の条件は kaizen-hook-common.sh の kaizen_payload_is_copilot_claude_settings にある。
# `.github/hooks/` の登録からの入力には `hook_event_name` が無いので、この判定に当たらず、そのまま続ける。
# 共通ライブラリを読めなければ判定できないので、これまでどおり続ける。
if declare -f kaizen_payload_is_copilot_claude_settings >/dev/null 2>&1 &&
	kaizen_payload_is_copilot_claude_settings "${input}"; then
	exit 0
fi

session_key=""
payload_cwd=""
if declare -f kaizen_hook_fields >/dev/null 2>&1; then
	{
		IFS= read -r hook_session_id
		IFS= read -r _hook_transcript
		IFS= read -r payload_cwd
	} <<<"$(kaizen_hook_fields "${input}")" || true
	session_key=$(kaizen_session_key "${hook_session_id}")
fi

# .kaizen/ をプロジェクトルート基準で解決する（kaizen-archive.sh / kaizen-precommit-gate.sh と統一）。
# 共通ライブラリが読めれば、コミットが実行される作業ツリー（git worktree を含む）を優先する。
# このフックはベストエフォート（常に exit 0）なので、cd できなくてもセッションを止めず現状の cwd で続行する。
if declare -f kaizen_resolve_project_root >/dev/null 2>&1; then
	project_root=$(kaizen_resolve_project_root "${payload_cwd}")
else
	project_root="${CLAUDE_PROJECT_DIR:-$(git rev-parse --show-toplevel 2>/dev/null || true)}"
fi
[ -n "${project_root}" ] && cd "${project_root}" 2>/dev/null || true

# セッションの開始で、抽出完了マーカーを無効にする。**このセッションの**マーカーを削除し、
# このセッションの活動に、再びコミット前のチェックが働くようにする。マーカーは、checkpoint を
# 記録できなかった抽出だけが、安全のために書くものである。それが残っている間は、そのセッションの
# commit がチェックなしに通るので、セッションの境目で必ず無効にする。
# 他のセッションのマーカーは消さない。消すと、まだ動いている別のセッションが、抽出済みの活動で
# 再びブロックされる（session 間で制御ファイルを奪い合う形の 1 つ）。
# ただし SessionStart は自動圧縮（source: compact）でも発火しうる。圧縮は同じセッションの
# 続きなので、そのときだけマーカーを残す（消すと、対象そのものである長時間の自律ループで、commit が
# 再びブロックされる）。source は stdin の JSON から取り出す。取り出せない・無い場合は
# 削除する側（ブロックが増える側）として扱う。
# パイプで渡さない。`grep -q` は一致した時点で終わるので、書き手（`printf`）がまだ書き終えて
# いなければ `write` が EPIPE で SIGPIPE になり、pipefail の下ではパイプライン全体が 0 以外になる。
# 一致しているのに「一致しなかった」と読む形（下の `sed ... | head -n 1` と同じ仕組み）である。
# ここでは、source: compact なのにマーカーを消し、長時間の自律ループが再びブロックされる。
# herestring なら書き手のプロセスが無いので、この問題は起きない（末尾の改行が増えるが、`grep` は行単位で見る）。
# 無効にする範囲は**リポジトリのすべての作業ツリー**にする。チェックはマーカーをすべてのツリーから探して
# センチネルより優先するため、自分のツリーだけ消すと、別のツリーに残ったマーカーが
# このセッションのセンチネルを上書きし続け、**commit がチェックなしに通る**（実測）。
# マーカーの置き場は kaizen-extract-done.sh が「制御ファイルが既に在るツリー」で決めるので、
# セッションが共有ツリーと worktree にまたがると自分のツリー以外へ書かれ得る。
is_compact=0
if grep -Eq '"source"[[:space:]]*:[[:space:]]*"compact"' <<<"$input"; then
	is_compact=1
fi
if [ "${is_compact}" -eq 0 ]; then
	done_name=""
	if declare -f kaizen_done_path >/dev/null 2>&1; then
		done_name=$(kaizen_done_path "${session_key}")
		done_name=${done_name#.kaizen/}
	fi
	expire_dirs=()
	if declare -f kaizen_worktree_kaizen_dirs >/dev/null 2>&1; then
		while IFS= read -r -d '' expire_dir; do
			[ -n "${expire_dir}" ] || continue
			expire_dirs+=("${expire_dir}")
		done < <(kaizen_worktree_kaizen_dirs "")
	fi
	# 一覧が空でも、`.kaizen` をたどると symlink を通るなら代わりに使わない（その先のファイルを消さない）。
	if [ "${#expire_dirs[@]}" -eq 0 ] && kaizen_path_is_safe .kaizen; then
		expire_dirs=(".kaizen")
	fi
	for expire_dir in ${expire_dirs[@]+"${expire_dirs[@]}"}; do
		if [ -n "${done_name}" ]; then
			kaizen_safe_rm "${expire_dir}/${done_name}" || true
		fi
		# session 単位化より前に書かれた（key を持たない）マーカーは、同じく key を持たない
		# センチネルだけを覆う共有マーカー。持ち主を特定できないので従来どおりここで失効させる。
		kaizen_safe_rm "${expire_dir}/.extract-done" || true
	done
	# 書き込めないツリー（エージェントの sandbox が元のツリーへの書き込みを許さないなど）のマーカーは、消せずに残る。
	# 残ったままだと、チェックはそのマーカーでこのセッションの新しいセンチネルを覆い、commit をチェックなしに通す（実測）。
	# そこで、自分のツリーに `<マーカーの名前>.expired` を書き、それより古いマーカーを使わないようチェックに伝える
	# （kaizen-precommit-gate.sh の collect_unresolved）。key を持たない以前の形式は対象外にする。
	if [ -n "${session_key}" ] && [ -n "${done_name}" ] && declare -f kaizen_safe_write >/dev/null 2>&1; then
		stale_done=""
		for expire_dir in ${expire_dirs[@]+"${expire_dirs[@]}"}; do
			[ -e "${expire_dir}/${done_name}" ] && stale_done="${expire_dir}/${done_name}"
		done
		if [ -n "${stale_done}" ]; then
			if ! { kaizen_safe_mkdir .kaizen && date -u '+%Y-%m-%dT%H:%M:%SZ' | kaizen_safe_write ".kaizen/${done_name}.expired"; } 2>/dev/null; then
				printf '%s: 抽出完了のマーカーを消せず、無効にする記録も書けませんでした。このセッションの commit はチェックなしに通ります: %s\n' \
					"$(basename "${BASH_SOURCE[0]}")" "${stale_done}" >&2
			fi
		fi
	fi
fi

# .kaizen/ が無ければ何も出さずに正常終了（初期化前のプロジェクト）。
if [ ! -d .kaizen ]; then
	exit 0
fi
# `.kaizen` が symlink なら、その先のファイルを学びとして注入しない。名前はリポジトリの中身で決まるので
# commit された symlink でありえ、リポジトリの外のファイルがエージェントの文脈に入る。
if ! kaizen_path_is_safe .kaizen; then
	echo "kaizen-context-inject: .kaizen が symlink なので、学びを注入しない" >&2
	exit 0
fi

# 真偽を読む形の注意: **早く抜ける読み手 × pipefail × 終了コードを真偽値として読む**形は
# すべて当たる（`head`・`grep -q`・`grep -Eq` は一致した時点で抜ける）。読み手が抜けた後に書き手が
# 書けば EPIPE → SIGPIPE で 141 になり、**一致しているのに「一致しなかった」と読む。**
# 落ちるかどうかは書き手の出力に内側の改行があるかに依るため、いま落ちないことを根拠にしない。
# 真偽を読むならパイプを使わず herestring（`<<<`）かプロセス置換で渡す。

# frontmatter の欄は、共通ライブラリの kaizen_frontmatter_values で読む（同梱のスクリプトで読み方を 1 つにする）。
# 共通ライブラリを読めないときは、どの学びが pending かを判定できないので、何も注入しない（警告は読み込みの箇所で出した）。
# 機能を減らして動いたことを、本番の構成の実行と出力で区別できるように 1 行出す。
if ! declare -f kaizen_frontmatter_values >/dev/null 2>&1; then
	printf '%s: 学びの status を読めないため、学びを注入しません\n' "$(basename "${BASH_SOURCE[0]}")" >&2
	exit 0
fi

# pending な学びを priority 降順（high / medium / low / 不明）、同順位は日付昇順に並べる。
# 未定義・未知の priority は既存ノートとの後方互換のため失敗させず末尾へ回す。
# ベストエフォート（常に exit 0）を守るため、一時ファイルの作成・追記・整列が失敗したら
# 注入を諦めて正常終了する。set -e のままだと mktemp 不在・TMPDIR 不正・書き込み失敗で
# SessionStart フックが非 0 終了し、学びの供給という加点機能がセッション開始を汚す。
# priority と順位・表示名の対応は、この配列の 1 か所で決める（省いた件数の内訳も同じ配列から表示名を取る）。
# 最後の要素は、どの値にも一致しない priority（不明）の表示名である。
rank_labels=(high medium low 不明)
unknown_rank=$((${#rank_labels[@]} - 1))
pending_index=$(mktemp 2>/dev/null) || exit 0
trap 'rm -f "${pending_index}"' EXIT
# 索引はタブ区切りの 1 行 1 件で、列は順位・日付・pending_files の添字である。
# パスと frontmatter の値はタブや改行を含みうるので、索引には入れない。パスは配列に持ち、日付は形を確かめてから入れる。
pending_files=()
for f in .kaizen/*.md; do
	[ -e "${f}" ] || continue
	# symlink のノートも、`.kaizen` と同じ理由で注入しない（リポジトリの外のファイルがエージェントの文脈に入る）。
	if ! kaizen_path_is_safe "${f}"; then
		echo "kaizen-context-inject: ${f} は symlink なので、学びとして注入しない" >&2
		continue
	fi
	# status も frontmatter 限定で判定する。全文 grep だと本文やコードブロックの
	# `status: pending` を拾い、frontmatter が applied / rejected / forgotten のノートまで注入してしまう。
	{
		IFS= read -r status
		IFS= read -r priority
		IFS= read -r date_value
	} <<<"$(kaizen_frontmatter_values "${f}" status priority date)" || true
	[ "${status}" = "pending" ] || continue
	# 順位は rank_labels の添字で、priority の値が一致した位置にする。一致しなければ最後（不明）にする。
	rank=${unknown_rank}
	for ((i = 0; i < unknown_rank; i++)); do
		if [ "${priority}" = "${rank_labels[i]}" ]; then
			rank=${i}
		fi
	done
	# 日付は、共通ライブラリが暦の日付として読めるときだけ並べ替えに使う（忘却と同じ読み方）。
	# 読めなければ、日付の無い学びと同じく同じ priority の最後に置く。
	# 共通ライブラリにこの関数が無いときは、日付を確かめられないので並べ替えに使わない（ほかのスクリプトと同じく、在るかを確かめてから呼ぶ）。
	sort_date=9999-99-99
	if declare -f kaizen_days_from_date >/dev/null 2>&1 && kaizen_days_from_date "${date_value}" >/dev/null; then
		sort_date=${date_value}
	fi
	printf '%s\t%s\t%s\n' "${rank}" "${sort_date}" "${#pending_files[@]}" >>"${pending_index}" || exit 0
	pending_files+=("${f}")
done
# 同じ順位と日付の中は、添字（glob が並べたパスの順）で並べる。
sort -t $'\t' -k1,1n -k2,2 -k3,3n "${pending_index}" -o "${pending_index}" 2>/dev/null || exit 0

if [ ! -s "${pending_index}" ]; then
	exit 0
fi

# wc の出力は実装によって先頭に空白が入るため数値だけに正規化する。
count=$(wc -l <"${pending_index}")
count=${count//[[:space:]]/}

# 注入する件数の上限（設定の inject_max_entries）。キーが無ければ上限を設けない。
# 設定を読めないときは、注入を止めずに全件を出し、上限を当てなかったことと理由を 1 行で示す。
# このフックはセッションの開始を止めない（常に exit 0）ので、忘却のように何もせずに止まることはしない。
# 読めない設定で上限を当てると、利用者が意図しない件数の学びを省くことになるので、全件を出す。
# 理由は stdout の 1 行にも入れる。Claude Code は exit 0 の SessionStart の stderr を文脈に入れないので、
# stderr だけでは、エージェントが理由を読めない。
max_entries=""
max_entries_source=""
config_note=""
if declare -f kaizen_config_load >/dev/null 2>&1; then
	if kaizen_config_load; then
		max_entries=$(kaizen_config_value inject_max_entries || true)
		# 上限を読んだ層（repo・local・user）。人ごとの層に置いた上限は別のリポジトリにも当たるので、出所を示す。
		max_entries_source=$(kaizen_config_source inject_max_entries || true)
		# スキーマの検査で 1 以上の整数に限られている。算術式に渡す前に、形だけを確かめておく。
		[[ "${max_entries}" =~ ^[1-9][0-9]*$ ]] || max_entries=""
	else
		printf '%s: %s\n' "$(basename "${BASH_SOURCE[0]}")" "${kaizen_config_error:-}" >&2
		# 理由は複数行になりうるので、改行を空白に置き換えて 1 行に収める。
		config_note="kaizen の設定を読めないので、inject_max_entries を設定していても件数の上限を当てずに全件を出す。理由: ${kaizen_config_error//$'\n'/ }"
	fi
fi
shown=${count}
if [ -n "${max_entries}" ] && [ "${count}" -gt "${max_entries}" ]; then
	shown=${max_entries}
fi

if [ "${shown}" -lt "${count}" ]; then
	echo "## kaizen: 未適用の学び（${count} 件のうち ${shown} 件）"
else
	echo "## kaizen: 未適用の学び（${count} 件）"
fi
echo ""
echo "このプロジェクトには以下の未適用（status: pending）の学びがあります。"
echo "関連する作業では内容を踏まえ、同じ失敗を繰り返さないこと（根本原因分析の KEDB 照合の起点）。"
echo "confidence は根本原因と提案の確かさである。low の学びは、提案を適用する前に根本原因を確かめ直す。unknown は、確信度が分からない学び（欄を足す前に書いたもの、値が空のもの）である。"
if [ -n "${config_note}" ]; then
	echo "${config_note}"
fi
echo ""

# 指定見出し（例「## 提案」）直後の最初の非空行を返す。見出しは前方一致で判定し、
# 「## 提案（案）」のような派生表記も拾う。
first_line_under() {
	awk -v h="$1" 'index($0, h) == 1 {f = 1; next} f && NF {print; exit}' "$2" 2>/dev/null || true
}

# 各ファイルの date / type / priority / confidence と 1 行要約を出す。全文は出さず、参照すべき
# ファイルパスと要約に留める（コンテキスト肥大を避ける）。
# 要約は「## 提案」（＝一般化された行動規律）を優先する。事象（個別事案）の冒頭だけだと
# 過去の特定インシデントとしか結び付かず、別文脈での再発を防ぐトリガーになりにくい。
# 提案が無い古い学びは「## 事象」にフォールバックする。
emitted=0
omitted=()
for ((i = 0; i <= unknown_rank; i++)); do
	omitted[i]=0
done
while IFS=$'\t' read -r rank _date idx; do
	f=${pending_files[idx]}
	# 並びは priority の降順、同じ priority は日付の昇順なので、先頭から上限まで出すと、低い priority と新しい学びが省かれる。
	# 上限を超えた行は出さずに、省いた件数を順位ごとに数える。
	if [ "${emitted}" -ge "${shown}" ]; then
		omitted[rank]=$((omitted[rank] + 1))
		continue
	fi
	emitted=$((emitted + 1))
	# meta も frontmatter に限る。全文を grep すると、本文の `type:` などを拾って誤った値になる。
	# confidence が無い学びは、欄を足す前に書いたもので、確信度が分からないものとして扱う（references/extract.md）。
	# 確信度の低い学びを高い学びと同じ見え方にしないよう、無いときも unknown と出す。
	{
		IFS= read -r date_value
		IFS= read -r type_value
		IFS= read -r priority
		IFS= read -r confidence
	} <<<"$(kaizen_frontmatter_values "$f" date type priority confidence)" || true
	meta="date: ${date_value} type: ${type_value} priority: ${priority} confidence: ${confidence:-unknown} "
	summary_src=$(first_line_under "## 提案" "$f")
	[ -n "$summary_src" ] || summary_src=$(first_line_under "## 事象" "$f")
	# 先頭の箇条書き記号と「`type: rule`。」のような接頭辞を落として読みやすくする。
	# SC2016: sed の式はバッククォートを含むリテラル正規表現で、シェル展開させない意図のため単一引用符が正しい。
	# shellcheck disable=SC2016
	summary=$(printf '%s' "$summary_src" | sed -E 's/^- +//; s/^`type:[^`]*`。?[[:space:]]*//' || true)
	# 120 文字に切り詰める。`cut -c` は使わない。GNU coreutils ではバイト単位で切るので、
	# 日本語（UTF-8 で 1 文字 3 バイト）は文字の途中で切れ、不正なバイト列がそのまま
	# エージェントのコンテキストに入る（locale を変えても同じ）。
	# bash のパラメータ展開は UTF-8 ロケールでは文字単位なので、文字の途中で切れない。
	# UTF-8 でないロケールではバイト単位に戻るので、UTF-8 のときだけ切り詰める
	# （kaizen-archive.sh の INDEX の生成と同じ方針。python などの追加のランタイムには依存しない）。
	# 長さ判定を先に置く。ロケール判定は `locale` と `grep` のプロセス起動を伴うので、
	# 切り詰めが要らない短い要約（大半）ではそこまで到達させない。
	# パイプで渡さない（上の source の判定と同じ理由。`grep -q` が先に終わると、pipefail によって
	# 一致が 0 以外の終了コードになり、UTF-8 なのに切り詰めないと判定される）。
	if [ "${#summary}" -gt 120 ] && grep -qi 'utf-\{0,1\}8' <<<"$(locale charmap 2>/dev/null)"; then
		summary="${summary:0:119}…"
	fi
	# 食い違いの判断待ちの学びは、要約をそのまま出すと、反対の内容の規約と並んで従う対象に見えるので、印を付ける。
	# 印は切り詰めの後に前へ付ける。要約が長くても印が欠けないようにするためである。
	if kaizen_has_pending_decision "$f"; then
		summary="判断待ち（既存の規約や指示と食い違う。利用者が決めるまで、この提案に従わない）: ${summary}"
	fi
	# パスの \・改行・CR・垂直タブ・改ページを、\\・\n・\r・\v・\f と書いて 1 行に収める。
	# そのまま出すと、改行の後ろが別の行（見出しや学びの行）として読まれる。\ を先に書き分けるので、表示から元のパスを一意に戻せる。
	# printf %q は使わない。ロケールが C だと日本語をバイトごとの 8 進で書き、どの学びか読めなくなるからである。タブは行を分けないので、そのまま出す。
	shown_path=${f//\\/\\\\}
	shown_path=${shown_path//$'\n'/\\n}
	shown_path=${shown_path//$'\r'/\\r}
	shown_path=${shown_path//$'\v'/\\v}
	shown_path=${shown_path//$'\f'/\\f}
	echo "- \`${shown_path}\` — ${meta}— ${summary}"
done <"${pending_index}"

# 省いた件数を priority ごとに示す。high が省かれたかどうかを、エージェントが読み取れるようにする。
if [ "${shown}" -lt "${count}" ]; then
	omitted_breakdown=""
	for ((i = 0; i <= unknown_rank; i++)); do
		if [ "${omitted[i]}" -gt 0 ]; then
			omitted_breakdown="${omitted_breakdown:+${omitted_breakdown}・}${rank_labels[$i]} ${omitted[i]} 件"
		fi
	done
	echo ""
	# 内訳が空になったときは、空の括弧を出さずに件数だけを示す。層を取得できなかったときは、層を書かない。
	echo "ほか $((count - shown)) 件${omitted_breakdown:+（${omitted_breakdown}）}は、設定の inject_max_entries（${max_entries}${max_entries_source:+。読んだ層: ${max_entries_source}}）を超えたので省いた。省いた学びは、\`.kaizen/*.md\` のうち frontmatter が \`status: pending\` で、上の一覧に無いノートである。"
fi

echo ""
echo "詳細は各ファイルを参照。適用するには kaizen スキルの apply フローを使う。"
exit 0
