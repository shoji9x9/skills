#!/usr/bin/env bash
# Orca がワークスペースを削除する前に、そのワークスペースで実行する（orca.yaml の scripts.archive）。
# 消す条件と、失敗したときの扱いは docs/orca-workspace.md にある。
# Orca は、このスクリプトが失敗するとワークスペースを削除しない。
set -euo pipefail

cd "${ORCA_WORKTREE_PATH:-$PWD}"

# primary checkout の .worktreeinclude で運んだファイルは git が無視するので、git worktree remove は変更があっても消す。
# ワークスペースのファイルが primary checkout のファイルと違うか、ワークスペースにだけあれば、変更を失わないように削除を止める。
# ワークスペースに無いファイルは、削除しても何も失わないので止めない（.worktreeinclude を足す前に作ったワークスペースなど）。
# 確かめた後にエージェントが変えることがあるので、最初とブランチを消す直前の 2 回確かめる。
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
check_included_files

branch="$(git branch --show-current)"

case "$branch" in
feature/*) ;;
*)
	echo "ブランチ ${branch:-（detached HEAD）} は feature/ で始まらないので、ブランチを消さない"
	exit 0
	;;
esac

rc=0
prs="$(gh pr list --head "$branch" --state all --json number,state,headRefName,baseRefName,isCrossRepository)" || rc=$?
if [ "$rc" != 0 ]; then
	echo "エラー: $branch の PR を取得できないので、merge 済みかを判定できない" >&2
	exit 1
fi
# --head は fork の同じ名前のブランチにも一致するので、このリポジトリのブランチの PR だけを見る。open の PR があれば、まだ使うブランチである。
merged="$(printf '%s' "$prs" | jq -r --arg b "$branch" '[.[] | select(.headRefName == $b and .isCrossRepository == false)]
	| if any(.state == "OPEN") then empty else first(.[] | select(.state == "MERGED") | "\(.number) \(.baseRefName)") end')"
if [ -z "$merged" ]; then
	echo "$branch には merge 済みの PR が無いか、open の PR があるので、ブランチを残す"
	exit 0
fi
read -r pr_number base <<<"$merged"

# 確かめる commit を先に決める。確かめた後に commit されると、ブランチを消すときの update-ref が拒否する。
head="$(git rev-parse HEAD)"
dirty="$(git status --porcelain)"
if [ -n "$dirty" ]; then
	echo "エラー: PR #$pr_number は merge 済みだが、commit していない変更があるので、ブランチを消さない" >&2
	printf '%s\n' "$dirty" >&2
	exit 1
fi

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
	echo "$branch に origin/$base へ取り込まれていない commit があるので、ブランチを残す"
	exit 0
elif [ "$rc" != 0 ]; then
	echo "エラー: $branch が origin/$base に取り込まれたかを判定できない" >&2
	exit 1
fi

# remote のブランチを local より先に消す。local を消した後に remote の削除が失敗すると、再実行では feature/ のブランチが無いので remote を消せない。
check_included_files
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
