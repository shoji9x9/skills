#!/usr/bin/env bash
# 着手した Issue を参照する Issue と PR（閉じたものも）を挙げ、それぞれの本文とコメントから、着手した Issue の番号を含む行を出す。
#
# なぜ要るか: 作業の割り当ては、割り当てた側の Issue にだけ書かれることがある（「#<番号 1>・#<番号 2> で扱う: A と B」のような一覧）。
# 着手した Issue の本文とコメントだけを読むと、その割り当てに気付けない。
# GitHub は、ほかの Issue や PR が番号に触れると、触れられた側の timeline に cross-referenced のイベントを残すので、そこから参照元を集める。
#
# 使い方:
#   bash cross-references.sh <owner>/<repo> <番号>
#
# 出力（参照元ごとに 1 ブロック）:
#   === <owner>/<repo>#<番号> <issue|pr> <open|closed> <URL>
#   body: <番号を含む行>
#   comment <コメントの URL>: <番号を含む行>
#   （番号を含む行が無い）            番号に触れた形が行の照合に当たらない（コミットのメッセージからの参照など）。本文とコメントを読む
# 参照元が無ければ「参照元なし」を 1 行出す。
#
# 番号を含む行は、`#<番号>`・`<owner>/<repo>#<番号>` と `issues/<番号>`・`pull/<番号>` の形を、後ろに数字が続かないものだけ選ぶ。
# 別のリポジトリの同じ番号の行も選ぶことがある。出した行は候補であり、割り当てかどうかは読んで決める。
#
# 終了コード: 0 = 取得できた（参照元なしを含む）/ 1 = 取得に失敗した（参照元なしとして扱わない）/ 2 = 引数の誤り
set -uo pipefail

usage() {
	echo "使い方: bash cross-references.sh <owner>/<repo> <番号>" >&2
	exit 2
}

[ "$#" -eq 2 ] || usage
repo=$1
number=$2
[[ "$repo" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || usage
[[ "$number" =~ ^[1-9][0-9]*$ ]] || usage

# 番号の後ろに数字が続く形（番号が 12 のときの 123）と、前に英数字が続く形（abc の直後の # と番号）を選ばない。
# 別のリポジトリから参照するときの `<owner>/<repo>#<番号>` は、前に英数字が続いても選ぶ。
# jq（gh の --jq）の正規表現で行を選ぶ。番号は数字だけだと上で確かめたので、式に埋め込んでよい
pattern="(^|[^0-9A-Za-z_])#${number}([^0-9]|\$)|[A-Za-z0-9_.-]/[A-Za-z0-9_.-]+#${number}([^0-9]|\$)|/(issues|pull)/${number}([^0-9]|\$)"
# 文字列を行に分け、番号を含む行に接頭辞を付けて出す
lines_jq="gsub(\"\\r\"; \"\") | split(\"\\n\")[] | select(test(\"${pattern}\"))"

refs=$(gh api --paginate "repos/${repo}/issues/${number}/timeline" \
	--jq '.[] | select(.event == "cross-referenced" and .source.issue != null) | .source.issue
    | [.repository.full_name, (.number | tostring), (if .pull_request then "pr" else "issue" end), .state, .html_url] | @tsv' \
	</dev/null) || {
		echo "判定不能: ${repo}#${number} の timeline を取得できない" >&2
		exit 1
	}

refs=$(printf '%s\n' "$refs" | sed '/^$/d' | sort -u)
if [ -z "$refs" ]; then
	echo "参照元なし"
	exit 0
fi

while IFS=$'\t' read -r src_repo src_number kind state url; do
	printf '=== %s#%s %s %s %s\n' "$src_repo" "$src_number" "$kind" "$state" "$url"
	body=$(gh api "repos/${src_repo}/issues/${src_number}" --jq "(.body // \"\") | ${lines_jq} | \"body: \" + ." </dev/null) || {
		echo "判定不能: ${src_repo}#${src_number} の本文を取得できない" >&2
		exit 1
	}
	comments=$(gh api --paginate "repos/${src_repo}/issues/${src_number}/comments" \
		--jq ".[] | .html_url as \$u | (.body // \"\") | ${lines_jq} | \"comment \(\$u): \" + ." </dev/null) || {
			echo "判定不能: ${src_repo}#${src_number} のコメントを取得できない" >&2
			exit 1
		}
	found=$(printf '%s\n%s\n' "$body" "$comments" | sed '/^$/d')
	if [ -n "$found" ]; then
		printf '%s\n' "$found"
	else
		echo "（番号を含む行が無い）"
	fi
done <<<"$refs"
