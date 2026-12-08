#!/usr/bin/env bash
# Antigravity CLI（agy）の Hook から呼ばれ、Claude Code の形の Hook のスクリプトを包んで実行する変換。
#
# 使い方（.agents/hooks.json の command に書く）:
#   bash <このファイル> <PreToolUse|SessionStart|Stop> -- <包むコマンド> [引数...]
#
# agy と Claude Code の Hook は、入力と止め方が違う（実測は Issue #1243 のコメントの項目 1・4・7）。
# スクリプトごとに agy の分岐を足さず、この 1 か所で両方を変換する。
#
# 入力は、agy の形から Claude Code の形へ、次のように変換する。
#   - 共通の欄は、conversationId → session_id・transcriptPath → transcript_path・cwd → cwd と入れ、hook_event_name にイベント名を入れる
#   - PreToolUse では、toolCall.name を tool_name に、toolCall.args を tool_input に、toolCall.id を tool_use_id に入れる。
#     run_command は tool_name を Bash にし、toolCall.args.CommandLine を tool_input.command にも入れる
#   - SessionStart では、source を startup にする
#   - Stop では、continuationActive が true か executionNum が 1 以上なら、stop_hook_active を true にする（書き直しを求め続けないための印）。
#     agy 1.5.26 では、Stop の Hook が continue で続けさせた後も continuationActive は false のままで、executionNum だけが増えた。
#     executionNum は、同じ会話でもユーザーの新しい指示を受けると 0 に戻った（--conversation で 2 つ目の指示を送って確かめた）。
#     continuationActive だけを見ると、包んだ Hook が書き直しを求め続け、agy -p が終わらなかった
#   - agy は CLAUDE_PROJECT_DIR を渡さないので、workspacePaths のうち cwd を含むもの（無ければ先頭、それも無ければ cwd）を入れる
# 出力は、Claude Code の形から agy の形へ、次のように変換する。
#   - PreToolUse では、終了コード 2 を、stderr の文を reason にした {"decision":"deny"} にする。
#     stdout の hookSpecificOutput.permissionDecision（deny・ask・allow）は、同じ値の decision にする。stdout の {"decision":"block"} は deny にする
#   - SessionStart では、stdout の hookSpecificOutput.additionalContext か JSON でない stdout の文を、injectSteps の systemMessage にする。
#     形は {"injectSteps":[{"systemMessage":{"systemMessage":...}}]} で、systemMessage を文字列にすると agy は無視する
#   - Stop では、終了コード 2 と stdout の {"decision":"block"} を、{"decision":"continue","reason":...} にする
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
#   - Stop の continue は、reason に従ってもう 1 回応答させた。続けた後の Stop で stop_hook_active が true になり、包んだ Hook が通して終わった
#
# JSON は jq で読み、無ければ python3 で読む（配布スキルの kaizen・git-worktree の Hook と同じ順）。
# 配布スキルに同じ内容をコピーして使えるように、このファイルだけで動くように書き、Bash 3.2 にある機能だけを使う。
set -uo pipefail

self="agy-hook-adapter"
event="${1:-}"
deny_unreadable='{"decision":"deny","reason":"agy-hook-adapter: 入力を Claude Code の形に変換できないので、包んだ Hook を実行せずに止めた。stderr を見てください"}'

fail() { # $1: 理由。PreToolUse なら止め、それ以外は理由を出すだけにする
	echo "${self}: $1" >&2
	if [ "${event}" = "PreToolUse" ]; then
		printf '%s\n' "${deny_unreadable}"
	fi
	exit 0
}

case "${event}" in
PreToolUse | SessionStart | Stop) ;;
*) fail "イベントは PreToolUse・SessionStart・Stop のどれかを渡してください: '${event}'" ;;
esac
shift
if [ "${1:-}" != "--" ] || [ "$#" -lt 2 ]; then
	fail "使い方: ${self}.sh <イベント> -- <包むコマンド> [引数...]"
fi
shift

input=""
if [ ! -t 0 ]; then
	IFS= read -r -d '' input || true
fi

parser=""
for candidate in jq python3; do
	if command -v "${candidate}" >/dev/null 2>&1; then
		parser="${candidate}"
		break
	fi
done
[ -n "${parser}" ] || fail "jq も python3 も無いので、入力を変換できない"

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
			| (if $ev == "PreToolUse" then
				(if (.toolCall | type) == "object" then .toolCall else {} end) as $call
				| (if ($call.args | type) == "object" then $call.args else {} end) as $args
				| $common + {
					tool_name: (if $call.name == "run_command" then "Bash" else s($call.name) end),
					tool_input: (if $call.name == "run_command" then $args + {command: s($args.CommandLine)} else $args end),
					tool_use_id: s($call.id)
				}
			elif $ev == "SessionStart" then $common + {source: "startup"}
			else $common + {stop_hook_active: (.continuationActive == true or ((.executionNum | type) == "number" and .executionNum > 0))}
			end) as $converted
			| ($project | gsub("[\r\n]"; "")), ($converted | tojson)
		' -r
		;;
	python3)
		printf '%s' "${input}" | EVENT="${event}" python3 -c 'import json, os, sys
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
if ev == "PreToolUse":
    call = data.get("toolCall") if isinstance(data.get("toolCall"), dict) else {}
    args = call.get("args") if isinstance(call.get("args"), dict) else {}
    is_shell = call.get("name") == "run_command"
    out["tool_name"] = "Bash" if is_shell else s(call.get("name"))
    out["tool_input"] = dict(args, command=s(args.get("CommandLine"))) if is_shell else args
    out["tool_use_id"] = s(call.get("id"))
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
		jq -cn --arg ev "${event}" --argjson rc "${rc}" --rawfile rawout "${out_file}" --rawfile rawerr "${err_file}" --arg cmd "$1" '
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
			elif $ev == "PreToolUse" and $rc == 0 and (s($hso.permissionDecision) | IN("deny", "ask", "allow")) then
				{decision: $hso.permissionDecision}
				+ (if s($hso.permissionDecisionReason) != "" then {reason: $hso.permissionDecisionReason} else {} end)
			elif $block != null then {decision: (if $ev == "PreToolUse" then "deny" else "continue" end), reason: $block}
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
elif ev == "PreToolUse" and rc == 0 and s(hso.get("permissionDecision")) in ("deny", "ask", "allow"):
    result = {"decision": hso["permissionDecision"]}
    if s(hso.get("permissionDecisionReason")) != "":
        result["reason"] = hso["permissionDecisionReason"]
elif block is not None:
    result = {"decision": "deny" if ev == "PreToolUse" else "continue", "reason": block}
if result is not None:
    sys.stdout.write(json.dumps(result, ensure_ascii=False, separators=(",", ":")) + "\n")'
		;;
	esac
}

response=$(convert_output "$*") || fail "包んだ Hook の出力を変換できない（終了コード ${rc}）"
if [ -n "${response}" ]; then
	printf '%s\n' "${response}"
fi
exit 0
