#!/usr/bin/env bash
# Orca が新しいワークスペースを作った後に、そのワークスペースで実行する（orca.yaml の scripts.setup）。
# 何をするかと、失敗したときの扱いは docs/orca-workspace.md にある。
set -euo pipefail

worktree="${ORCA_WORKTREE_PATH:-$PWD}"
cd "$worktree"

# 新しいパスの worktree は mise の信頼の設定を引き継がない（AGENTS.md「技術スタック」）。
mise trust
mise install
# Orca が実行する bash は、mise を有効にしたシェルとは限らないので、pnpm を mise exec で起動する。
mise exec -- pnpm install --frozen-lockfile

orca_cli="${ORCA_CLI_COMMAND:-orca}"
rc=0
# stderr を JSON に含めると、成功しても警告を出したときに jq が読めないので、stderr は別に受ける。
err_file="$(mktemp)"
trap 'rm -f "$err_file"' EXIT
refs="$("$orca_cli" reference list --worktree "path:$worktree" --json 2>"$err_file")" || rc=$?
if [ "$rc" = 0 ]; then
	url="$(printf '%s' "$refs" | jq -r 'first(.result.references[]? | select(.provider == "github" and .type == "issue") | .url) // empty')" || rc=$?
fi
if [ "$rc" = 0 ]; then
	# ワークスペースを作った時刻（ミリ秒）。無ければ空にし、ブランチを残す。
	created_ms="$(printf '%s' "$refs" | jq -r '.result.worktree.createdAt // empty | numbers | floor')" || rc=$?
fi
if [ "$rc" != 0 ]; then
	echo "警告: ワークスペースに紐付いた Issue を取得できないので、ブランチを残し、内蔵ブラウザのタブを開かない: $(cat "$err_file") $refs" >&2
	exit 0
fi
if [ -z "$url" ]; then
	echo "ワークスペースに GitHub の Issue が紐付いていないので、ブランチを残し、内蔵ブラウザのタブを開かない"
	exit 0
fi

# issue-start が gh issue develop で feature/<番号>-<説明> のブランチを作るので、Orca が作ったブランチは使われずに残る。
# Orca が作ったブランチは、upstream も、origin の同じ名前のブランチも、remote に無い commit も持たない。どれかを持つブランチは、既存のブランチで作業するので残す。
# 既存のローカルのブランチでワークスペースを作ったときも残すため、ブランチの reflog が作った記録の 1 件だけで、その時刻がワークスペースを作った時刻の 5 分前より後のときだけ消す。
branch="$(git branch --show-current)"
created_by_orca=false
if [ -n "$branch" ] && [ -n "$created_ms" ]; then
	reflog="$(git reflog show --date=unix --format=%gd "refs/heads/$branch" --)" || reflog=""
	if [ -n "$reflog" ] && [ "$(printf '%s\n' "$reflog" | wc -l)" -eq 1 ]; then
		branch_created="${reflog##*@\{}"
		branch_created="${branch_created%\}}"
		if [ "$branch_created" -ge $((created_ms / 1000 - 300)) ]; then
			created_by_orca=true
		fi
	fi
fi
if [ -z "$branch" ]; then
	echo "detached HEAD なので、消すブランチは無い"
elif [ "$created_by_orca" != true ]; then
	echo "ブランチ $branch はワークスペースと同時に作られたものと確かめられないので残す"
elif git rev-parse --verify --quiet "$branch@{upstream}" >/dev/null ||
	git rev-parse --verify --quiet "refs/remotes/origin/$branch" >/dev/null ||
	[ "$(git rev-list --count HEAD --not --remotes)" != 0 ]; then
	echo "ブランチ $branch で作業するので残す"
else
	git checkout --quiet --detach
	# 同じ commit で detached HEAD にしたので、-d は消せる。commit を失うブランチなら -d が拒否する。
	git branch -d "$branch"
	echo "Orca が作ったブランチ $branch を消した。issue-start が feature/ のブランチを作る"
fi

rc=0
"$orca_cli" tab create --url "$url" --worktree "path:$worktree" --json >/dev/null || rc=$?
if [ "$rc" != 0 ]; then
	echo "警告: 内蔵ブラウザのタブで Issue を開けなかった: $url" >&2
	exit 0
fi
echo "内蔵ブラウザのタブで Issue を開いた: $url"
