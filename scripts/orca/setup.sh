#!/usr/bin/env bash
# Orca が新しいワークスペースを作った後に、そのワークスペースで実行する（orca.yaml の scripts.setup）。
# 何をするかと、失敗したときの扱いは docs/orca-workspace.md にある。
set -euo pipefail

# jq は mise が入れないので、無ければ紐付いた Issue を読めない。
# 0 で終えると、Orca が作ったブランチを残したまま、Issue のタブも開かずにエージェントが起動するので、何もせずに失敗させる。
if ! command -v jq >/dev/null; then
	echo "エラー: jq が無いので、ワークスペースに紐付いた Issue を読めない。jq を入れてから、ワークスペースを作り直す" >&2
	exit 1
fi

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
# Orca の reference list は Issue の番号を返し、URL を返さないことがある（Orca 1.4.302 で確かめた）。
# そのため、紐付いているかは番号で判定し、URL は返されたときだけ使う。
# Issue が紐付いていれば、番号と URL を 1 行ずつ出す（無い値は空行）。紐付いていなければ何も出さない。
if [ "$rc" = 0 ]; then
	issue="$(printf '%s' "$refs" | jq -r 'first(.result.references[]? | select(.provider == "github" and .type == "issue"))
		| ((.number | numbers | tostring) // ""), ((.url | strings) // "")')" || rc=$?
fi
if [ "$rc" = 0 ]; then
	# ワークスペースを作った時刻（ミリ秒）。無ければ空にし、ブランチを残す。
	created_ms="$(printf '%s' "$refs" | jq -r '.result.worktree.createdAt // empty | numbers | floor')" || rc=$?
fi
if [ "$rc" = 0 ]; then
	# 作成の画面で選んだエージェント。選ばなければ空にし、エージェントを起動しない。
	agent="$(printf '%s' "$refs" | jq -r '.result.worktree.createdWithAgent | strings')" || rc=$?
fi
if [ "$rc" = 0 ]; then
	# 作成の画面で入力した注記。無いときと、空白と改行だけのときは、入力しなかったとみなして空にする。
	# $(...) は末尾の改行を取り除くので、jq が末尾に . を足し、取り出した後に外す。
	comment="$(printf '%s' "$refs" | jq -j '((.result.worktree.comment | strings | select(test("\\S"))) // "") + "."')" || rc=$?
	comment="${comment%.}"
fi
if [ "$rc" != 0 ]; then
	echo "警告: ワークスペースに紐付いた Issue を取得できないので、ブランチを残し、内蔵ブラウザのタブを開かず、issue-start を始めるエージェントも起動しない: $(cat "$err_file") $refs" >&2
	exit 0
fi
if [ -z "$issue" ]; then
	echo "ワークスペースに GitHub の Issue が紐付いていないので、ブランチを残し、内蔵ブラウザのタブを開かず、issue-start を始めるエージェントも起動しない"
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

# URL が無ければ、番号から gh で取得する。gh は、ワークスペースの git remote（gh repo set-default の設定があればそれ）から GitHub のリポジトリとホストを決める。
# $(...) は末尾の空行を取り除くので、URL の行が無いことがある。read で 2 行目を読むと EOF で失敗するので、sed で取る。
IFS= read -r number <<<"$issue"
url="$(printf '%s\n' "$issue" | sed -n 2p)"
if [ -z "$url" ] && [ -n "$number" ]; then
	url="$(gh issue view "$number" --json url --jq .url)" || url=""
fi
if [ -z "$url" ]; then
	echo "警告: 紐付いた Issue（番号: ${number:-不明}）の URL を決められないので、内蔵ブラウザのタブを開かず、issue-start を始めるエージェントも起動しない" >&2
	exit 0
fi

if "$orca_cli" tab create --url "$url" --worktree "path:$worktree" --json >/dev/null; then
	echo "内蔵ブラウザのタブで Issue を開いた: $url"
else
	echo "警告: 内蔵ブラウザのタブで Issue を開けなかった: $url" >&2
fi

# 作成の画面で選んだエージェントを、issue-start を始める指示を付けて起動する。
# Issue の一覧から作ると、Orca はエージェントのチャットの入力欄に Issue の URL を入れるだけで送らず、orca.yaml の issueCommand も使わない。
# そのチャットは、最初のメッセージを送るまでエージェントのセッションにならず（orca agent list に出ない）、orca agent send で送れない。
# そのため、同じエージェントを orca agent launch で別に起動する（shoji9x9/quipcam#224 で、Orca 1.4.302 で確かめた）。
# 選んだエージェントは、Orca がワークスペースに記録する createdWithAgent（reference list の出力にもある）で決める。
case "$agent" in
claude | antigravity) prompt="/issue-start $url" ;;
codex) prompt="\$issue-start $url" ;;
"")
	echo "ワークスペースを作るときにエージェントが選ばれていないので、issue-start を始めるエージェントを起動しない"
	exit 0
	;;
*)
	echo "警告: エージェント $agent では issue-start の呼び出し方が決まっていないので、エージェントを起動しない" >&2
	exit 0
	;;
esac
# 注記は作成の画面が開いたチャットにだけ入り、そのチャットは使わないので、注記を指示に足して作業するエージェントに渡す。
# 注記は 1 つの引数として渡すので、改行・引用符・$ も元の文字のまま届く。
if [ -n "$comment" ]; then
	prompt="$prompt

ワークスペースを作るときに利用者が入力した注記を、利用者の追加の指示として扱う。注記は次のとおりである。

$comment"
fi

# --surface を付けないので、エージェントを Chat と CLI のどちらで起動するかは、Orca の設定に従う。
# セットアップの中から呼んだ launch は、セットアップの終わりを待たずに終わった（shoji9x9/quipcam#217 で、Orca 1.4.302 で確かめた）。
# Orca が変わって launch がセットアップの終わりを待つようになると、セットアップが launch を待って止まるので、上限を置く。
# 上限は coreutils の timeout で切る。timeout が無い環境（coreutils を入れていない macOS など）では、上限なしで起動する。
launch_timeout="${ORCA_SETUP_LAUNCH_TIMEOUT:-60}"
launch=("$orca_cli" agent launch --agent "$agent" --worktree "path:$worktree" --prompt "$prompt" --json)
timed=false
if command -v timeout >/dev/null; then
	launch=(timeout "$launch_timeout" "${launch[@]}")
	timed=true
else
	echo "警告: timeout が無いので、上限を置かずに $agent を起動する" >&2
fi
rc=0
"${launch[@]}" >/dev/null || rc=$?
reason="終了コード $rc"
# 124 を上限で切ったと読むのは、timeout で起動したときだけにする。orca 自身が 124 で終わることもある。
[ "$timed" != true ] || [ "$rc" != 124 ] || reason="$launch_timeout 秒待っても終わらない"
if [ "$rc" != 0 ]; then
	echo "警告: $agent を起動できなかった（$reason）。エージェントが起動していないことを確かめてから、issue-start を手で送る: $prompt" >&2
	exit 0
fi
echo "$agent を起動し、issue-start を始める指示を送った: $prompt"
