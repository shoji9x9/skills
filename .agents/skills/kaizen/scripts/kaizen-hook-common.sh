#!/usr/bin/env bash
# kaizen hook 共通ライブラリ（source して使う。単体では何もしない）
#
# 提供するもの:
#   - Hook の stdin JSON から文字列フィールドを取り出す（jq/python3 に依存しない）
#   - Claude Code 用の登録を GitHub Copilot CLI が呼んだかを判定する
#   - session id を制御ファイル名に使える key へ正規化する
#   - `.kaizen/` を解決するプロジェクトルートを決める（worktree 対応）
#   - リポジトリの全作業ツリーの `.kaizen/` を列挙し、制御ファイルをそこから探す
#   - センチネル / checkpoint / 抽出完了マーカーのパス組み立てと、名前からの復号
#   - kaizen の設定（`.config/skills/shoji9x9/kaizen.jsonc` ほか）から値を読む
#   - 暦日を 1970-01-01 からの日数へ変換する（保持期間・忘却の閾値判定で使う）
#   - 学びのノートの frontmatter の欄を読む（参照の注入・忘却・週次の報告・KEDB 照合が使う）
#
# 制御ファイルは **session 単位**にする。agent 単位のままだと、同じプロジェクトで
# 同じ agent のセッションを 2 つ動かしたときに、片方の抽出完了が他方の未抽出シグナルを
# 消し、checkpoint も上書きし合う。
#
# 呼び出し側はこのファイルを読めなくても動く必要がある（配布物の欠落・部分展開）。
# 各スクリプトは `declare -f` で関数の有無を確かめ、無ければ以前の agent 単位（key が空）で動く。
# これは session 単位にする前の振る舞いなので、機能が減るだけで、誤った結果にはならない。

# JSON の文字列フィールドを取り出す。$1 = JSON 文字列、$2.. = 候補キー名（先に一致した方）。
# 値が無い・`null`・非文字列なら空を返す（戻り値は常に 0。呼び出し側は空判定で分岐する）。
#
# jq / python3 を起動しないのは、Stop フックがターンの終わりごとに実行される hot path であり、
# ここで取るのは session id / cwd / transcript path という単純な文字列に限られるためである。
# JSON 文字列としてのエスケープだけを復号する（POSIX のパスと UUID はそのまま通る）。
kaizen_json_string_field() {
	local json="${1:-}" name value
	shift || true
	for name in "$@"; do
		# `"<name>" : "<値>"` の値部分を取る。値は「エスケープでない文字」か「`\` + 任意 1 文字」の
		# 連なりとして表し、`\"` で早期に閉じないようにする。
		if [[ "${json}" =~ \"${name}\"[[:space:]]*:[[:space:]]*\"(([^\"\\]|\\.)*)\" ]]; then
			value=${BASH_REMATCH[1]}
			# JSON エスケープの復号。パス・id に現れ得るものだけを対象にする。
			value=${value//\\\"/\"}
			value=${value//\\\//\/}
			value=${value//\\\\/\\}
			printf '%s' "${value}"
			return 0
		fi
	done
	printf ''
	return 0
}

# Hook JSON から session id / transcript path / cwd を取り出し、**3 行**（この順。無い値は空行）で返す。
#
# jq があれば**トップレベルのキーだけ**を見る jq を使う。組み込み照合（kaizen_json_string_field）は
# 生の JSON で最初に一致したものを採るので、同じ名前のキーが入れ子に**先に**現れるペイロード
# （例: `{"tool_input":{"cwd":...},"cwd":...}`）では、入れ子の側の値を拾う（実測）。
# 取り違えた session id は、Stop フックとコミット前のチェックで別の key を指し、解消できないセンチネルを作る。
# なお JSON 文字列の中身（アシスタントの発話・コマンド文字列）では `"` が `\"` にエスケープされるので、
# 組み込みの照合でも値を取り違えない（実測で確かめた）。問題になるのは、実在する入れ子のキーだけである。
# jq が無い環境では、組み込みの照合だけで動く（jq が無ければ、候補ゼロでの自動通過も元から使えない）。
#
# 区切りに**タブを使わない**。bash の IFS ではタブは空白扱いで連続する区切りが 1 つに畳まれ、
# 空の中間フィールドが消えて後続の値がずれる（実測）。行区切りなら空行がそのまま残る。
kaizen_hook_fields() { # $1: Hook の JSON
	local json="${1:-}" out
	if command -v jq >/dev/null 2>&1; then
		if out=$(printf '%s' "${json}" | jq -r '
			[(.session_id // .sessionId // ""),
			 (.transcript_path // .transcriptPath // ""),
			 (.cwd // "")]
			| map(if type == "string" then (. | gsub("[\r\n]"; " ")) else "" end) | .[]
		' 2>/dev/null); then
			printf '%s\n' "${out}"
			return 0
		fi
	fi
	printf '%s\n%s\n%s\n' \
		"$(kaizen_json_string_field "${json}" session_id sessionId)" \
		"$(kaizen_json_string_field "${json}" transcript_path transcriptPath)" \
		"$(kaizen_json_string_field "${json}" cwd)"
}

# Claude Code 用の登録（`.claude/settings.json`。引数なし）から、GitHub Copilot CLI が呼んだかを判定する。
# 0 = Copilot と判定した / 1 = それ以外（判定できないときも 1）。$1 = Hook の JSON。
#
# Copilot CLI は、`.github/hooks/*.json` に加えて `.claude/settings.json` の Hook も読み、実行する。
# 出典は https://docs.github.com/en/copilot/reference/hooks-configuration の
# 「`.claude/settings.json` and `.claude/settings.local.json` ... are also read」である。
# `.claude/settings.json` の Hook だけを止める設定は無い（`disableAllHooks` はすべての Hook を止める）。
# kaizen は Copilot 用の処理を `.github/hooks/` の登録（`-copilot` 付き）に置くので、
# 引数なしの登録が Copilot から呼ばれたら、呼び出し側は何もせずに exit 0 で終える。
#
# 判定は 3 つの条件がすべて成り立つときだけ 0 にする。
#   - 入力の最上位に `timestamp` がある。Copilot はイベント名の書き方（camelCase・PascalCase）に関わらず入れる
#     （上の出典）。Claude Code の入力の共通の項目には無い（https://code.claude.com/docs/en/hooks）。
#   - 入力の最上位に `hook_event_name` がある。Copilot は、設定に PascalCase のイベント名（`.claude/settings.json` の形）で
#     書いた登録にだけ入れ、camelCase のイベント名（`.github/hooks/` の形）で書いた登録には入れない。
#     出典は https://docs.github.com/en/copilot/reference/hooks-reference で、Copilot CLI 1.0.105 で両方の入力を記録して確かめた。
#     この条件で、同じスクリプトを `.github/hooks/` にも登録したとき、そちらの呼び出しまで飛ばすことを防ぐ。
#   - 環境変数 COPILOT_CLI が空でない。Copilot CLI 1.0.105 が Hook のプロセスに COPILOT_CLI=1 を渡すことを実測した。
#     Copilot の出典には、Hook に渡す環境変数の記載が無い。
#     CLAUDE_PROJECT_DIR は使えない。同じ実測で、Copilot も Hook に CLAUDE_PROJECT_DIR（COPILOT_PROJECT_DIR と同じ値）を渡していた。
# 入力の条件と環境変数の条件の片方だけで判定しないのは、見誤ったときの害が向きで違うからである。Claude Code を Copilot と見誤ると、
# コミット前のチェックが何もせずに通し、誤りが外から見えない。Copilot のシェルから Claude Code を起動すると
# COPILOT_CLI を引き継ぎうるが、Claude Code の入力には `timestamp` が無いので、この関数は 1 を返す。
# 逆に Copilot を見誤った場合は、引数なしの処理がそのまま実行されるだけで、警告が拒否として扱われるなどの形で表に出る。
#
# 最上位のキーかどうかは、JSON として読んで確かめる。jq があれば jq で、無ければ python3 で読む。
# どちらも無いときと、JSON として読めないときは、判定できないので 1 を返す（引数なしの処理をそのまま続ける）。
# 生の文字列を探す形にしないのは、入れ子のキーや不正な入力を Copilot と判定し、チェックを省くからである。
kaizen_payload_is_copilot_claude_settings() { # $1: Hook の JSON
	local json="${1:-}"
	[ -n "${COPILOT_CLI:-}" ] || return 1
	[ -n "${json}" ] || return 1
	if command -v jq >/dev/null 2>&1; then
		# jq は読めない入力で 2 や 5 を返すので、0 か 1 にそろえる。
		printf '%s' "${json}" | jq -e 'type == "object" and has("timestamp") and has("hook_event_name")' >/dev/null 2>&1 || return 1
		return 0
	fi
	if command -v python3 >/dev/null 2>&1; then
		printf '%s' "${json}" | python3 -c '
import json, sys
try:
    d = json.load(sys.stdin)
except Exception:
    sys.exit(1)
sys.exit(0 if isinstance(d, dict) and "timestamp" in d and "hook_event_name" in d else 1)
' >/dev/null 2>&1 || return 1
		return 0
	fi
	return 1
}

# session id を制御ファイル名に使える key へ正規化する。空入力は空 key（＝従来の agent 単位）。
#
# key は `.pending-extract<suffix>.<key>` のように `.` 区切りで名前へ埋め込むため、`.` は
# 許可しない（許すと suffix と key の境界が読めなくなる）。UUID 形式の session id は
# そのまま通る。それ以外は、許可しない文字を `_` に置き換えたうえで**原文のチェックサム**を付ける。
# 置き換えるだけだと、別の session id が同じ key になり、直そうとしている奪い合いに戻る。
kaizen_session_key() {
	local raw="${1:-}" safe sum
	[ -n "${raw}" ] || {
		printf ''
		return 0
	}
	if [[ "${raw}" =~ ^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$ ]]; then
		printf '%s' "${raw}"
		return 0
	fi
	safe=${raw//[^A-Za-z0-9_-]/_}
	safe=${safe:0:32}
	sum=$(printf '%s' "${raw}" | cksum 2>/dev/null | {
		read -r first _ 2>/dev/null || true
		printf '%s' "${first:-}"
	}) || sum=""
	# 先頭が `_`（許可しない文字を置き換えたもの）になっても名前として成り立つように、`s` を前に付ける。
	printf 's%s-%s' "${safe}" "${sum:-0}"
}

# $1 のディレクトリを含む git の作業ツリー root を返す（worktree ならその worktree のパス）。
kaizen_git_toplevel() {
	local dir="${1:-}"
	[ -n "${dir}" ] && [ -d "${dir}" ] || return 1
	git -C "${dir}" rev-parse --show-toplevel 2>/dev/null
}

# $1 のリポジトリの共有 git ディレクトリを絶対パスで返す。worktree は本体と同じ値になるため、
# 「同じリポジトリか」の判定に使える（--show-toplevel は worktree ごとに違うので使えない）。
kaizen_git_common_dir() {
	local dir="${1:-}" common
	[ -n "${dir}" ] && [ -d "${dir}" ] || return 1
	common=$(git -C "${dir}" rev-parse --git-common-dir 2>/dev/null) || return 1
	[ -n "${common}" ] || return 1
	(cd "${dir}" 2>/dev/null && cd "${common}" 2>/dev/null && pwd) || return 1
}

# `.kaizen/` を置くプロジェクトルートを決める。$1 = Hook payload の `cwd`（任意）。
#
# **コミットが実行される作業ツリーを優先する**。`$CLAUDE_PROJECT_DIR` を最優先にすると、
# セッションの起点がリポジトリ本体で作業が git worktree の場合に、コミット前のチェックが見る `.kaizen/` と
# 抽出したセッションが書く `.kaizen/` が別ディレクトリになる。
# ただし、作業ツリーなら何でもよいわけではない。ネストした別のリポジトリ（vendor の下など）へ
# cd した状態でフックが起動したときにそこへ書かないよう、**`$CLAUDE_PROJECT_DIR` と同じ
# リポジトリ（本体か、その worktree）であること**を共有 git ディレクトリの一致で確かめる。
# 同じと確かめられない場合や git の外なら、これまでどおり `$CLAUDE_PROJECT_DIR` を使い、それも無ければ cwd を使う。
kaizen_resolve_project_root() {
	local payload_cwd="${1:-}" base="${CLAUDE_PROJECT_DIR:-}" cand_dir cand base_common cand_common
	base_common=""
	if [ -n "${base}" ]; then
		base_common=$(kaizen_git_common_dir "${base}") || base_common=""
	fi
	for cand_dir in "${payload_cwd}" "$(pwd)"; do
		[ -n "${cand_dir}" ] || continue
		cand=$(kaizen_git_toplevel "${cand_dir}") || continue
		[ -n "${cand}" ] || continue
		if [ -z "${base}" ]; then
			printf '%s' "${cand}"
			return 0
		fi
		cand_common=$(kaizen_git_common_dir "${cand}") || cand_common=""
		if [ -n "${base_common}" ] && [ "${base_common}" = "${cand_common}" ]; then
			printf '%s' "${cand}"
			return 0
		fi
	done
	if [ -n "${base}" ]; then
		printf '%s' "${base}"
		return 0
	fi
	pwd
}

# --- `.kaizen` の下への書き込みと削除 ----------------------------------------------
# `.kaizen` とその下のファイルの名前はリポジトリの中身で決まるので、commit された symlink でありうる。
# `>`・`mkdir -p`・`mv` の移動先は symlink の先をたどり、親のディレクトリが symlink なら `rm -f` もその先に届く。
# そのため、リポジトリの外のファイルを書き換えたり消したりする。
# `.kaizen` の下に書く・消す・作る・移すときは、次の関数を通す。symlink かの判定は kaizen_path_is_safe の 1 か所で行う。
# 共通ライブラリを読めないスクリプトは、同じ名前の簡略な代わり（`.kaizen` そのものと直下だけを安全とする）を自分で定義する。

# パスをたどっても symlink を通らないか。通るなら 1 を返す。
# パスの文字を上へたどって symlink を探すと、`..` や入れ子の `.kaizen`（`.kaizen/linked/.kaizen/x`）のような書き方の数だけ
# 抜けができる。そこで、ディレクトリの実体のパス（`pwd -P`）を比べる。判定は次のとおりである。
#   - パス自身が symlink なら 1。`..` を含むパスも 1（書き方を絞り、判定を読みやすく保つ）。
#   - パスに `.kaizen` が無ければ、親が symlink かだけを見る。
#   - パスの一番外側の `.kaizen` が symlink なら 1。
#   - 親（無ければ、在る一番近い祖先）の実体が、一番外側の `.kaizen` の実体の下に無ければ 1。
# `.kaizen` より上はリポジトリの中身で決まらない（`/tmp` が symlink の環境もある）ので見ない。
kaizen_path_is_safe() { # $1: パス
	local p="${1:-}" root rest anc phys_root phys_anc
	[ -n "${p}" ] || return 1
	case "/${p}/" in
	*/../*) return 1 ;;
	esac
	while [ "${p}" != "/" ] && [ "${p%/}" != "${p}" ]; do
		p=${p%/}
	done
	[ ! -L "${p}" ] || return 1
	case "/${p}/" in
	*/.kaizen/*) ;;
	*)
		[ ! -L "$(dirname -- "${p}")" ]
		return
		;;
	esac
	# 一番外側の `.kaizen` のパス。`.kaizen` で始まる相対パスなら `.kaizen`、それ以外は最初の `/.kaizen` までにする。
	case "${p}" in
	.kaizen | .kaizen/*) root=.kaizen ;;
	*)
		# 名前の一部に `.kaizen` を含むだけの要素（`.kaizenfoo`）で切らないよう、`/.kaizen/` の区切りで探す。
		rest="${p}/"
		rest=${rest#*/.kaizen/}
		root="${p}/"
		root=${root%"${rest}"}
		root=${root%/}
		;;
	esac
	[ ! -L "${root}" ] || return 1
	[ "${p}" != "${root}" ] || return 0
	# `.kaizen` がまだ無ければ、その下にたどる symlink も無い（作るのは呼び出し側で、作る前に root を確かめている）。
	[ -d "${root}" ] || return 0
	phys_root=$(cd -- "${root}" 2>/dev/null && pwd -P) || return 1
	anc=$(dirname -- "${p}")
	while [ ! -d "${anc}" ]; do
		anc=$(dirname -- "${anc}")
	done
	phys_anc=$(cd -- "${anc}" 2>/dev/null && pwd -P) || return 1
	case "${phys_anc}/" in
	"${phys_root}/"*) return 0 ;;
	esac
	return 1
}

# 書かない・消さない理由を stderr に 1 行出す。$1 = パス、$2 = しないこと（「書かない」など）。
kaizen_report_unsafe_path() {
	echo "kaizen: $1 か、その上の .kaizen までのディレクトリが symlink か、パスが .. を含むので、$2" >&2
}

# ファイルを消す。リンクそのものを消すのは安全なので、パス自身が symlink でも消し、親から `.kaizen` までだけを確かめる。
# 消さなかったものがあれば 1 を返す。
kaizen_safe_rm() { # $@: 消すパス
	local p rc=0
	for p in "$@"; do
		if ! kaizen_path_is_safe "$(dirname -- "${p}")"; then
			kaizen_report_unsafe_path "${p}" "消さない"
			rc=1
			continue
		fi
		rm -f -- "${p}" || rc=1
	done
	return "${rc}"
}

# stdin の内容をパスに書く（上書き）。書かないときは stdin を読み捨てて 1 を返す（書き手を SIGPIPE で止めない）。
kaizen_safe_write() { # $1: パス
	if ! kaizen_path_is_safe "$1"; then
		kaizen_report_unsafe_path "$1" "書かない"
		cat >/dev/null
		return 1
	fi
	cat >"$1"
}

# ディレクトリを作る（`mkdir -p`）。作らないときは 1 を返す。
kaizen_safe_mkdir() { # $1: ディレクトリ
	if ! kaizen_path_is_safe "$1"; then
		kaizen_report_unsafe_path "$1" "作らない"
		return 1
	fi
	mkdir -p -- "$1"
}

# ファイルを移す。移動先のパスがディレクトリへの symlink だと、`mv` はその中へ移すので、移動先も確かめる。
# 移さないときは 1 を返す。$1 = 移すファイル、$2 = 移動先のファイルのパス（ディレクトリではなく）。
kaizen_safe_mv() {
	if ! kaizen_path_is_safe "$2"; then
		kaizen_report_unsafe_path "$2" "移さない"
		return 1
	fi
	mv -f -- "$1" "$2"
}

# このリポジトリの**全作業ツリー**（本体＋git worktree）の `.kaizen` ディレクトリを、
# $1 のツリーを先頭にして絶対パスで 1 行ずつ返す。
#
# 制御ファイル（センチネル / checkpoint / 抽出完了マーカー）の置き場は、**作業ディレクトリで決まる**。
# そのため、センチネルを立てたツリーと `git commit` を実行するツリーが分かれると、
# コミット前のチェックは自分のツリーの `.kaizen/` しか見ず、**worktree の commit がチェックなしに通る**。
# これは出力にも終了コードにも現れないので、「未抽出の学びが無い」と「センチネルが別のツリーに
# ある」を区別できない。
#
# 置き場そのものを 1 箇所へ移すと、既存インストールの制御ファイルが迷子になる（移行の途中で
# 両方が有効になり、片方が見えないまま素通りする）。**置き場は変えず、探索と解消をリポジトリ
# 全体へ広げる**。`git worktree list --porcelain` は本体と全 worktree を返す。
#
# git を起動できない場合や worktree を列挙できない場合は、自分のツリーだけを返す（機能を減らして動く。
# すべての作業ツリーを探すようにする前の振る舞いに戻るだけである）。
#
# **列挙は `-z`（NUL 区切り）で読む。** POSIX ではパスに改行を含められ、行区切りの
# `--porcelain` ではパスが複数行に分かれ、先頭の部分しか取れない。その worktree は
# 「存在しないディレクトリ」として扱われ、そこに立ったセンチネルが見えないまま commit が
# チェックなしに通る（実測。git 2.47.3 で改行を含む worktree を作って確かめた）。
# `-z` は `git worktree list -h` に「terminate records with a NUL character」と記載があり、
# 属性ごとに NUL、レコード間は空フィールドで区切られる（実測）。
# `-z` を持たない古い git では列挙が失敗するので、行区切りで読む（機能を減らして動く）。
#
# **返す側も NUL 区切りにする。** 改行を含むパスを取れても、改行区切りで返した時点で
# 消費側が 1 件を 2 行に読み、そのどちらも存在しないディレクトリとして落とす（実測）。
# 呼び出し側は `while IFS= read -r -d '' dir` で読む。
kaizen_worktree_kaizen_dirs() { # $1: 基準のツリー（省略時は cwd）
	local base="${1:-}" base_phys line path seen
	[ -n "${base}" ] || base=$(pwd)
	[ -d "${base}" ] || return 0
	base=$(cd "${base}" 2>/dev/null && pwd) || return 0
	# `git worktree list` は**解決済み（物理）のパス**を返す。base をシンボリックリンク越しに
	# 受け取っていると論理パスとは文字列が一致せず、**同じ `.kaizen/` を 2 回返す**。同一の
	# センチネルが二重に数えられ、案内も他セッションの走査予算も二重に消費される。物理パスでも
	# 突き合わせて弾く。
	base_phys=$(cd "${base}" 2>/dev/null && pwd -P) || base_phys=${base}
	# `.kaizen` が symlink のツリーは返さない（kaizen_path_is_safe）。返すと、呼び出し側の `rm -f` や書き込みが、
	# その先にあるリポジトリの外のファイルに届く。返さないツリーは、チェックが数えないことに気付けるよう、stderr に 1 行出す。
	if kaizen_path_is_safe "${base}/.kaizen"; then
		printf '%s\0' "${base}/.kaizen"
	else
		kaizen_report_unsafe_path "${base}/.kaizen" "このツリーの制御ファイルを扱わない"
	fi
	command -v git >/dev/null 2>&1 || return 0
	emit_worktree_dir() { # $1: `worktree <path>` 形式のレコード
		case "$1" in
		'worktree '*) ;;
		*) return 0 ;;
		esac
		path=${1#worktree }
		[ -n "${path}" ] || return 0
		if [ "${path}" = "${base}" ] || [ "${path}" = "${base_phys}" ]; then
			return 0
		fi
		[ -d "${path}" ] || return 0
		if ! kaizen_path_is_safe "${path}/.kaizen"; then
			kaizen_report_unsafe_path "${path}/.kaizen" "このツリーの制御ファイルを扱わない"
			return 0
		fi
		printf '%s\0' "${path}/.kaizen"
	}
	# **NUL 区切りの出力を変数へ溜めない。** `$( )` は NUL を落とすので、溜めた時点で
	# レコードの区切りが消える（実測: 改行入り worktree が 1 件も取れなくなる）。
	# プロセス置換から直接読む。
	seen=0
	while IFS= read -r -d '' line; do
		case "${line}" in
		'worktree '*) seen=$((seen + 1)) ;;
		esac
		emit_worktree_dir "${line}"
	done < <(git -C "${base}" worktree list --porcelain -z 2>/dev/null)
	# レコードが 1 件も無い＝`-z` を持たない古い git（リポジトリなら本体は必ず 1 件返る）。
	# 改行を含むパスは取りこぼすが、それ以外は従来どおり拾う。
	if [ "${seen}" -eq 0 ]; then
		while IFS= read -r line; do
			emit_worktree_dir "${line}"
		done < <(git -C "${base}" worktree list --porcelain 2>/dev/null || true)
	fi
	unset -f emit_worktree_dir
}

# 制御ファイルをリポジトリの全作業ツリーから探し、最初に見つかった絶対パスを返す。
# 見つからなければ 0 以外を返す（呼び出し側は自分のツリーのパスを使う）。
# $2 は `.kaizen/` を含まない**ファイル名**（例: `.extract-checkpoint.<session key>`）。
kaizen_find_control_file() { # $1: 基準のツリー $2: 制御ファイル名
	local dir name="${2:-}"
	[ -n "${name}" ] || return 1
	while IFS= read -r -d '' dir; do
		[ -e "${dir}/${name}" ] || continue
		printf '%s' "${dir}/${name}"
		return 0
	done < <(kaizen_worktree_kaizen_dirs "${1:-}")
	return 1
}

# 制御ファイルのパス。key が空なら session 単位化より前の agent 単位の名前（後方互換）になる。
kaizen_sentinel_path() { # $1: agent suffix（空 / -codex / -copilot / -agy） $2: session key（空可）
	if [ -n "${2:-}" ]; then
		printf '.kaizen/.pending-extract%s.%s' "${1:-}" "$2"
	else
		printf '.kaizen/.pending-extract%s' "${1:-}"
	fi
}

kaizen_checkpoint_path() { # $1: session key（空可）
	if [ -n "${1:-}" ]; then
		printf '.kaizen/.extract-checkpoint.%s' "$1"
	else
		printf '.kaizen/.extract-checkpoint'
	fi
}

kaizen_done_path() { # $1: session key（空可）
	if [ -n "${1:-}" ]; then
		printf '.kaizen/.extract-done.%s' "$1"
	else
		printf '.kaizen/.extract-done'
	fi
}

# センチネルのファイル名から agent suffix と session key を復号する。
# suffix は `-[a-z0-9-]+` で `.` を含まないため、最初の `.` を境界にできる。
kaizen_sentinel_suffix_of() { # $1: センチネルのパス
	local base=${1##*/} rest
	rest=${base#.pending-extract}
	printf '%s' "${rest%%.*}"
}

kaizen_sentinel_key_of() { # $1: センチネルのパス
	local base=${1##*/} rest
	rest=${base#.pending-extract}
	case "${rest}" in
	*.*) printf '%s' "${rest#*.}" ;;
	*) printf '' ;;
	esac
}

# kaizen の設定を読む。設定は 3 つの層のファイルにあり、同梱の `scripts/skill-config/skill-config.mjs` で読む。
# リポジトリの層は `.config/skills/shoji9x9/kaizen.jsonc`、このリポジトリの自分だけの層は `kaizen.local.jsonc` である。
# 人ごとの層は `${XDG_CONFIG_HOME:-~/.config}/skills/shoji9x9/kaizen.jsonc` である。
# 置き場所と解決の順序は references/config-files.md にある。
#
# 読み方は 3 通りに分かれる。
#   - 旧い置き場所（`.kaizen/config`・`.config/skills/shoji9x9/skills.yml`）か、使わなくなった環境変数
#     （`KAIZEN_PRECOMMIT_DEADLINE_SECONDS`）が残っている: node を使わずに検出し、移行の手順を示して誤りにする。
#     旧い設定を警告なしに無視すると、デフォルトの値で動いてしまうためである。
#   - 設定ファイルが 1 つも無く、値を受け取る環境変数（`KAIZEN_SCHEDULE_*`）も空: node を起動せずに、
#     下の kaizen_config_defaults の値を使う。node の無い環境でもコミット前のチェックを動かすためである。
#   - それ以外: node で 1 回だけ読み、全キーの値と出所を変数に置く。node が無ければ、デフォルトの値で動かずに誤りにする
#     （書いた設定を警告なしに無視しないため）。不正な値（知らないキー・型の誤り・置けない層）も誤りにする。
#
# kaizen_config_load はシェルの変数に結果を置くので、`$( )` の中ではなく、呼び出し側のシェルで先に 1 回呼ぶ。
# 戻り値は 0=読めた / 1=誤り（理由は kaizen_config_error に入れる）。2 回目以降は前の結果を返す。
# パスは相対。呼び出し側は先にプロジェクトルートへ cd している前提（全 kaizen スクリプト共通）。

kaizen_lib_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" 2>/dev/null && pwd -P || true)
kaizen_config_loaded=""
kaizen_config_status=0
kaizen_config_error=""

# node を起動しないときに使う値。スキーマ（config-schemas/kaizen.schema.json）の default と同じにする
# （配布元のテストが一致を確かめる）。default の無いキーは挙げない。
kaizen_config_defaults() {
	printf '%s\n' \
		precommit_deadline_seconds=8 \
		foreign_sentinel_retention_days=7 \
		forget_auto=true \
		forget_after_days=30 \
		forget_max_priority=medium \
		schedule_enabled=false \
		schedule_mode=notify \
		schedule_agent=claude \
		schedule_codex_auth=api-key
}

# 旧い置き場所と、使わなくなった環境変数を挙げる（1 行 1 件）。
kaizen_config_legacy() {
	local root yml
	if [ -e .kaizen/config ]; then
		printf '%s\n' "- .kaizen/config が残っている。KEY=VALUE の各行を .config/skills/shoji9x9/kaizen.jsonc の同じ名前のキーに移す（on と off は true と false に、数は数のまま書く）。移したら .kaizen/config を消す"
	fi
	if [ "${KAIZEN_PRECOMMIT_DEADLINE_SECONDS+set}" = set ]; then
		printf '%s\n' "- 環境変数 KAIZEN_PRECOMMIT_DEADLINE_SECONDS は使わなくなった。値を kaizen.jsonc（全員に同じ値）か kaizen.local.jsonc（このリポジトリの自分だけ）か人ごとの kaizen.jsonc（自分のすべてのリポジトリ）の precommit_deadline_seconds に移し、環境変数を消す"
	fi
	root=$(git rev-parse --show-toplevel 2>/dev/null || pwd)
	yml="${root}/.config/skills/shoji9x9/skills.yml"
	if [ -e "${yml}" ]; then
		printf '%s\n' "- ${yml} が残っている。skills.<スキル名> の節を .config/skills/shoji9x9/<スキル名>.jsonc に、skills.common の節を common.jsonc に移し、skills.yml を消す"
	fi
}

# 在る設定ファイルのパスを挙げる（1 行 1 件）。
kaizen_config_files() {
	local root user_home user_file home_dir f
	root=$(git rev-parse --show-toplevel 2>/dev/null || pwd)
	user_home=${XDG_CONFIG_HOME:-}
	case "${user_home}" in
	/*) ;;
	*)
		# HOME が無いか空なら、読み取りと同じく、ユーザーのデータベースのホームを使う
		home_dir="${HOME:-}"
		[ -n "${home_dir}" ] || home_dir=$(
			unset HOME
			printf '%s' ~
		)
		# ユーザーのデータベースにエントリが無いと ~ が展開されずに残るので、空として扱う
		[ "${home_dir}" != "~" ] || home_dir=""
		user_home="${home_dir:+${home_dir}/}.config"
		;;
	esac
	user_file="${user_home}/skills/shoji9x9/kaizen.jsonc"
	# 人ごとの層を読まない（SHOJI9X9_SKILLS_IGNORE_USER_CONFIG=1）なら、読み取りと同じく人ごとのファイルを数えない
	[ "${SHOJI9X9_SKILLS_IGNORE_USER_CONFIG:-}" = 1 ] && user_file=""
	# 置き場所が絶対パスに決まらなければ、読み取りと同じく人ごとの層を読まない（リポジトリのファイルと同じパスを指しうる）
	case "${user_home}" in
	/*) ;;
	*) user_file="" ;;
	esac
	for f in "${root}/.config/skills/shoji9x9/kaizen.jsonc" \
		"${root}/.config/skills/shoji9x9/kaizen.local.jsonc" \
		"${user_file}"; do
		[ -n "${f}" ] && [ -e "${f}" ] && printf '%s\n' "${f}"
	done
	return 0
}

# 1 つのキーの値と出所を変数に置く。キー名は変数名の一部になるので、英小文字・数字・`_` だけを受け付ける。
kaizen_config_set() { # $1: キー名 $2: 値 $3: 出所
	[[ "$1" =~ ^[a-z_][a-z0-9_]*$ ]] || return 1
	printf -v "kaizen_cfg__$1" '%s' "$2"
	printf -v "kaizen_cfg_src__$1" '%s' "$3"
}

# 読み取りを誤りとして終える。理由は kaizen_config_error に置き、呼び出し側が出力する。
kaizen_config_fail() { # $1: 理由
	# shellcheck disable=SC2034 # 呼び出し側のスクリプトが読む
	kaizen_config_error=$1
	kaizen_config_status=1
	return 1
}

kaizen_config_load() {
	if [ -n "${kaizen_config_loaded}" ]; then
		return "${kaizen_config_status}"
	fi
	kaizen_config_loaded=1
	local legacy files line key value reader out rc node_bin
	legacy=$(kaizen_config_legacy)
	if [ -n "${legacy}" ]; then
		kaizen_config_fail "旧い場所の設定が残っているので止める（kaizen の references/config-files.md「移行」）。"$'\n'"${legacy}"
		return 1
	fi
	# 人ごとの層を読まない指定は、読み取りと同じく 1 だけを受け付ける。設定ファイルが無いときも同じ結果にするため、ここでも確かめる
	if [ "${SHOJI9X9_SKILLS_IGNORE_USER_CONFIG+set}" = set ] && [ "${SHOJI9X9_SKILLS_IGNORE_USER_CONFIG}" != 1 ]; then
		kaizen_config_fail "環境変数 SHOJI9X9_SKILLS_IGNORE_USER_CONFIG は 1 だけを受け付ける（$(printf '%q' "${SHOJI9X9_SKILLS_IGNORE_USER_CONFIG}")）。人ごとの層を読むなら変数を消す"
		return 1
	fi
	files=$(kaizen_config_files)
	if [ -z "${files}" ] && [ -z "${KAIZEN_SCHEDULE_MODE:-}${KAIZEN_SCHEDULE_AGENT:-}${KAIZEN_SCHEDULE_MODEL:-}${KAIZEN_SCHEDULE_EFFORT:-}" ]; then
		while IFS= read -r line; do
			kaizen_config_set "${line%%=*}" "${line#*=}" default
		done <<<"$(kaizen_config_defaults)"
		return 0
	fi
	reader="${kaizen_lib_dir}/skill-config/skill-config.mjs"
	node_bin=$(command -v node || true)
	if [ -z "${node_bin}" ]; then
		kaizen_config_fail "kaizen の設定を読むには node が要るが、見つからない（設定ファイル: $(printf '%s' "${files:-なし。KAIZEN_SCHEDULE_* が設定されている}" | tr '\n' ' ')）。node を入れるか、設定ファイルを外してデフォルトの値で動かす"
		return 1
	fi
	if [ -z "${kaizen_lib_dir}" ] || [ ! -r "${reader}" ]; then
		kaizen_config_fail "同梱の設定の読み取り（scripts/skill-config/skill-config.mjs）を読めない: ${reader}"
		return 1
	fi
	# 1 回の起動で全キーを読む。値は 1 行に収まる（スキーマが改行を含む値を許さない）。
	# 最初の引数に読み取りのパスを置かない。`node -e` では process.argv[1] が最初の引数になり、
	# 読み取りが自分を CLI として起動されたと判定して main を実行してしまう。
	# 出力は「キー<TAB>出所<TAB>値」で、文字列はそのまま、それ以外は JSON にする。
	# 設定の誤りも stdout に出す。stderr を stdout に合わせると、読み取りの注意（SHOJI9X9_SKILLS_IGNORE_USER_CONFIG=1 の
	# note など）が値の行に入り、変数名にできないキーとして誤りになるので、stderr はそのまま呼び出し側へ流す。
	rc=0
	# shellcheck disable=SC2016 # 本文は node に渡す JavaScript で、シェルに展開させない
	out=$("${node_bin}" --input-type=module -e '
const reader = process.argv[2];
const { pathToFileURL } = await import("node:url");
const m = await import(pathToFileURL(reader).href);
try {
  const r = m.loadConfig({ name: "kaizen" });
  for (const [k, v] of Object.entries(r)) {
    const s = typeof v.value === "string" ? v.value : JSON.stringify(v.value);
    process.stdout.write(`${k}\t${v.source}\t${s}\n`);
  }
} catch (e) {
  if (!(e instanceof m.ConfigError)) throw e;
  process.stdout.write(`${e.message}\n`);
  process.exit(1);
}
' -- "kaizen-config" "${reader}" </dev/null) || rc=$?
	if [ "${rc}" -ne 0 ]; then
		kaizen_config_fail "kaizen の設定を読めない（設定ファイル: $(printf '%s' "${files:-なし}" | tr '\n' ' ')）。"$'\n'"${out}"
		return 1
	fi
	while IFS=$'\t' read -r key line value; do
		[ -n "${key}" ] || continue
		kaizen_config_set "${key}" "${value}" "${line}" ||
			{
				kaizen_config_fail "kaizen の設定の読み取りが、変数名にできないキーを返した: ${key}"
				return 1
			}
	done <<<"${out}"
	return 0
}

# キーの値を出力する。0=値がある / 1=値もデフォルトも無い / 2=設定の誤り（理由は kaizen_config_error）。
# 先に呼び出し側のシェルで kaizen_config_load を呼んでおく（`$( )` の中で初めて呼ぶと、node を毎回起動する）。
kaizen_config_value() { # $1: キー名
	kaizen_config_load || return 2
	local var="kaizen_cfg__$1"
	[ "${!var+set}" = set ] || return 1
	printf '%s' "${!var}"
}

# キーの値の出所（default・repo・local・user・env）を出力する。値が無ければ 1。
kaizen_config_source() { # $1: キー名
	kaizen_config_load || return 2
	local var="kaizen_cfg_src__$1"
	[ "${!var+set}" = set ] || return 1
	printf '%s' "${!var}"
}

# 民生暦 (y, m, d) を 1970-01-01 からの日数へ変換する（Howard Hinnant の days_from_civil）。
# `date -d` / `date -j -f` は GNU と BSD で意味が違うため、算術だけで求めて実装差を持ち込まない。
# 引数は 10 進の整数（呼び出し側が `10#` で先頭 0 を潰してから渡す）。
kaizen_days_from_civil() { # $1: 年 $2: 月 $3: 日
	local y=$1 m=$2 d=$3 era yoe doy doe
	y=$((y - (m <= 2 ? 1 : 0)))
	era=$(((y >= 0 ? y : y - 399) / 400))
	yoe=$((y - era * 400))
	doy=$(((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5 + d - 1))
	doe=$((yoe * 365 + yoe / 4 - yoe / 100 + doy))
	printf '%s' $((era * 146097 + doe - 719468))
}

# `YYYY-MM-DD` を 1970-01-01 からの日数へ変換する。形式が違えば 1 を返す。
# **判定できない日付を「古い」として扱わない。** 忘却も回収も「消える側」の操作なので、
# 読めない日付を古いとして扱うと、まだ新しい学びまで忘れることになる。
kaizen_days_from_date() { # $1: YYYY-MM-DD
	local y mo d
	[[ "${1:-}" =~ ^([0-9]{4})-([0-9]{2})-([0-9]{2})$ ]] || return 1
	# 先頭 0 を 8 進として解釈させない（`08` / `09` は算術エラーになる）。
	y=$((10#${BASH_REMATCH[1]}))
	mo=$((10#${BASH_REMATCH[2]}))
	d=$((10#${BASH_REMATCH[3]}))
	[ "${mo}" -ge 1 ] && [ "${mo}" -le 12 ] || return 1
	# 日はその月の日数まで受け付ける（2 月 31 日のような日付を、3 月の日付として数えない）。
	local month_days=31
	case "${mo}" in
	4 | 6 | 9 | 11) month_days=30 ;;
	2)
		month_days=28
		if [ $((y % 4)) -eq 0 ] && { [ $((y % 100)) -ne 0 ] || [ $((y % 400)) -eq 0 ]; }; then
			month_days=29
		fi
		;;
	esac
	[ "${d}" -ge 1 ] && [ "${d}" -le "${month_days}" ] || return 1
	kaizen_days_from_civil "${y}" "${mo}" "${d}"
}

# 学びのノートの frontmatter（最初の `---` ブロック）から、指定した欄の値を読む。
# 同梱のスクリプト（参照の注入・忘却・週次の報告・KEDB 照合）は、すべてこの関数で読む。読み方をスクリプトごとに持たない。
#
# 読み方は 1 つだけである。キーの直後にコロンを書いた行（`status: pending`）の、コロンより後ろを、前後の空白を落として返す。
# 行末のコメント・引用符・YAML の記号は、値の一部としてそのまま返す。そうした書き方は kaizen-status-check.sh が止めるので、
# 読み方は広げない（広げると、同じノートを読むスクリプトの間で値が食い違う）。
# キーが重なったノートでは最初の値を返す（重なりも kaizen-status-check.sh が止める）。
#
# 出力は、指定したキーの順に 1 行ずつの値である（無い欄は空行）。1 回の awk ですべての欄を読む。
# 呼び出し側は、出力の行が足りないとき（ファイルを読めなかったとき）は、足りない欄を空として扱う。
# `sed ... | head -n 1` は使わない。大きなノートでは head が先に閉じて sed が SIGPIPE で終わり、
# pipefail の下で呼び出し側ごと 141 で終わる（5.7MB のノートで再現した）。
kaizen_frontmatter_values() { # $1: ノート $2...: キー
	local note=$1
	# キーを空白でつなぐ。呼び出し側の IFS（空や `,`）でつなぎ方が変わらないよう、ここで固定する。
	local IFS=' '
	shift
	awk -v keys="$*" '
		BEGIN { n = split(keys, key, " "); left = n; fm = 0 }
		/^---[[:space:]]*$/ {
			fm++
			if (fm == 2) exit
			next
		}
		fm == 1 {
			for (i = 1; i <= n; i++) {
				if (!(i in seen) && index($0, key[i] ":") == 1) {
					value = substr($0, length(key[i]) + 2)
					sub(/^[[:space:]]+/, "", value)
					sub(/[[:space:]]+$/, "", value)
					found[i] = value
					seen[i] = 1
					left--
				}
			}
			# 指定したキーをすべて読んだら、残りの行を読まない（閉じの `---` が無い大きなノートでも、全体を読まずに済む）。
			if (left == 0) exit
		}
		END {
			for (i = 1; i <= n; i++) print found[i]
		}
	' "${note}" 2>/dev/null || true
}

# 「## 食い違い」の節に「- 判断: 判断待ち」の行があれば 0 を返す（references/extract.md「食い違いの確認」）。
# 既存の規約や指示と食い違い、利用者がどちらを残すかを決めていない学びである。
# 注入（kaizen-context-inject.sh）は印を付け、自動の忘却（kaizen-forget.sh --auto）は候補から外す。
# 2 つが別の読み方をすると、印の付く学びが忘れられるか、その逆になるので、読み方をここで 1 つにする。
# 節は見出しの行の完全一致で決め、次の「## 」で閉じる。他の節に同じ字面の行があっても数えない。
# 相手が複数あれば組が繰り返されるので、どれか 1 つが判断待ちなら 0 にする。値は引用符（`）で囲んだ形も受ける。
# コードフェンスの中の行は見出しとも判断の行とも読まない（KAIZEN_AWK_SKIP_FENCES）。提案に学びのフォーマットの例を載せた学びを、判断待ちとして扱わないためである。
# 読めなかったときは、判断待ちではないと読まずに、理由を stderr に出して 0 を返す。読めないことは 2 か所で判定する。
# 1 つ目は awk の前の -f と -r の確認で、awk に任せると gawk がディレクトリを警告だけで読み飛ばし、1 を返すからである。
# 2 つ目は awk の終了コードが 0・1 以外のときで、awk の失敗の理由（stderr）も添える。
# 判断待ちとして扱えば、注入は従わない印を付け、忘却は忘れない。どちらも、読めない学びを利用者が決める前に消さない側である。
# コードフェンスの中の行を読み飛ばす awk の規則。awk のプログラムの先頭に置き、後ろの規則にはフェンスの外の行だけを渡す。
# 後ろの規則では、s が字下げ（3 文字まで）を外した行になる。行末の CR も落とす。
# フェンスは CommonMark に合わせ、開いた行の文字（バッククォートかチルダ）と長さを覚え、同じ文字で同じ長さ以上の行（後ろは空白だけ）でだけ閉じる。
# 4 つのバッククォートで開いたフェンスの中の ``` の行や、``` の中の ~~~ の行で閉じたと読むと、中と外が逆になる。
# 字下げは 3 文字まで受ける。mawk は {n,m} の繰り返しを読めないことがあるので、正規表現の回数指定を使わない。
# バッククォートで始まり、後ろにもバッククォートを含む行（行頭のコードスパン）は、CommonMark ではフェンスを開かない。
# 学びの節を読むスクリプト（判断待ちの判定・kaizen-effectiveness.sh の提案の形）が同じ読み方をするよう、ここで 1 つにする。
# SC2016: awk のプログラムなので、$0 をシェルに展開させない。
# shellcheck disable=SC2016
KAIZEN_AWK_SKIP_FENCES='
		{ sub(/\r$/, "") }
		{
			s = $0; ind = 0
			while (ind < 3 && substr(s, 1, 1) == " ") { s = substr(s, 2); ind++ }
			c = substr(s, 1, 1); n = 0
			if (c == "`" || c == "~") { while (substr(s, n + 1, 1) == c) n++ }
			rest = substr(s, n + 1)
			if (n >= 3) {
				if (!fence && !(c == "`" && index(rest, "`") > 0)) { fence = 1; fch = c; flen = n; next }
				if (fence && c == fch && n >= flen && rest ~ /^[ \t]*$/) { fence = 0; next }
			}
		}
		fence { next }
'

kaizen_has_pending_decision() { # $1: ノート
	local rc=0 err shown
	# メッセージを行ごとに読む側がノートのパスを取れるように、パスの改行を \n と書き分ける（kaizen-context-inject.sh と同じ）。
	shown=${1//$'\n'/\\n}
	if [ ! -f "$1" ] || [ ! -r "$1" ]; then
		echo "kaizen: 食い違いの判断を読めないため、判断待ちとして扱う（通常のファイルとして読めない）: ${shown}" >&2
		return 0
	fi
	# awk は標準出力に何も書かないので、2>&1 で取るのは awk の stderr だけである。
	err=$(awk "${KAIZEN_AWK_SKIP_FENCES}"'
		# 見出しと判断の行も、フェンスと同じく 3 文字までの字下げを外した s で読み、行末の空白はタブも受ける。
		s ~ /^## / { in_sec = (s ~ /^## 食い違い[ \t]*$/); next }
		in_sec && s ~ /^- 判断:[ \t]*`?判断待ち`?[ \t]*$/ { found = 1; exit }
		END { exit found ? 0 : 1 }
	' "$1" 2>&1) || rc=$?
	case "${rc}" in
	0) return 0 ;;
	1) return 1 ;;
	*)
		# メッセージを 1 行に保つため、awk の複数行の stderr の改行を「 / 」に置き換える。
		err=${err//$'\n'/ / }
		echo "kaizen: 食い違いの判断を読めないため、判断待ちとして扱う（awk の終了コード ${rc}: ${err}）: ${shown}" >&2
		return 0
		;;
	esac
}
