#!/usr/bin/env bash
# Antigravity CLI（agy）の Hook から呼ばれ、Claude Code の形の Hook のスクリプトを包んで実行する変換。
#
# 使い方（.agents/hooks.json の command に書く）:
#   bash <このファイル> <PreToolUse|PostToolUse|SessionStart|Stop> -- <包むコマンド> [引数...]
#   bash <このファイル> PreInvocation
#
# agy と Claude Code の Hook は、入力と止め方が違う（agy 1.5.26 で実測した）。
# スクリプトごとに agy の分岐を足さず、この 1 か所で両方を変換する。
#
# 入力は、agy の形から Claude Code の形へ、次のように変換する。
#   - 共通の欄は、conversationId → session_id・transcriptPath → transcript_path・cwd → cwd と入れ、hook_event_name にイベント名を入れる
#   - PreToolUse では、toolCall.name を tool_name に、toolCall.args を tool_input に、toolCall.id を tool_use_id に入れる。
#     run_command は tool_name を Bash にし、toolCall.args.CommandLine を tool_input.command にも入れる
#   - PostToolUse では、失敗したツールの呼び出しだけを、Claude Code の PostToolUseFailure の形にして渡す（tool_name と tool_input は PreToolUse と同じ）。
#     agy の error が空でなければそれを、空なら result の文が「Command exited with code <0 以外>.」で始まるときに result の文を error に入れる。
#     agy 1.5.26 の run_command は、コマンドが 0 以外で終わっても error を空にし、終了コードを result の文にだけ書いた。
#     result は公式のドキュメントに無い欄なので、形が変わると失敗を見分けられず、包んだ Hook を呼ばないまま通す。失敗でなければ包んだ Hook を呼ばない
#   - SessionStart では、source を startup にする
#   - Stop では、continuationActive が true か executionNum が 1 以上なら、stop_hook_active を true にする（書き直しを求め続けないための印）。
#     agy 1.5.26 では、Stop の Hook が continue で続けさせた後も continuationActive は false のままで、executionNum だけが増えた。
#     executionNum は、同じ会話でもユーザーの新しい指示を受けると 0 に戻った（--conversation で 2 つ目の指示を送って確かめた）。
#     continuationActive だけを見ると、包んだ Hook が書き直しを求め続け、agy -p が終わらなかった
#   - Stop では、transcriptPath の transcript_full.jsonl から最後の応答を読み、last_assistant_message に入れる（読み方は下の「Stop の最後の応答」）
#   - agy は CLAUDE_PROJECT_DIR を渡さないので、workspacePaths のうち cwd を含むもの（無ければ先頭、それも無ければ cwd）を入れる
# 出力は、Claude Code の形から agy の形へ、次のように変換する。
#   - PreToolUse では、終了コード 2 を、stderr の文を reason にした {"decision":"deny"} にする。
#     stdout の hookSpecificOutput.permissionDecision（deny・ask・allow）は、同じ値の decision にする。stdout の {"decision":"block"} は deny にする。
#     permissionDecision も {"decision":"block"} も無く hookSpecificOutput.additionalContext だけがあれば、止めずに、下の PostToolUse と同じく次の PreInvocation で渡す。
#     agy の PreToolUse には止めずに文を渡す欄が無く、ask は確認を求めずに実行した（agy 1.5.27 の対話と agy -p で実測した）。
#     エージェントは、ツールを実行した後、次にモデルを呼ぶときに文を読む
#   - SessionStart では、stdout の hookSpecificOutput.additionalContext か JSON でない stdout の文を、injectSteps の systemMessage にする。
#     形は {"injectSteps":[{"systemMessage":{"systemMessage":...}}]} で、systemMessage を文字列にすると agy は無視する
#   - Stop では、終了コード 2 と stdout の {"decision":"block"} を、{"decision":"continue","reason":...} にする
#   - PostToolUse では、stdout の hookSpecificOutput.additionalContext を、会話ごとのファイルに追記する。agy の PostToolUse は {} しか返せず、エージェントに文を渡せない。
#     次にモデルを呼ぶ前の PreInvocation（包むコマンドを取らない）で、そのファイルを読んで消し、injectSteps の systemMessage にする。
#     ファイルは ${TMPDIR:-/tmp}/agy-hook-adapter-<uid>/ に置き、ディレクトリが自分の持ち物でシンボリックリンクでないときだけ使う。
#     失敗の後にモデルを呼ばずに会話が終わると、ファイルが残る（次の同じ会話の PreInvocation が渡す）
#   - 包んだスクリプトの stderr は、変換に使ったかに関わらず、この Hook の stderr にも出す
#
# この Hook は、どの場合も終了コード 0 で終える。agy は Hook の終了コードを見ず、stdout の JSON でだけ止める。
# Hook が 0 以外で終わっても、エラーを記録してツールの呼び出しを続ける。
# そのため、PreToolUse で判定できないとき（jq も python3 も無い・入力を読めない・引数の誤り）は、stdout の deny で止める。
# 止める範囲は、.agents/hooks.json の matcher で包むスクリプトが見るツール（run_command など）に絞っておく。
# 包んだコマンドが 0・2 以外の終了コードで終わったとき（起動できない 126・127 を含む）は、Claude Code と同じく止めずに通し、stderr を出すだけにする。
# そのため、登録した包むコマンドのパスを書き間違えると、チェックが働かないまま通る。登録した後に、止めるべきコマンドで止まることを確かめる。
#
# agy 1.5.26 の agy -p で、次の出力が受け付けられることを確かめた。
#   - PreToolUse の deny は、ツールの呼び出しを止めた。allow と ask は、どちらもコマンドをそのまま実行した（agy -p では確認を求めなかった）
#   - SessionStart の injectSteps の systemMessage は、エージェントに届いた
#   - PreInvocation の injectSteps の systemMessage は、直前に失敗した run_command の後のモデルの呼び出しで、エージェントに届いた
#   - Stop の continue は、reason に従ってもう 1 回応答させた。続けた後の Stop で stop_hook_active が true になり、包んだ Hook が通して終わった
#   - transcript_full.jsonl の最後の PLANNER_RESPONSE を、使わない語を確かめる Stop の Hook に渡すと、使わない語を含む応答を書き直させた
#
# JSON は jq で読み、無ければ python3 で読む（配布スキルの kaizen・git-worktree の Hook と同じ順）。
# 配布スキルに同じ内容をコピーして使えるように、このファイルだけで動くように書き、Bash 3.2 にある機能だけを使う。
set -uo pipefail

self="agy-hook-adapter"
event="${1:-}"
# 止めた理由を、エージェントが原因（jq も python3 も無い、など）を読めるように deny の reason に入れる。
# jq も python3 も無いときにも使うので、JSON の文字列はシェルだけでエスケープする。
fail() { # $1: 理由。PreToolUse なら止め、それ以外は理由を出すだけにする
	echo "${self}: $1" >&2
	if [ "${event}" = "PreToolUse" ]; then
		local s="${self}: $1。そのため、ツールの呼び出しを止めた"
		s=${s//\\/\\\\}
		s=${s//\"/\\\"}
		s=${s//$'\n'/\\n}
		s=${s//$'\r'/\\r}
		s=${s//$'\t'/\\t}
		printf '{"decision":"deny","reason":"%s"}\n' "${s}"
	fi
	exit 0
}

case "${event}" in
PreToolUse | PostToolUse | SessionStart | Stop | PreInvocation) ;;
*) fail "イベントは PreToolUse・PostToolUse・SessionStart・Stop・PreInvocation のどれかを渡してください: '${event}'" ;;
esac
shift
if [ "${event}" != "PreInvocation" ]; then
	if [ "${1:-}" != "--" ] || [ "$#" -lt 2 ]; then
		fail "使い方: ${self}.sh <イベント> -- <包むコマンド> [引数...]"
	fi
	shift
fi

input=""
if [ ! -t 0 ]; then
	IFS= read -r -d '' input || true
fi

# PostToolUse と PreInvocation は、ツールの呼び出しとモデルの呼び出しのたびに実行される。
# 何もしないと分かる入力では、JSON を読むプロセス（jq・python3）を起動せずに終える。
context_dir="${TMPDIR:-/tmp}/${self}-${UID}"
case "${event}" in
PostToolUse)
	# agy が出す詰めた JSON で、終了コードの文が無く、error が空か無ければ、失敗していない。
	# ほかの書き方（空白を挟む・error が空でない）は、下で JSON を読んで判定する。
	# ツールの引数に "error":"" という欄があると、error が空でない失敗も見逃すが、案内が出ないだけで呼び出しは変わらない
	case "${input}" in
	*'Command exited with code'*) ;;
	*'"error":""'*) exit 0 ;;
	*'"error"'*) ;;
	*) exit 0 ;;
	esac
	;;
PreInvocation)
	pending=""
	for f in "${context_dir}"/*.context; do
		[ -e "${f}" ] && pending=1 && break
	done
	[ -n "${pending}" ] || exit 0
	;;
esac

parser=""
for candidate in jq python3; do
	if command -v "${candidate}" >/dev/null 2>&1; then
		parser="${candidate}"
		break
	fi
done
[ -n "${parser}" ] || fail "jq も python3 も無いので、入力を変換できない"

# --- PostToolUse の案内を PreInvocation まで残すファイル --------------------------------
# 会話の ID を名前にしたファイルのパスを出す。ID が使えない形か、ディレクトリを安全に使えなければ 1 を返す。
context_file() {
	case "$1" in
	'' | *[!A-Za-z0-9_-]*) return 1 ;;
	esac
	[ "${#1}" -le 128 ] || return 1
	local dir="${context_dir}"
	[ -d "${dir}" ] || mkdir -m 700 "${dir}" 2>/dev/null || [ -d "${dir}" ] || return 1
	if [ -L "${dir}" ] || [ ! -d "${dir}" ] || [ ! -O "${dir}" ]; then
		return 1
	fi
	printf '%s/%s.context' "${dir}" "$1"
}

# JSON のオブジェクトの文字列の欄を 1 つ出す。読めないか文字列でなければ空にする。
string_field() { # $1: JSON、$2: 欄の名前
	case "${parser}" in
	jq) printf '%s' "$1" | jq -r --arg k "$2" 'if type == "object" then .[$k] | strings else empty end' 2>/dev/null ;;
	python3) printf '%s' "$1" | KEY="$2" python3 -c 'import json, os, sys
d = json.load(sys.stdin)
v = d.get(os.environ["KEY"]) if isinstance(d, dict) else None
sys.stdout.write(v if isinstance(v, str) else "")' 2>/dev/null ;;
	esac
}

# 残した案内を読んで消し、injectSteps の systemMessage にして出す。案内が無ければ何も出さない。
inject_pending() {
	local file claim text
	file=$(context_file "$(string_field "${input}" conversationId)") || return 0
	claim="${file}.$$"
	mv "${file}" "${claim}" 2>/dev/null || return 0
	text=$(<"${claim}")
	rm -f "${claim}"
	case "${parser}" in
	jq) printf '%s' "${text}" | jq -Rsc 'select(test("\\S")) | {injectSteps: [{systemMessage: {systemMessage: .}}]}' ;;
	python3) printf '%s' "${text}" | python3 -c 'import json, re, sys
t = sys.stdin.read()
if re.search(r"\S", t):
    sys.stdout.write(json.dumps({"injectSteps": [{"systemMessage": {"systemMessage": t}}]}, ensure_ascii=False, separators=(",", ":")) + "\n")' ;;
	esac
}

if [ "${event}" = "PreInvocation" ]; then
	inject_pending || echo "${self}: 残した案内を渡せない" >&2
	exit 0
fi

# --- 入力の変換 -------------------------------------------------------------------
# 1 行目に CLAUDE_PROJECT_DIR に入れるパス、2 行目に Claude Code の形の JSON を出す。
convert_input() {
	case "${parser}" in
	jq)
		printf '%s' "${input}" | jq -c --arg ev "${event}" '
			def s(v): if (v | type) == "string" then v else "" end;
			if type != "object" then error("not an object") else . end
			| s(.cwd) as $cwd
			| (if (.workspacePaths | type) == "array" then [.workspacePaths[] | select(type == "string" and . != "")] else [] end) as $ws
			| ([$ws[] | . as $p | select($cwd == $p or ($cwd | startswith($p + "/")))][0] // $ws[0] // $cwd) as $project
			| {session_id: s(.conversationId), transcript_path: s(.transcriptPath), cwd: s(.cwd), hook_event_name: $ev} as $common
			| (if (.toolCall | type) == "object" then .toolCall else {} end) as $call
			| (if ($call.args | type) == "object" then $call.args else {} end) as $args
			| {
				tool_name: (if $call.name == "run_command" then "Bash" else s($call.name) end),
				tool_input: (if $call.name == "run_command" then $args + {command: s($args.CommandLine)} else $args end),
				tool_use_id: s($call.id)
			} as $tool
			| (if s(.error) != "" then s(.error)
				elif (s(.result) | test("\\ACommand exited with code [1-9][0-9]*\\.")) then s(.result)
				else "" end) as $failure
			| (if $ev == "PreToolUse" then $common + $tool
			elif $ev == "PostToolUse" then
				(if $failure == "" then null else $common + $tool + {hook_event_name: "PostToolUseFailure", error: $failure} end)
			elif $ev == "SessionStart" then $common + {source: "startup"}
			else $common + {stop_hook_active: (.continuationActive == true or ((.executionNum | type) == "number" and .executionNum > 0))}
			end) as $converted
			| ($project | gsub("[\r\n]"; "")), ($converted | tojson)
		' -r
		;;
	python3)
		printf '%s' "${input}" | EVENT="${event}" python3 -c 'import json, os, re, sys
data = json.load(sys.stdin)
if not isinstance(data, dict):
    sys.exit(1)
ev = os.environ["EVENT"]


def s(value):
    return value if isinstance(value, str) else ""


cwd = s(data.get("cwd"))
paths = data.get("workspacePaths")
ws = [p for p in paths if isinstance(p, str) and p != ""] if isinstance(paths, list) else []
containing = [p for p in ws if cwd == p or cwd.startswith(p + "/")]
project = containing[0] if containing else (ws[0] if ws else cwd)
out = {"session_id": s(data.get("conversationId")), "transcript_path": s(data.get("transcriptPath")), "cwd": s(data.get("cwd")), "hook_event_name": ev}
call = data.get("toolCall") if isinstance(data.get("toolCall"), dict) else {}
args = call.get("args") if isinstance(call.get("args"), dict) else {}
is_shell = call.get("name") == "run_command"
tool = {
    "tool_name": "Bash" if is_shell else s(call.get("name")),
    "tool_input": dict(args, command=s(args.get("CommandLine"))) if is_shell else args,
    "tool_use_id": s(call.get("id")),
}
result = s(data.get("result"))
failure = s(data.get("error")) or (result if re.match(r"Command exited with code [1-9][0-9]*\.", result) else "")
if ev == "PreToolUse":
    out.update(tool)
elif ev == "PostToolUse":
    out = dict(out, **tool, hook_event_name="PostToolUseFailure", error=failure) if failure else None
elif ev == "SessionStart":
    out["source"] = "startup"
else:
    num = data.get("executionNum")
    out["stop_hook_active"] = data.get("continuationActive") is True or (type(num) in (int, float) and num > 0)
sys.stdout.write(project.replace("\r", "").replace("\n", "") + "\n")
sys.stdout.write(json.dumps(out, ensure_ascii=False, separators=(",", ":")) + "\n")'
		;;
	esac
}

converted=$(convert_input 2>/dev/null) || converted=""
[ -n "${converted}" ] || fail "入力を JSON のオブジェクトとして読めない（${parser} で読んだ）"
project_dir=${converted%%$'\n'*}
payload=${converted#*$'\n'}
if [ "${payload}" = "null" ]; then
	exit 0 # PostToolUse で、ツールの呼び出しが失敗していない
fi
if [ -n "${project_dir}" ]; then
	export CLAUDE_PROJECT_DIR="${project_dir}"
fi

# --- 包んだスクリプトの実行 ---------------------------------------------------------
# 入力はパイプで渡さず、ファイルから読ませる。stdin を読まずに終わるスクリプトでは、パイプに書く側が SIGPIPE で 141 を返し、
# pipefail でその値が終了コードになって、スクリプトの出力を捨ててしまう。
# 出力もファイルに受ける。変換の処理へ引数や環境変数で渡すと、128 KiB を超える出力で起動に失敗する（Argument list too long）。
work_dir=$(mktemp -d) || fail "一時ディレクトリを作れない"
trap 'rm -rf "${work_dir}"' EXIT
in_file="${work_dir}/in"
out_file="${work_dir}/out"
err_file="${work_dir}/err"
printf '%s' "${payload}" >"${in_file}" || fail "一時ファイルに書けない"

# --- Stop の最後の応答 -------------------------------------------------------------
# agy の Stop の入力には、Claude Code の last_assistant_message に当たる欄が無い（agy 1.5.26 で実測した）。
# transcriptPath が指す transcript_full.jsonl の、最後の USER_INPUT より後の PLANNER_RESPONSE のうち、
# content が空白だけでない文字列の最後のものを入れる。ツールの呼び出しだけの PLANNER_RESPONSE は、content が null である。
# tool_calls が空でない PLANNER_RESPONSE の content は、ツールを呼ぶ前の途中報告である。
# Claude Code の last_assistant_message と同じく途中報告を最後の本文として扱わないように、その行までに読んだ本文を捨てる。
# 最後の USER_INPUT より後に無ければ、前の指示への応答を確かめ直さないように、欄を入れない。
# 1 行に 1 つの JSON として読めない行があるときと、読めないファイルでは、欄を入れず、理由を stderr に出す（包んだ Hook は本文が無いとして通す）。
# UTF-8 として読めないバイトは、jq と同じく置換文字にして読む。
# $1 の transcript を読み、stdin の JSON に last_assistant_message を足して stdout に出す。足す応答が無ければ、JSON をそのまま出す。
with_last_response() {
	case "${parser}" in
	jq) jq -nRc --slurpfile p /dev/stdin '(reduce (inputs | select(test("\\S")) | fromjson | objects) as $l (null;
			if $l.type == "USER_INPUT" then null
			elif $l.type == "PLANNER_RESPONSE" and ($l.tool_calls | type) == "array" and ($l.tool_calls | length) > 0 then null
			elif $l.type == "PLANNER_RESPONSE" and ($l.content | type) == "string" and ($l.content | test("\\S")) then $l.content
			else . end)) as $m
			| $p[0] + (if $m == null then {} else {last_assistant_message: $m} end)' "$1" ;;
	python3) TRANSCRIPT="$1" python3 -c 'import json, os, re, sys
d = json.load(sys.stdin)
last = None
with open(os.environ["TRANSCRIPT"], encoding="utf-8", errors="replace") as f:
    for line in f:
        if not line.strip():
            continue
        row = json.loads(line)
        if not isinstance(row, dict):
            continue
        content = row.get("content")
        calls = row.get("tool_calls")
        if row.get("type") == "USER_INPUT":
            last = None
        elif row.get("type") == "PLANNER_RESPONSE" and isinstance(calls, list) and len(calls) > 0:
            last = None
        elif row.get("type") == "PLANNER_RESPONSE" and isinstance(content, str) and re.search(r"\S", content):
            last = content
if last is not None:
    d["last_assistant_message"] = last
sys.stdout.write(json.dumps(d, ensure_ascii=False, separators=(",", ":")))' ;;
	esac
}
if [ "${event}" = "Stop" ]; then
	transcript=$(string_field "${payload}" transcript_path)
	if [ ! -f "${transcript}" ] || [ ! -r "${transcript}" ]; then
		echo "${self}: transcriptPath（${transcript}）を読めないので、最後の応答を渡さない" >&2
	elif ! with_last_response "${transcript}" <"${in_file}" >"${in_file}.new" 2>/dev/null; then
		echo "${self}: ${transcript} を JSONL として読めないので、最後の応答を渡さない" >&2
	else
		mv "${in_file}.new" "${in_file}" || fail "最後の応答を入力に入れられない"
	fi
fi

"$@" <"${in_file}" >"${out_file}" 2>"${err_file}"
rc=$?
if [ -s "${err_file}" ]; then
	printf '%s\n' "$(<"${err_file}")" >&2
fi
# 終了コード 0 で何も出さないとき（PreToolUse のほとんど）と、0・2 以外で終わったときは、返すものが無いので変換を起動しない。
if [ "${rc}" != 2 ] && { [ "${rc}" != 0 ] || [ ! -s "${out_file}" ]; }; then
	exit 0
fi

# --- 出力の変換 -------------------------------------------------------------------
# agy に返す JSON を 1 行出す。返すものが無ければ何も出さない。
convert_output() {
	case "${parser}" in
	jq)
		jq -rcn --arg ev "${event}" --argjson rc "${rc}" --rawfile rawout "${out_file}" --rawfile rawerr "${err_file}" --arg cmd "$1" '
			def s(v): if (v | type) == "string" then v else "" end;
			($rawout | sub("\n+$"; "")) as $out
			| ($rawerr | sub("\n+$"; "")) as $err
			| def reason: if $err != "" then $err else "\($cmd) が終了コード 2 で止めた（理由の文は無い）" end;
			($out | try fromjson catch null) as $json
			| (if ($json | type) == "object" then $json else {} end) as $obj
			| (if ($obj.hookSpecificOutput | type) == "object" then $obj.hookSpecificOutput else {} end) as $hso
			| (if $rc == 2 then reason
				elif $rc == 0 and $obj.decision == "block" then (s($obj.reason) | if . == "" then reason else . end)
				else null end) as $block
			| if $ev == "SessionStart" then
				(if $rc != 0 then ""
				elif ($json | type) == "object" then s($hso.additionalContext)
				else $out end) as $ctx
				| if ($ctx | test("\\S")) then {injectSteps: [{systemMessage: {systemMessage: $ctx}}]} else empty end
			elif $ev == "PostToolUse" then
				(if $rc == 0 then s($hso.additionalContext) else "" end) | select(test("\\S")) | {stash: .}
			elif $ev == "PreToolUse" and $rc == 0 and (s($hso.permissionDecision) | IN("deny", "ask", "allow")) then
				{decision: $hso.permissionDecision}
				+ (if s($hso.permissionDecisionReason) != "" then {reason: $hso.permissionDecisionReason} else {} end)
			elif $block != null then {decision: (if $ev == "PreToolUse" then "deny" else "continue" end), reason: $block}
			elif $ev == "PreToolUse" and $rc == 0 and (s($hso.additionalContext) | test("\\S")) then
				{stash: $hso.additionalContext}
			else empty end
		'
		;;
	python3)
		EVENT="${event}" RC="${rc}" OUT_FILE="${out_file}" ERR_FILE="${err_file}" CMD="$1" python3 -c 'import json, os, re, sys
ev, rc, cmd = os.environ["EVENT"], int(os.environ["RC"]), os.environ["CMD"]


def read_text(path):
    with open(path, encoding="utf-8", errors="replace") as f:
        return f.read().rstrip("\n")


out, err = read_text(os.environ["OUT_FILE"]), read_text(os.environ["ERR_FILE"])


def s(value):
    return value if isinstance(value, str) else ""


reason = err if err != "" else cmd + " が終了コード 2 で止めた（理由の文は無い）"
try:
    parsed = json.loads(out)
except Exception:
    parsed = None
obj = parsed if isinstance(parsed, dict) else {}
hso = obj.get("hookSpecificOutput") if isinstance(obj.get("hookSpecificOutput"), dict) else {}
block = None
if rc == 2:
    block = reason
elif rc == 0 and obj.get("decision") == "block":
    block = s(obj.get("reason")) or reason
result = None
if ev == "SessionStart":
    ctx = "" if rc != 0 else (s(hso.get("additionalContext")) if isinstance(parsed, dict) else out)
    if re.search(r"\S", ctx):
        result = {"injectSteps": [{"systemMessage": {"systemMessage": ctx}}]}
elif ev == "PostToolUse":
    ctx = s(hso.get("additionalContext")) if rc == 0 else ""
    if re.search(r"\S", ctx):
        result = {"stash": ctx}
elif ev == "PreToolUse" and rc == 0 and s(hso.get("permissionDecision")) in ("deny", "ask", "allow"):
    result = {"decision": hso["permissionDecision"]}
    if s(hso.get("permissionDecisionReason")) != "":
        result["reason"] = hso["permissionDecisionReason"]
elif block is not None:
    result = {"decision": "deny" if ev == "PreToolUse" else "continue", "reason": block}
elif ev == "PreToolUse" and rc == 0 and re.search(r"\S", s(hso.get("additionalContext"))):
    result = {"stash": hso["additionalContext"]}
if result is not None:
    sys.stdout.write(json.dumps(result, ensure_ascii=False, separators=(",", ":")) + "\n")'
		;;
	esac
}

response=$(convert_output "$*") || fail "包んだ Hook の出力を変換できない（終了コード ${rc}）"
# {"stash":...} は、次の PreInvocation で渡す案内である。残せなくても止めず、理由を出すだけにする（案内は止める理由にならない）。
if [[ "${response}" == '{"stash":'* ]]; then
	session=$(string_field "${payload}" session_id)
	if ! file=$(context_file "${session}"); then
		echo "${self}: 会話の ID（${session}）で案内を残すファイルを作れないので、案内を渡さない" >&2
	elif ! printf '%s\n' "$(string_field "${response}" stash)" >>"${file}"; then
		echo "${self}: 案内を ${file} に残せない" >&2
	fi
	exit 0
fi
if [ -n "${response}" ]; then
	printf '%s\n' "${response}"
fi
exit 0
