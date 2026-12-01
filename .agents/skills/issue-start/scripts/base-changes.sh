#!/usr/bin/env bash
# Issue を作った後にベースブランチへ入った commit を、Issue の createdAt の時点のベースの先端からの範囲で出す（基本フローの step 8）。
#
# なぜ範囲で比べるか: ローカルの origin/<ベース> は古いことがあり、--since は commit の日時で絞るので、
# createdAt より前に commit されて後からマージされた変更を見逃す。そのため、先に fetch し、
# createdAt の時点の先端（first-parent で createdAt より前の最後の commit）から今の先端までを出す。
#
# なぜスクリプトにするか: worktree に入った後は、コマンド置換や複合コマンドを含む呼び出しを、エージェントの実行環境が拒否することがある。
# `bash <このファイルの絶対パス> ...` の 1 回の呼び出しにすれば、その形にならない。
#
# 使い方（cwd は対象のリポジトリか worktree）:
#   bash base-changes.sh <ベースブランチ> <createdAt> [<パス>...]
#
# 出力: `git log --oneline` の行。0 行は「createdAt の後にベースへ入った commit が無い」を表す。
# パスを渡すと、そのパスに触れた commit に絞る（絞ると 0 件になりやすいので、絞らない結果も見る）。
#
# 終了コード: 0 = 取得できた（0 行を含む）/ 1 = 判定不能（fetch の失敗・createdAt の時点の先端を特定できない）/ 2 = 引数の誤り
set -uo pipefail

# ベースブランチが - で始まると、git fetch がオプションとして読むので受け付けない
if [ "$#" -lt 2 ] || [ -z "$1" ] || [ -z "$2" ] || [ "${1#-}" != "$1" ]; then
	echo "使い方: bash base-changes.sh <ベースブランチ> <createdAt> [<パス>...]" >&2
	exit 2
fi
base=$1
created_at=$2
shift 2

# refspec を明示する。デフォルトの refspec にベースが無い clone（single-branch など）では、origin/<ベース> が更新されない
git fetch --quiet origin "+refs/heads/$base:refs/remotes/origin/$base" </dev/null || {
	echo "判定不能: origin の $base を fetch できない" >&2
	exit 1
}
tip=$(git rev-list -1 --first-parent --before="$created_at" "origin/$base" </dev/null) || tip=''
if [ -z "$tip" ]; then
	echo "判定不能: createdAt（$created_at）の時点の先端を特定できない（履歴が浅い可能性。深い fetch を試すか、利用者に確認する）" >&2
	exit 1
fi
echo "tip=$tip" >&2
# パスが無いときの `--` だけの指定は、絞らないのと同じ結果になる
git --no-pager log --oneline "$tip..origin/$base" -- "$@" </dev/null
