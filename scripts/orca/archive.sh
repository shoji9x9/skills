#!/usr/bin/env bash
# Orca がワークスペースを削除する前に、そのワークスペースで実行する（orca.yaml の scripts.archive）。
# 消す条件と、失敗したときの扱いは docs/orca-workspace.md にある。
# Orca は、このスクリプトが失敗するとワークスペースを削除しない。
set -euo pipefail

# jq は mise が入れないので、無ければ PR の一覧を読めない。何も消さずに止める。
if ! command -v jq >/dev/null; then
	echo "エラー: jq が無いので、PR が merge 済みかを判定できない。jq を入れてから、もう一度削除する" >&2
	exit 1
fi

cd "${ORCA_WORKTREE_PATH:-$PWD}"

# primary checkout の .worktreeinclude で運んだファイルは git が無視するので、git worktree remove は変更があっても消す。
# ワークスペースのファイルが primary checkout のファイルと違うか、ワークスペースにだけあれば、変更を失わないように削除を止める。
# ワークスペースに無いファイルは、削除しても何も失わないので止めない（.worktreeinclude を足す前に作ったワークスペースなど）。
# primary checkout は Orca に登録したフォルダ（ORCA_ROOT_PATH）である。無ければ git の main worktree を使う。
primary="${ORCA_ROOT_PATH:-}"
if [ -z "$primary" ]; then
	primary="$(git worktree list --porcelain | sed -n '1s/^worktree //p')"
fi
check_included_files() {
	if [ -z "$primary" ] || [ ! -f "$primary/.worktreeinclude" ] || [ "$primary" = "$(git rev-parse --show-toplevel)" ]; then
		return 0
	fi
	local path changed=""
	while IFS= read -r path || [ -n "$path" ]; do
		# CRLF で保存した一覧では行末に \r が残り、そのままではワークスペースのファイルに一致せず、変更を見逃す。
		path="${path%$'\r'}"
		case "$path" in "" | "#"*) continue ;; esac
		if [ -e "$path" ] && ! cmp -s "$path" "$primary/$path"; then
			changed="$changed $path"
		fi
	done <"$primary/.worktreeinclude"
	if [ -n "$changed" ]; then
		echo "エラー: 次のファイルが primary checkout（$primary）と違うので、ワークスペースを削除しない。残すなら primary checkout へコピーし、要らなければ消してから削除する:$changed" >&2
		exit 1
	fi
}

# commit していない変更（untracked のファイルを含む）は、ワークスペースと一緒に失われるので、ワークスペースの削除を止める。
check_clean() {
	local dirty
	dirty="$(git status --porcelain)"
	if [ -n "$dirty" ]; then
		echo "エラー: commit していない変更があるので、ワークスペースを削除しない。残すなら commit し、要らなければ消してから、もう一度削除する" >&2
		printf '%s\n' "$dirty" >&2
		exit 1
	fi
}
# ブランチを残すときも Orca はワークスペースを削除するので、ブランチを消すかに関わらず、失われる変更が無いかを確かめる。
# 確かめた後にエージェントが変えることがあるので、ブランチを消す直前か、ブランチを残して終わる直前に確かめる。
check_nothing_lost() {
	check_included_files
	check_clean
}
# ブランチを残して 0 で終わる。
keep() {
	check_nothing_lost
	echo "$1"
	exit 0
}

branch="$(git branch --show-current)"

case "$branch" in
feature/*) ;;
*)
	keep "ブランチ ${branch:-（detached HEAD）} は feature/ で始まらないので、ブランチを消さない"
	;;
esac

rc=0
prs="$(gh pr list --head "$branch" --state all --json number,state,headRefName,baseRefName,isCrossRepository)" || rc=$?
if [ "$rc" != 0 ]; then
	echo "エラー: $branch の PR を取得できないので、merge 済みかを判定できない" >&2
	exit 1
fi
# jq は空の入力でもエラーにせず何も出さないので、空の出力や配列でない出力を「PR が無い」と判定してしまう。先に配列かを確かめる。
if ! printf '%s' "$prs" | jq -e 'type == "array"' >/dev/null 2>&1; then
	echo "エラー: $branch の PR の一覧を読めないので、merge 済みかを判定できない: ${prs:-（空の出力）}" >&2
	exit 1
fi
# --head は fork の同じ名前のブランチにも一致するので、このリポジトリのブランチの PR だけを見る。open の PR があれば、まだ使うブランチである。
merged="$(printf '%s' "$prs" | jq -r --arg b "$branch" '[.[] | select(.headRefName == $b and .isCrossRepository == false)]
	| if any(.state == "OPEN") then empty else first(.[] | select(.state == "MERGED") | "\(.number) \(.baseRefName)") end')"
if [ -z "$merged" ]; then
	keep "$branch には merge 済みの PR が無いか、open の PR があるので、ブランチを残す"
fi
read -r pr_number base <<<"$merged"

# 確かめる commit を先に決める。確かめた後に commit されると、ブランチを消すときの update-ref が拒否する。
head="$(git rev-parse HEAD)"

rc=0
git fetch --quiet origin "+refs/heads/$base:refs/remotes/origin/$base" || rc=$?
if [ "$rc" != 0 ]; then
	echo "エラー: origin の $base を取得できないので、$branch が取り込まれたかを判定できない" >&2
	exit 1
fi
# merge の後に commit を足していれば、その commit は PR に入っていないので消さない。
# squash merge と rebase merge では HEAD が base の祖先にならないので、ブランチを残す（このリポジトリの PR は merge commit で取り込む）。
rc=0
git merge-base --is-ancestor "$head" "refs/remotes/origin/$base" || rc=$?
if [ "$rc" = 1 ]; then
	keep "$branch に origin/$base へ取り込まれていない commit があるので、ブランチを残す"
elif [ "$rc" != 0 ]; then
	echo "エラー: $branch が origin/$base に取り込まれたかを判定できない" >&2
	exit 1
fi

# 同じブランチを別の worktree も checkout していれば（git worktree add --force など）、その worktree が使っているので消さない。
# update-ref -d は、ほかの worktree が checkout しているかを確かめずに参照を消すので、先に数える。remote も残す。
if ! worktrees="$(git worktree list --porcelain)"; then
	echo "エラー: worktree の一覧を取得できないので、$branch をほかの worktree が使っているかを判定できない" >&2
	exit 1
fi
users="$(printf '%s\n' "$worktrees" | grep -cFx "branch refs/heads/$branch" || true)"
if [ "$users" != 1 ]; then
	keep "ブランチ $branch はほかの worktree も checkout しているので、local と remote のブランチを残す"
fi

# remote のブランチを local より先に消す。local を消した後に remote の削除が失敗すると、再実行では feature/ のブランチが無いので remote を消せない。
check_nothing_lost
rc=0
remote_line="$(git ls-remote --exit-code --heads origin "refs/heads/$branch")" || rc=$?
if [ "$rc" != 0 ] && [ "$rc" != 2 ]; then
	echo "エラー: remote のブランチ $branch があるかを確かめられない" >&2
	exit 1
fi
remote_sha="${remote_line%%[[:space:]]*}"

if [ "$rc" = 2 ]; then
	echo "remote のブランチ $branch は既に無い"
elif [ "$remote_sha" != "$head" ]; then
	# 別の場所から push した commit は、取り込まれたかを確かめていないので消さない。
	echo "remote のブランチ $branch は local と違う commit を指すので、remote のブランチを残す"
else
	# 確かめた後に push されていれば、--force-with-lease が削除を拒否する。
	git push --quiet --force-with-lease="refs/heads/$branch:$head" origin --delete "$branch"
	echo "remote のブランチ $branch を消した"
fi

# checkout しているブランチは消せないので、確かめた commit で detached HEAD にしてから消す。
# 確かめた後にエージェントが commit していれば、ブランチが確かめた commit を指さないので、update-ref が削除を拒否して失敗する。
git checkout --quiet --detach "$head"
git update-ref -d "refs/heads/$branch" "$head"
echo "local のブランチ $branch を消した（PR #$pr_number は merge 済み）"
