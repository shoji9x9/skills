#!/usr/bin/env bash
# kaizen 定期実行（scheduled run）の設定解決とレポート生成。
#
# CI（GitHub Actions 等）から週次で呼ばれ、`.kaizen/` の未適用（status: pending）の
# 学びを 1 本の Issue にまとめる。LLM をここでは動かさない。エージェント実行は
# 呼び出し側（workflow）が担い、このスクリプトはその**入力と出力の素材**だけを作る。
#
# 使い方は次のとおりである（プロジェクトルートで実行する。kaizen のスクリプトすべてに共通）。
#   kaizen-schedule-report.sh config   有効な設定を KEY=VALUE で出力する（workflow の判定材料）。
#   kaizen-schedule-report.sh issue    通知 Issue の本文（Markdown）を出力する。
#   kaizen-schedule-report.sh prompt   エージェントへ渡す指示（Markdown）を出力する。
#
# 設定は kaizen の設定ファイル（`.config/skills/shoji9x9/kaizen.jsonc` の schedule_* キー。references/config-files.md）
# から、同梱の読み取りで読む。解決の順序は、環境変数 KAIZEN_SCHEDULE_MODE・AGENT・MODEL・EFFORT（workflow が渡す一時的な上書き）、
# 設定ファイル、スキーマのデフォルトである。`config` は**どの層の値を採ったかを stderr に出す**ので、
# 「設定したつもりの値で動いていない」を実行ログから切り分けられる。
# `issue` と `prompt` は解決した値を使わないので、設定を読めるかだけを確かめ、採った層を出さない。
# 同梱のワークフローは環境変数を `config` の step にだけ渡すので、出すと後の step のログに
# 実際とは違う値が残る（agent モードの run でも mode=notify と出るなど）。
#
# 同梱のワークフローが環境変数へ渡すのは、`workflow_dispatch` の入力（mode / agent / model /
# effort）と、リポジトリ変数 `vars.KAIZEN_SCHEDULE_SKIP` だけである。**`inputs.*` は schedule
# イベントでは常に空**なので、定期実行で有効になる上書きは KAIZEN_SCHEDULE_SKIP に限られる。
# mode / agent / model / effort を定期実行にも反映したいなら、kaizen.jsonc に書く
# （リポジトリ変数を増やすと kaizen.jsonc と範囲が重なるので、足していない）。
#
# 不正な値（設定ファイルと環境変数のどちらも）は、デフォルトの値で動かずに exit 1 で止める。
# 定期実行が失敗として記録されるので、設定を直す人が気付ける。
#
# **定期実行そのものは opt-in**（`schedule_enabled` のデフォルトは false）。有効にするには
# kaizen.jsonc に `"schedule_enabled": true` を書く。理由はスキーマの schedule_enabled の注記と、下の resolve_config にある。
set -euo pipefail

kaizen_lib="$(dirname "${BASH_SOURCE[0]}")/kaizen-hook-common.sh"
# 共通ライブラリは同梱物。source 先を静的追跡できない旨の SC1091 は仕様どおりなので抑止する。
# shellcheck source=./kaizen-hook-common.sh disable=SC1091
if [ -r "${kaizen_lib}" ]; then
	. "${kaizen_lib}"
else
	printf '%s: 共通ライブラリを読めないため、機能を減らして動きます: %s\n' "$(basename "${BASH_SOURCE[0]}")" "${kaizen_lib}" >&2
fi
# 共通ライブラリを読めないときは、設定を読めない。**停止スイッチだけは、読めなければ止める側として扱う。**
# mode / agent がデフォルトの値になるのは「動き方が変わる」だけである。しかし `schedule_enabled: false` を
# 読み落とすと、「止めたはずのリポジトリが毎週動く」ことになる（凍結したプロジェクトや、
# レートリミットに近いときに止めるという、この停止スイッチがある理由そのものに反する）。
# schedule_enabled のデフォルトは false なので、読めないときに止めても、設定していないリポジトリの動きは変わらない。
config_unloadable=""
if ! declare -f kaizen_config_load >/dev/null 2>&1; then
	# 機能を減らして動いたことを、必ず出力する（その実行と本番の構成の実行を、出力で区別できるようにする）。
	config_unloadable="kaizen-hook-common.sh を読めないため、kaizen の設定を読めない"
	echo "kaizen-schedule-report: ${config_unloadable}" >&2
	kaizen_config_load() { return 0; }
	kaizen_config_value() { return 1; }
	kaizen_config_source() { return 1; }
fi

# Issue 本文に載せる表の最大行数と、1 行の要約の最大文字数。
# GitHub の Issue 本文は 65,536 文字が上限で、超えると `gh issue create/edit` が失敗し、
# その週のレポートが 1 件も届かない。
#
# **予算はコメントで宣言するだけでなく実装で強制する。** 要約を切らずに「1 行およそ
# 400 文字」と書いていたバージョンは、実データで既に 439 文字の行を出していた（実測）。
# 1 行 = 要約 120 + 判断待ちの印 22 + パス・優先度・種別・記録日・区切り およそ 150 で、ふだんは多くて 292 文字、
# 60 行で 17,520 文字。パスは切らないので、ファイル名の上限（255 バイト）に近い名前の学びが多いと、行数の上限だけでは
# 本文の上限を守れない。そのため、節の文字数にも上限（MAX_PENDING_SECTION_CHARS）を置き、どちらかに達したら切る。
# 切った分は、件数と参照先を明示する（警告なしに省くと「表に無い＝存在しない」と読まれる）。
readonly MAX_TABLE_ROWS=60
readonly MAX_SUMMARY_CHARS=120
# 食い違いの判断待ちの学び（references/extract.md「食い違いの確認」）に、Issue の表と prompt の一覧で付ける印。
readonly PENDING_DECISION_MARK="判断待ち（利用者が決めるまで適用しない）"

warn() { echo "kaizen-schedule-report: $*" >&2; }

# 要約の切り詰めは文字単位で行う必要があるため、ロケールを 1 回だけ判定して使い回す
# （`summary_of` はノートごとに呼ばれるので、毎回 `locale` を起動しない）。
# bash のパラメータ展開は UTF-8 ロケールでは文字単位、非 UTF-8 ではバイト単位になる。
# 後者で切ると日本語が文字の途中で割れるので切らず、代わりに警告を出す。
# GitHub Actions のランナーは UTF-8（`C.UTF-8`）なので、CI では常に切り詰める。
# パイプで渡さない。`grep -q` は一致した時点で終わるので、書き手がまだ書き終えていないと
# EPIPE → SIGPIPE でパイプライン全体が 0 以外になり、**UTF-8 なのに UTF-8 でないと読む**。
# `kaizen-context-inject.sh` と同じ仕組みで、repo のチェックもこの形をエラーにする。herestring なら
# 書き手のプロセスが無いので、この問題は起きない。
utf8_locale=0
if grep -qi 'utf-\{0,1\}8' <<<"$(locale charmap 2>/dev/null)"; then
	utf8_locale=1
fi

# キーの値を出力し、採った層を stderr に出す。値が無ければ空を出力する。
# $1: キー名 $2: 表示名
resolve_value() {
	local key=$1 label=$2 value source where
	value=$(kaizen_config_value "${key}") || value=""
	source=$(kaizen_config_source "${key}") || source=""
	case "${source}" in
	env) where="環境変数 KAIZEN_SCHEDULE_$(printf '%s' "${key#schedule_}" | tr '[:lower:]' '[:upper:]')" ;;
	default) where="既定" ;;
	"") where="未設定" ;;
	*) where="kaizen の設定ファイル（${source} の層）の ${key}" ;;
	esac
	warn "${label}=${value}（${where}）"
	printf '%s' "${value}"
}

# 真偽値の解釈。on/true/yes/1 を真、off/false/no/0 を偽とし、それ以外は 2 を返して
# 呼び出し側にデフォルトの値を使わせる。不正な値を警告なしに偽（skip）として扱うと、2 通りの誤りが起きうる。
# 止めたつもりのないリポジトリが警告なしに止まるか、止めたつもりのリポジトリが動く。
parse_bool() {
	case "$(printf '%s' "${1:-}" | tr '[:upper:]' '[:lower:]')" in
	on | true | yes | 1) return 0 ;;
	off | false | no | 0) return 1 ;;
	*) return 2 ;;
	esac
}

# 指定見出し（例「## 提案」）直後の最初の非空行を返す。見出しは前方一致で判定する。
# 行末の CR は先に落とす。改行が CRLF のノートでは、CR だけの行を空でない行として読み、要約に CR が入って Issue の表の行が分かれる。
first_line_under() {
	awk -v h="$1" '{sub(/\r$/, "")} index($0, h) == 1 {f = 1; next} f && NF {print; exit}' "$2" 2>/dev/null || true
}

# pending なノートを priority 降順・日付昇順に並べた索引を一時ファイルに作り、パスを pending_index に入れる。
# 索引の各行は `rank <TAB> sort key <TAB> 添字` で、添字は pending_files などの配列の位置である。
# パスと frontmatter の値（date・priority・type）はタブや改行を含みうるので、索引には入れずに配列に持つ。
# 索引に入れると、読むときに列がずれたり、1 件が 2 行に分かれたりする。
# 配列を呼び出し側に残すため、この関数はコマンド置換（サブシェル）で呼ばない。
#
# **ソート用のセンチネルと表示値を兼用しない。** 日付が無いノートを末尾へ回すための
# `9999-99-99` をそのまま表示に使うと、Issue の「記録日」列にありもしない日付が出る
# （priority / type は `unknown` になるのに、date だけ誤った値になる）。並べ替えのキーと表示する日付を分ける。
pending_index=""
build_pending_index() {
	local f status priority date_value type_value rank sort_key
	# frontmatter の欄は、共通ライブラリの kaizen_frontmatter_values で読む（同梱のスクリプトで読み方を 1 つにする）。
	# 共通ライブラリを読めないときは、どの学びが pending かを判定できないので、0 件と区別できるように止める。
	if ! declare -f kaizen_frontmatter_values >/dev/null 2>&1; then
		echo "kaizen-schedule-report: kaizen-hook-common.sh を読めないため、学びの status を読めない" >&2
		return 1
	fi
	pending_files=()
	pending_dates=()
	pending_priorities=()
	pending_types=()
	pending_index=$(mktemp)
	# 途中で止まったときも一時ファイルを残さない（set -e で rm -f まで届かない場合がある）。
	trap 'rm -f "${pending_index}"' EXIT
	[ -d .kaizen ] || return 0
	# 日付を確かめる関数は共通ライブラリにある。古いバージョンの共通ライブラリには無いので、そのときは日付で並べず、そのことを出力する
	# （機能を減らして動いた実行と本番の構成の実行を、出力で区別できるようにする）。
	local check_dates=1
	if ! declare -f kaizen_days_from_date >/dev/null 2>&1; then
		check_dates=0
		warn "kaizen-hook-common.sh に kaizen_days_from_date が無いため、学びを日付で並べない（共通ライブラリが古いバージョン）"
	fi
	for f in .kaizen/*.md; do
		[ -e "${f}" ] || continue
		# status は frontmatter 限定で判定する。全文 grep だと本文やコードブロックの
		# `status: pending` を拾い、決着済みのノートまで未適用として数える。
		{
			IFS= read -r status
			IFS= read -r priority
			IFS= read -r date_value
			IFS= read -r type_value
		} <<<"$(kaizen_frontmatter_values "${f}" status priority date type)" || true
		[ "${status}" = "pending" ] || continue
		case "${priority}" in
		high) rank=0 ;;
		medium) rank=1 ;;
		low) rank=2 ;;
		*) rank=3 ;;
		esac
		# 並べ替えのキーには、共通ライブラリが暦の日付として読める date だけを使う（忘却と同じ読み方）。
		# 読めない date は、日付の無いノートと同じく同じ priority の最後に置く。
		sort_key=9999-99-99
		if [ "${check_dates}" = 1 ] && kaizen_days_from_date "${date_value}" >/dev/null; then
			sort_key=${date_value}
		fi
		printf '%s\t%s\t%s\n' "${rank}" "${sort_key}" "${#pending_files[@]}" >>"${pending_index}"
		pending_files+=("${f}")
		pending_dates+=("${date_value:-unknown}")
		pending_priorities+=("${priority:-unknown}")
		pending_types+=("${type_value:-unknown}")
	done
	# 同じ順位と日付の中は、添字（glob が並べたパスの順）で並べる。
	sort -t $'\t' -k1,1n -k2,2 -k3,3n "${pending_index}" -o "${pending_index}"
}

# 1 行に収めて出す値の \・改行・CR・垂直タブ・改ページを、\\・\n・\r・\v・\f と書く（kaizen-context-inject.sh と同じ書き方）。
# そのまま出すと、改行の後ろが Issue の表やプロンプトの別の行として読まれる。\ を先に書き分けるので、表示から元の値を一意に戻せる。
# printf %q は使わない。ロケールが C だと日本語をバイトごとの 8 進で書き、どの学びか読めなくなるからである。
one_line() {
	local s=${1//\\/\\\\}
	s=${s//$'\n'/\\n}
	s=${s//$'\r'/\\r}
	s=${s//$'\v'/\\v}
	s=${s//$'\f'/\\f}
	printf '%s' "${s}"
}

# 書き分けたパスを元に戻す方法を出す。Issue の表と prompt のそれぞれで、書き分けたパスがあるときだけ出す。
# $1 は、組の一覧の末尾に足す組である（省略すると足さない）。空でなければ、前に区切りの「、」を付ける。
# Issue の表では、table_cell の書き分けに合わせて、呼び出し元が TABLE_PIPE_PAIR を渡す。prompt は `|` を書き分けないので、何も渡さない。
# 置き換える組を並べるだけでは、上から順に置き換えて誤ったパスにする読み手がいるので、読む順序も書く。
escape_note() {
	# shellcheck disable=SC2016
	printf '%s%s%s\n' 'パスの中の `\` は、次の 1 文字と組で読む（`\\` は `\`、`\n` は改行、`\r` は CR、`\v` は垂直タブ、`\f` は改ページ' \
		"${1:+、$1}" '）。左から順に読み、戻した文字をもう一度読まない。'
}

# Issue の表のセルに入れる値を返す。1 行に収めたうえで、列の区切りとして読まれる `|` を `\|` と書く。
# GitHub の表は、コードスパンの中の `|` も列の区切りとして読み、`\|` なら `|` と表示する。タブは列を分けないので、そのまま出す。
# 表示から元の値を一意に戻せるのは、コードスパンで囲むノートの列だけである。コードスパンの外の列（優先度・種別・記録日）では、
# GitHub が `\\` を `\` と表示するので、戻せるとは限らない。この 3 列は frontmatter の 1 行の値で改行を含まないので、行と列がずれないことだけを守る。
# table_cell が `|` を書き分けた形と、その戻し方の組。書き分け方を変えるときは、この 2 つを同時に変える。
# shellcheck disable=SC2016
readonly TABLE_PIPE_ESCAPED='\|' TABLE_PIPE_PAIR='`\|` は `|`'
table_cell() {
	local s
	s=$(one_line "$1")
	printf '%s' "${s//|/${TABLE_PIPE_ESCAPED}}"
}

summary_of() {
	local f=$1 summary
	summary=$(first_line_under "## 提案" "${f}")
	[ -n "${summary}" ] || summary=$(first_line_under "## 事象" "${f}")
	# 先頭の箇条書き記号と「`type: rule`。」のような接頭辞を落とす。
	# SC2016: sed の式はシェル展開させないリテラル正規表現なので単一引用符が正しい。
	# shellcheck disable=SC2016
	summary=$(printf '%s' "${summary}" | sed -E 's/^- +//; s/^`type:[^`]*`。?[[:space:]]*//' || true)
	# 表のセルに入れるので `|` を置き換え、行の途中の CR を空白にする（GitHub は単独の CR も行の終わりとして読み、表の行が分かれる）。
	summary=${summary//|/｜}
	summary=${summary//$'\r'/ }
	# 予算どおりに切り詰める。`cut -c` は使わない。GNU coreutils ではバイト単位で切るので、
	# 日本語が文字の途中で切れる（kaizen-context-inject.sh と同じ理由・同じ方式）。
	# bash のパラメータ展開は UTF-8 ロケールでは文字単位なので、途中で切れない。UTF-8 でなければ
	# バイト単位に戻るので切らず、途中で切れた文字を出さない（CI のランナーは UTF-8）。
	# 長さの判定を先に置き、大半の短い要約ではロケールの判定のためのプロセスを起動しない。
	if [ "${#summary}" -gt "${MAX_SUMMARY_CHARS}" ]; then
		if [ "${utf8_locale}" = 1 ]; then
			summary="${summary:0:$((MAX_SUMMARY_CHARS - 1))}…"
		else
			# 機能を減らして動いたことを必ず出力する。UTF-8 でなければ予算が機能しないので、本文が上限に近づいても
			# 「切ったはず」と読めてしまう（機能を減らして動く実行と本番の構成の実行を、
			# 出力で区別できるようにする、というこのリポジトリの方針）。
			warn "ロケールが UTF-8 でないため要約を切り詰めない（文字が割れるため）: ${f}"
		fi
	fi
	printf '%s' "${summary}"
}

# ---- 設定解決 ----------------------------------------------------------------

# 設定を読めないとき（不正な値・旧い場所の設定・node が無いのに設定ファイルがある）は止める。
# 定期実行は CI で動くので、失敗として記録して設定を直してもらう。
load_config_or_exit() {
	if ! kaizen_config_load; then
		warn "${kaizen_config_error:-}"
		warn "kaizen の設定を読めないので止める（設定を直してから実行し直す）"
		exit 1
	fi
}

resolve_config() {
	local enabled enabled_source skip_raw mode agent model effort codex_kind bedrock_region bool_status

	skip="false"
	skip_reason=""

	load_config_or_exit
	if [ -n "${config_unloadable}" ]; then
		skip="true"
		skip_reason="${config_unloadable}。停止する側として扱った"
		warn "${skip_reason}"
	fi

	# 一時停止（環境変数 KAIZEN_SCHEDULE_SKIP）とリポジトリの意思（schedule_enabled）は
	# 別の軸。**どちらかが止めれば止まる**。一時停止は上書きではなく追加の安全弁なので、
	# 「環境変数が優先だから schedule_enabled: false を無視する」にはしない。
	skip_raw=${KAIZEN_SCHEDULE_SKIP-}
	if [ -n "${skip_raw}" ]; then
		parse_bool "${skip_raw}" && bool_status=0 || bool_status=$?
		case "${bool_status}" in
		0)
			skip="true"
			# 追記にする。上書きにすると、先に記録した理由（読めないので止めた、など）が
			# step summary からも要約からも消え、停止の実態と表示がずれる。
			skip_reason="${skip_reason:+${skip_reason} / }環境変数 KAIZEN_SCHEDULE_SKIP=${skip_raw}"
			;;
		1) : ;;
		*) warn "KAIZEN_SCHEDULE_SKIP=${skip_raw} は真偽値として読めない。skip しない側として扱う" ;;
		esac
	fi

	# schedule_enabled は、スキーマが真偽値に限り、デフォルトを false にしている（opt-in）。
	# テンプレートを `.github/workflows/` へ置いただけで週次実行が始まると、配布先は「入れた覚えのない定期実行」に驚く。
	# 逆極性のキー（`schedule_skip` 等）は足さない。二重の否定になって読み違えやすい。
	if [ -z "${config_unloadable}" ]; then
		enabled=$(kaizen_config_value schedule_enabled) || enabled=false
		if [ "${enabled}" != true ]; then
			skip="true"
			if [ "$(kaizen_config_source schedule_enabled || true)" = default ]; then
				enabled_source="kaizen.jsonc に \"schedule_enabled\": true が無い（定期実行は opt-in）"
			else
				enabled_source="kaizen の設定ファイルの schedule_enabled が false"
			fi
			skip_reason="${skip_reason:+${skip_reason} / }${enabled_source}"
		fi
	fi

	# 値の形（mode・agent の選択肢、model・effort の識別子の形）は、スキーマが検証している。
	mode=$(resolve_value schedule_mode mode)
	[ -n "${mode}" ] || mode=notify
	agent=$(resolve_value schedule_agent agent)
	[ -n "${agent}" ] || agent=claude
	model=$(resolve_value schedule_model model)
	effort=$(resolve_value schedule_effort effort)
	# effort を受け取るのは codex だけ（openai/codex-action の `effort` 入力）。
	# claude-code-action / Copilot CLI には対応する入力が無いので、警告なしに捨てずに知らせる。
	if [ -n "${effort}" ] && [ "${agent}" != "codex" ]; then
		warn "effort=${effort} は agent=${agent} では渡す先が無いので無視する（対応は codex のみ）"
		effort=""
	fi

	# Codex の資格情報の種類と Bedrock のリージョンは、agent が codex のときだけ使う。
	# ほかのエージェントでは渡す先が無いので、effort と同じく知らせてから空にする。
	codex_kind=""
	bedrock_region=""
	if [ "${agent}" = codex ]; then
		codex_kind=$(resolve_value schedule_codex_auth codex_auth)
		bedrock_region=$(resolve_value schedule_bedrock_region bedrock_region)
		if [ "${codex_kind}" = bedrock ] && [ -z "${bedrock_region}" ]; then
			warn "schedule_codex_auth が bedrock なのに schedule_bedrock_region が無い。kaizen.jsonc にリージョンを書いてから実行し直す"
			exit 1
		fi
		if [ "${codex_kind}" != bedrock ] && [ -n "${bedrock_region}" ]; then
			warn "bedrock_region=${bedrock_region} は codex_auth=${codex_kind} では使わないので無視する"
			bedrock_region=""
		fi
	elif [ -z "${config_unloadable}" ] && {
		[ "$(kaizen_config_source schedule_codex_auth || true)" != default ] ||
			[ -n "$(kaizen_config_value schedule_bedrock_region || true)" ]
	}; then
		warn "schedule_codex_auth と schedule_bedrock_region は agent=${agent} では使わないので無視する（対応は codex のみ）"
	fi

	resolved_mode=${mode}
	resolved_agent=${agent}
	resolved_model=${model}
	resolved_effort=${effort}
	resolved_codex_kind=${codex_kind}
	# 起動の形。codex-action は openai-api-key が空だと起動の途中で失敗するので、api-key 以外は CLI を直接実行する。
	# workflow はこの値だけを見て起動するステップを選ぶ（資格情報の種類を if に書き並べない）。
	case "${codex_kind}" in
	"") resolved_codex_runner="" ;;
	api-key) resolved_codex_runner=action ;;
	*) resolved_codex_runner=cli ;;
	esac
	resolved_bedrock_region=${bedrock_region}
}

# ---- 出力 --------------------------------------------------------------------

cmd_config() {
	local count
	resolve_config
	if [ -n "${config_unloadable}" ]; then
		# 共通ライブラリを読めないときは、学びの status を読めないので pending を数えられない。
		# このときは設定も読めず、停止する側として扱っている（skip=true）ので、件数は使われない。
		# workflow は pending_count を 10 進の件数として読むので、0 を書く。
		count=0
	else
		build_pending_index
		count=${#pending_files[@]}
		rm -f "${pending_index}"
	fi
	# pending が 0 件なら、エージェントを起動しても読む材料が無い。起動する前に notify に切り替える。
	if [ "${count}" -eq 0 ] && [ "${resolved_mode}" = agent ]; then
		warn "pending が 0 件なので mode=agent を notify に切り替える（エージェントへ渡す材料が無い）"
		resolved_mode=notify
	fi
	printf 'skip=%s\n' "${skip}"
	printf 'skip_reason=%s\n' "${skip_reason}"
	printf 'mode=%s\n' "${resolved_mode}"
	printf 'agent=%s\n' "${resolved_agent}"
	printf 'model=%s\n' "${resolved_model}"
	printf 'effort=%s\n' "${resolved_effort}"
	printf 'codex_auth=%s\n' "${resolved_codex_kind}"
	printf 'bedrock_region=%s\n' "${resolved_bedrock_region}"
	printf 'codex_runner=%s\n' "${resolved_codex_runner}"
	printf 'pending_count=%s\n' "${count}"
}

cmd_issue() {
	local count head budget
	# 解決した値は使わない。採った層を出すと、環境変数を受け取らない step のログに
	# 実際と違う値が残るので、設定を読めるかだけを確かめる。
	load_config_or_exit
	build_pending_index
	count=${#pending_files[@]}
	# 未適用の学びの節を先に組み立て、その長さから、候補の節に使える残りの文字数を決める。
	head=$(pending_section "${count}")
	rm -f "${pending_index}"
	printf '%s\n' "${head}"
	budget=$((ISSUE_BODY_MAX_CHARS - AGENT_REPORT_RESERVED_CHARS - ${#head}))
	[ "${budget}" -le "${MAX_EFFECTIVENESS_CHARS}" ] || budget=${MAX_EFFECTIVENESS_CHARS}
	effectiveness_section "${budget}"
}

# 未適用の学びの節（件数・案内・表）を出す。$1 は件数。
# 節は MAX_PENDING_SECTION_CHARS 文字に収める。案内の文と表の後の注記の分を引いた残りを、表の見出しと行に使える文字数として渡す。
pending_section() {
	local intro
	# SC2016: バックティックはリテラル。展開させない意図で単一引用符が正しい。
	# shellcheck disable=SC2016
	printf -v intro '%s\n\n%s\n%s\n%s\n\n' \
		"\`.kaizen/\` に未適用（\`status: pending\`）の学びが **$1 件** あります。" \
		'適用するには、このリポジトリを開いたセッションで `/kaizen apply` を実行してください。' \
		'適用せずに終わりにしてよい学びは、閾値（`forget_after_days` / `forget_max_priority`）に' \
		'達した時点で自動的に `status: forgotten` になります。'
	printf '%s' "${intro}"
	if [ "$1" -gt 0 ]; then
		pending_table "$((MAX_PENDING_SECTION_CHARS - ${#intro} - PENDING_NOTES_RESERVED_CHARS))"
	fi
}

# 適用した学びの効果を測り直す候補の節を出す（references/housekeeping.md「適用した学びの効果の測り直し」）。
# 測れなかったときも、節を省かずに測れなかったことを書く。省くと「候補が無い」と読まれるからである。
# 節は $1 文字で、行の境界で切る。$1 は Issue の本文の上限（ISSUE_BODY_MAX_CHARS）から 2 つの長さを引いた残りで、MAX_EFFECTIVENESS_CHARS を超えない。
# 引くのは、同梱のワークフローが足すエージェントのレポートの分（AGENT_REPORT_RESERVED_CHARS）と、実際に出した未適用の学びの節の長さである。
# 未適用の学びの節が短い週は、その分を候補の節に回す（MAX_EFFECTIVENESS_CHARS まで）。
# 長さは、UTF-8 のロケールの bash と gawk では文字数、それ以外ではバイト数で数える。バイト数は文字数以上なので、どちらでも上限を超えない。
readonly ISSUE_BODY_MAX_CHARS=65536
# ワークフローの MAX_REPORT_CHARS（30,000 文字）と、その前後の説明（見出し・エージェントの名前・run の URL・省略の注記）の分。
readonly AGENT_REPORT_RESERVED_CHARS=31000
readonly MAX_EFFECTIVENESS_CHARS=15000
# 未適用の学びの節の上限。本文の上限から、レポートの分と候補の節の上限を引いた残り（19,536 文字）にする。
# 2 つの節がそれぞれの上限まで伸びても、レポートと合わせた本文は ISSUE_BODY_MAX_CHARS を超えない。
readonly MAX_PENDING_SECTION_CHARS=$((ISSUE_BODY_MAX_CHARS - AGENT_REPORT_RESERVED_CHARS - MAX_EFFECTIVENESS_CHARS))
# 表の後に出す注記（パスの戻し方・省いた件数）の分。2 つの注記は、空行を含めて合わせて 210 文字ほどなので、文言が延びる分を見込んで 500 にする。
readonly PENDING_NOTES_RESERVED_CHARS=500
effectiveness_section() {
	local budget=$1 script out
	script="$(dirname "${BASH_SOURCE[0]}")/kaizen-effectiveness.sh"
	echo
	if [ ! -r "${script}" ]; then
		warn "kaizen-effectiveness.sh を読めないので、適用した学びの効果を測らない: ${script}"
		effectiveness_unmeasured "\`kaizen-effectiveness.sh\` を読めない。kaizen を再インストールしてください"
	elif ! out=$(bash "${script}" candidates); then
		warn "kaizen-effectiveness.sh が失敗したので、適用した学びの効果を載せない"
		effectiveness_unmeasured "\`kaizen-effectiveness.sh candidates\` が失敗した。理由は実行のログにあります"
	else
		# 省いたことの注記の分（200 文字）を残して切る。残りが注記の分にも足りなければ、見出しと注記だけを出す。
		printf '%s\n' "${out}" | awk -v max="$((budget - 200))" '
			{ n += length($0) + 1 }
			NR == 1 && max <= 0 { print; omitted = 1; exit }
			n > max { omitted = 1; exit }
			{ print }
			END {
				if (omitted) {
					print ""
					print "> 本文の文字数の上限を超えないよう、以降を省きました。`kaizen-effectiveness.sh candidates` で確かめてください。"
				}
			}
		'
	fi
}

effectiveness_unmeasured() {
	echo "## 効果を測り直す規約の候補"
	echo
	echo "> 測れませんでした（$1）。"
}

# 未適用の学びの表を出す。$1 は表の見出しと行に使える文字数で、行は MAX_TABLE_ROWS 行と $1 文字の両方に収める。
pending_table() {
	local count=${#pending_files[@]} max=$1 _rank _sort_key idx shown escaped=0 path_cell summary_cell row header used next
	header=$'| 優先度 | 種別 | 記録日 | ノート | 提案の要約 |\n| --- | --- | --- | --- | --- |'
	printf '%s\n' "${header}"
	used=$((${#header} + 1))
	shown=0
	while IFS=$'\t' read -r _rank _sort_key idx; do
		[ "${shown}" -lt "${MAX_TABLE_ROWS}" ] || break
		path_cell=$(table_cell "${pending_files[idx]}")
		summary_cell=$(summary_of "${pending_files[idx]}")
		# 食い違いの判断待ちの学びは、`/kaizen apply` の案内の下に並んでも従う対象と読まれないように印を付ける。
		# 読み方は注入・忘却と同じ共通ライブラリの関数にする。
		if kaizen_has_pending_decision "${pending_files[idx]}"; then
			summary_cell="${PENDING_DECISION_MARK}: ${summary_cell}"
		fi
		# SC2016: 表のセルを囲むバックティックはリテラル。展開させない意図で単一引用符が正しい。
		# shellcheck disable=SC2016
		printf -v row '| %s | %s | %s | `%s` | %s |' \
			"$(table_cell "${pending_priorities[idx]}")" "$(table_cell "${pending_types[idx]}")" \
			"$(table_cell "${pending_dates[idx]}")" "${path_cell}" "${summary_cell}"
		# 入りきらない行から後は出さない。表は優先度の順なので、後の短い行で埋めると、優先度の低い学びが先に載る。
		next=$((used + ${#row} + 1))
		[ "${next}" -le "${max}" ] || break
		printf '%s\n' "${row}"
		used=${next}
		# ノートの列は、Markdown のまま本文を読む読み手もいるので、`|` を `\|` と書いた分も書き分けとして数える。
		# 戻し方は載せた行のために出すので、載せた行だけで判定する。
		[ "${path_cell}" = "${pending_files[idx]}" ] || escaped=1
		shown=$((shown + 1))
	done <"${pending_index}"
	# 書き分けたパスがあれば、元のパスへの戻し方を書く。書かないと、表からコピーしたパスでノートを開けない。
	if [ "${escaped}" = 1 ]; then
		echo
		escape_note "${TABLE_PIPE_PAIR}"
	fi
	if [ "${count}" -gt "${shown}" ]; then
		echo
		echo "> 優先度の高い ${shown} 件だけを載せています（Issue 本文の文字数上限を超えないため）。"
		echo "> 残り $((count - shown)) 件は \`.kaizen/\` を直接参照してください。"
	fi
}

cmd_prompt() {
	local count _rank _sort_key idx
	# 解決した値は使わない。採った層を出すと、環境変数を受け取らない step のログに
	# 実際と違う値が残るので、設定を読めるかだけを確かめる。
	load_config_or_exit
	build_pending_index
	count=${#pending_files[@]}

	cat <<'EOS'
あなたはこのリポジトリの kaizen（失敗からの学びを成果物へ反映する仕組み）の定期レビュー担当です。
リポジトリはチェックアウト済みで、作業ディレクトリのルートにいます。

## やること

1. `.kaizen/` 配下の未適用（frontmatter が `status: pending`）のノートを読む。対象は末尾に列挙してある。
2. 同じ根本原因・同じ `type`・同じ適用先になるものをグループにまとめる。
3. 各グループについて、**どこへ何を書けば再発を止められるか**を提案する。
   判断基準はスキル本体のガイド `references/apply.md` の「記述先の選び方」に従う。
   置き場はインストール形態で変わるので、次の順に最初に読めたものを使う:
   `.claude/skills/kaizen/references/apply.md` / `.agents/skills/kaizen/references/apply.md` /
   `.github/skills/kaizen/references/apply.md` / `skills/kaizen/references/apply.md`。
   特に「決定性で選ぶ」に従い、散文（rule / doc）で閉じる対策と、lint / hook / スクリプトなど
   機構へ寄せるべき対策を区別し、機構へ寄せるべきものはそう書く。
   機構へ寄せる前に、同じガイドの「機構を作る前に効果と費用を書く」を当てる。同じ種類の誤りが繰り返されていなければ文章で閉じ、機構を提案するときは効果と費用を添える。
4. 優先して着手すべきグループを上位 3 つまで挙げ、理由を添える。
5. `## 食い違い` の `判断` が `判断待ち` のノートは、既存の学び・規約・利用者の指示と食い違い、どちらを残すかを利用者が決めていない。
   末尾の一覧では、このノートに「判断待ち」の印を付けてある。
   手順 2〜4 のグループには入れず、「利用者の判断待ち」として別に挙げ、相手と内容をノートから転記する。どちらを残すかを提案で決めない。

## 制約

- **リポジトリを変更しない。** 既存ファイルの編集・削除、commit、push、Issue や PR の作成は行わない。
  ただし呼び出し側からレポートの書き出し先ファイルを指定された場合、**そのファイルを作る（上書きする）ことだけ**は例外として行う。
  出力はレポート本文だけで、それは呼び出し側が Issue に転記する。
- ノートに書かれていないことを推測で補わない。読めなかったノートは「読めなかった」と書く。
- 出力は日本語の Markdown。見出しは `##` から始める（`#` は使わない）。
- 各グループの見出しには、対象ノートのパスを列挙する。

## 出力の形

```markdown
## グループ 1: <一文の要約>

- 対象: `.kaizen/xxx.md`, `.kaizen/yyy.md`
- 根本原因: ...
- 提案する適用先: ...（散文 / 機構のどちらに寄せるかを明示する）
- 決定性の判断: ...
- 効果と費用: ...（機構を提案するときだけ。効果は同じ種類の誤りが繰り返されていること、費用は例外・分岐・実行時間）

## 優先順位

1. グループ N — 理由

## 利用者の判断待ち

- <ノートのパス> — 相手: ... / 内容: ...（無ければ「なし」と書く）
```

## 未適用の学び
EOS

	if [ "${count}" -eq 0 ]; then
		echo
		echo "（0 件。対象が無いのでその旨だけを報告してください。）"
		rm -f "${pending_index}"
		return 0
	fi

	local items=() shown_path escaped=0 decision_label
	while IFS=$'\t' read -r _rank _sort_key idx; do
		shown_path=$(one_line "${pending_files[idx]}")
		[ "${shown_path}" = "${pending_files[idx]}" ] || escaped=1
		decision_label=""
		if kaizen_has_pending_decision "${pending_files[idx]}"; then
			decision_label=" / ${PENDING_DECISION_MARK}"
		fi
		# shellcheck disable=SC2016
		items+=("$(printf -- '- `%s`（priority: %s / type: %s%s）' "${shown_path}" \
			"$(one_line "${pending_priorities[idx]}")" "$(one_line "${pending_types[idx]}")" "${decision_label}")")
	done <"${pending_index}"
	rm -f "${pending_index}"
	echo
	# 書き分けたパスがあれば、元のパスへの戻し方を書く。書かないと、エージェントは書き分けた文字列のままノートを開こうとして失敗する。
	if [ "${escaped}" = 1 ]; then
		escape_note
		echo
	fi
	printf '%s\n' "${items[@]}"
}

case "${1-}" in
config) cmd_config ;;
issue) cmd_issue ;;
prompt) cmd_prompt ;;
*)
	echo "usage: $(basename "$0") <config|issue|prompt>" >&2
	exit 2
	;;
esac
