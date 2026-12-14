#!/usr/bin/env bash
# shellcheck disable=SC2016 # GraphQL の式と jq の式の $ は、シェルに展開させない
# Issue の status を In progress にする（references/issue-status.md）。In review・Done などからは戻さない。
#
# なぜスクリプトにするか: 手順は GraphQL の式・コマンド置換・case を含み、worktree に入った後はエージェントの実行環境が拒否することがある。
# `bash <このファイルの絶対パス> ...` の 1 回の呼び出しにすれば、その形にならない。
#
# 使い方:
#   bash issue-status.sh <owner>/<repo> <番号> [--hostname <GitHub Enterprise Server のホスト名>]
#
# 終了コード: 0 = In progress にした（既に In progress を含む）/ 1 = 設定しなかった（理由は stderr の 1 行）/ 2 = 引数の誤り。
# それぞれの扱いは references/issue-status.md で定義する。
set -uo pipefail

usage() {
	echo "使い方: bash issue-status.sh <owner>/<repo> <番号> [--hostname <ホスト名>]" >&2
	exit 2
}

[ "$#" -eq 2 ] || [ "$#" -eq 4 ] || usage
repo=$1
number=$2
[[ "$repo" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || usage
[[ "$number" =~ ^[1-9][0-9]*$ ]] || usage
host=()
if [ "$#" -eq 4 ]; then
	[ "$3" = --hostname ] && [ -n "$4" ] || usage
	# 付けないと github.com に問い合わせるので、GitHub Enterprise Server では 1 の取得が失敗する
	host=(--hostname "$4")
fi
owner=${repo%%/*}
name=${repo#*/}

# 1. In progress の status の ID を、status の一覧を全ページ読んで名前で探す
#    owner と repo は -f で渡す。-F は数字だけの名前を整数に変えるので、必須の文字列（`String!`）の変数で失敗する
target_id=$(gh api graphql ${host[@]+"${host[@]}"} --paginate \
	-f query='query($owner:String!,$repo:String!,$endCursor:String){repository(owner:$owner,name:$repo){planningStatuses(first:100,after:$endCursor){nodes{id name} pageInfo{hasNextPage endCursor}}}}' \
	-f owner="$owner" -f repo="$name" \
	--jq '(.data.repository.planningStatuses.nodes // [])[] | select(.name == "In progress") | .id' \
	</dev/null) || {
		echo "status を設定しなかった: status の API を使えない（planningStatuses が無い GHES・通信の失敗など）" >&2
		exit 1
	}
target_id=${target_id%%$'\n'*}

# 2. Issue の ID・設定できるか・今の status を取得する
#    空の値は "-" にする（タブの区切りが続くと read が欄を詰めるため）
row=$(gh api graphql ${host[@]+"${host[@]}"} \
	-f query='query($owner:String!,$repo:String!,$number:Int!){repository(owner:$owner,name:$repo){issue(number:$number){id viewerCanSetStatus status{name}}}}' \
	-f owner="$owner" -f repo="$name" -F number="$number" \
	--jq '.data.repository.issue as $i | [($i.id // "-"), ($i.viewerCanSetStatus | tostring), ($i.status.name // "-")] | @tsv' \
	</dev/null) || {
		echo "status を設定しなかった: Issue の status を取得できない" >&2
		exit 1
	}
IFS=$'\t' read -r issue_id can_set current <<<"$row"
if [ "$can_set" != true ] || [ -z "$target_id" ]; then
	echo "status を設定しなかった: このリポジトリでは status を使えない（viewerCanSetStatus=$can_set・In progress の status が無い）" >&2
	exit 1
fi

# 3. 今の status で分ける。In progress なら何もしない。In review・Done などから戻さない
#    API に条件付きの更新が無いので、2 の取得と 4 の設定の間に別の処理が status を進めると、4 がそれを戻す
case "$current" in
'In progress')
	echo "status は既に In progress"
	exit 0
	;;
- | Backlog | Todo) ;;
*)
	echo "status を設定しなかった: 今の status が $current なので In progress に戻さない" >&2
	exit 1
	;;
esac

# 4. 設定し、応答の status で確かめる
after=$(gh api graphql ${host[@]+"${host[@]}"} \
	-f query='mutation($issue:ID!,$status:ID!){setIssueStatus(input:{issueId:$issue,statusId:$status}){issue{status{name}}}}' \
	-f issue="$issue_id" -f status="$target_id" --jq '.data.setIssueStatus.issue.status.name // "-"' </dev/null) ||
	{
		echo "status を設定できなかった: setIssueStatus が失敗した" >&2
		exit 1
	}
if [ "$after" = 'In progress' ]; then
	echo "status を $current から In progress にした"
else
	echo "status を設定できなかった: 設定した後の status が $after" >&2
	exit 1
fi
