#!/usr/bin/env bash
# Issue の担当者を確かめ、空なら自分を割り当てて、読み直す（references/assignee.md）。
#
# 割り当てるだけでは排他にならない（GitHub は担当者を複数付けられる）ので、割り当てた後に読み直し、自分以外も付いていたら止まる。
# 取得の失敗を「担当者なし」として扱わない。空の担当者の一覧と区別できないからである。
#
# なぜスクリプトにするか: 手順はコマンド置換と複合コマンドを含み、worktree に入った後はエージェントの実行環境が拒否することがある。
# `bash <このファイルの絶対パス> ...` の 1 回の呼び出しにすれば、その形にならない。
#
# 使い方:
#   bash assignee.sh <owner>/<repo> <番号> [--ack <login>]...
#
# --ack は、利用者が「付いていても続ける」と選んだ担当者の login である。終了コード 2 で示した login を渡して、最初から実行し直す。
#
# 終了コード: 0 = 着手してよい / 1 = 判定不能 / 2 = 割り当てる前に自分以外が付いていた / 3 = 割り当てた後に自分以外も付いていた /
# 64 = 引数の誤り（2 と 3 を判定の結果に使うので、ほかの同梱のスクリプトと違う値にする）。それぞれの扱いは references/assignee.md で定義する。
set -uo pipefail

usage() {
	echo "使い方: bash assignee.sh <owner>/<repo> <番号> [--ack <login>]..." >&2
	exit 64
}

[ "$#" -ge 2 ] || usage
repo=$1
number=$2
shift 2
[[ "$repo" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || usage
[[ "$number" =~ ^[1-9][0-9]*$ ]] || usage
acked=()
while [ "$#" -gt 0 ]; do
	case "$1" in
	--ack)
		[ "$#" -ge 2 ] && [ -n "$2" ] || usage
		acked+=("$2")
		shift 2
		;;
	*) usage ;;
	esac
done

me=$(gh api user --jq .login </dev/null) || me=''
if [ -z "$me" ]; then
	echo "判定不能: 自分の login を取得できない（ユーザーでないトークンの可能性）" >&2
	exit 1
fi

# me と ack した login を除いた担当者を、カンマ区切りで返す（行ごとの完全一致で比べる）
others_of() {
	local login a skip out=()
	while IFS= read -r login; do
		[ -n "$login" ] && [ "$login" != "$me" ] || continue
		skip=0
		for a in ${acked[@]+"${acked[@]}"}; do
			[ "$login" = "$a" ] && skip=1
		done
		[ "$skip" = 1 ] || out+=("$login")
	done <<<"$1"
	(
		IFS=,
		printf '%s' "${out[*]}"
	)
}

has_me() {
	printf '%s\n' "$1" | grep -qxF -- "$me"
}

read_assignees() {
	gh issue view "$number" --repo "$repo" --json assignees --jq '.assignees[].login' </dev/null
}

# 1. 担当者を確かめる
assignees=$(read_assignees) || {
	echo "判定不能: 担当者を取得できない" >&2
	exit 1
}
others=$(others_of "$assignees")
if [ -n "$others" ]; then
	echo "others=$others"
	echo "自分以外の担当者が付いている: $others（割り当てていない）" >&2
	exit 2
fi

# 2. 自分が付いていなければ割り当てる（付いていれば送らない）
if ! has_me "$assignees"; then
	gh issue edit "$number" --repo "$repo" --add-assignee @me </dev/null >/dev/null || {
		echo "判定不能: 担当者に自分を割り当てられない" >&2
		exit 1
	}
fi

# 3. 読み直す（gh issue edit の終了コードが 0 でも、割り当てが成立したとは限らない）
assignees=$(read_assignees) || {
	echo "判定不能: 担当者を読み直せない" >&2
	exit 1
}
if ! has_me "$assignees"; then
	echo "判定不能: 割り当てが成立していない（権限が足りないなど）" >&2
	exit 1
fi
others=$(others_of "$assignees")
if [ -n "$others" ]; then
	echo "others=$others"
	echo "割り当てた後に、自分以外も付いていた: $others（自分を外すかを利用者に確認する）" >&2
	exit 3
fi
echo "assignee=$me"
