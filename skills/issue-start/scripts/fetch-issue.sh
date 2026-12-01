#!/usr/bin/env bash
# shellcheck disable=SC2016 # GraphQL の式と jq の式の $ は、シェルに展開させない
# 受け入れ条件の突き合わせ（references/acceptance.md の手順 1）で検査に渡す 2 つのファイルを、Issue から取得して書く。
#
# 書くファイルは次の 2 つである。gh issue view --json は bodyHTML を返さないので、2 つ目は GraphQL で取得する。
#
#   <出力ディレクトリ>/issue.json       gh issue view の number・url・title・body・comments
#   <出力ディレクトリ>/issue-html.json  GraphQL で取得した body と bodyHTML
#
# なぜスクリプトにするか: GraphQL の式は引用符を含み、複数の Issue に繰り返すと複合コマンドになる。
# エージェントの実行環境がその形の呼び出しを拒否することがあるので、Issue ごとに `bash <このファイルの絶対パス> ...` を 1 回呼ぶ形にする。
#
# 使い方:
#   bash fetch-issue.sh <owner>/<repo> <番号> <出力ディレクトリ>
#
# 終了コード: 0 = 両方を書いた / 1 = 取得か書き込みに失敗した（書きかけのファイルは消す）/ 2 = 引数の誤り
set -uo pipefail

usage() {
	echo "使い方: bash fetch-issue.sh <owner>/<repo> <番号> <出力ディレクトリ>" >&2
	exit 2
}

[ "$#" -eq 3 ] || usage
repo=$1
number=$2
out=$3
[[ "$repo" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || usage
[[ "$number" =~ ^[1-9][0-9]*$ ]] || usage
[ -d "$out" ] || {
	echo "出力ディレクトリが無い: $out" >&2
	exit 2
}

fail() {
	rm -f "$out/issue.json" "$out/issue-html.json"
	echo "$1" >&2
	exit 1
}

gh issue view "$number" --repo "$repo" --json number,url,title,body,comments >"$out/issue.json" </dev/null ||
	fail "Issue を取得できない: ${repo}#${number}"
gh api graphql -f owner="${repo%%/*}" -f name="${repo#*/}" -F number="$number" \
	-f query='query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { issue(number: $number) { body bodyHTML } } }' \
	--jq '.data.repository.issue' >"$out/issue-html.json" </dev/null ||
	fail "Issue の bodyHTML を取得できない: ${repo}#${number}"
echo "$out/issue.json"
echo "$out/issue-html.json"
