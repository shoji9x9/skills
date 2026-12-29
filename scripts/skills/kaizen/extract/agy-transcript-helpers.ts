// kaizen-candidate-scan.test.ts と kaizen-agy.test.ts が使う、Antigravity CLI（agy）の transcript の部品。
// Antigravity CLI（agy）の transcript_full.jsonl の 1 行。欄は実際の transcript（agy 1.5.26）の形に合わせる。
let agyStep = 0;
export const agyRecord = (type: string, source: string, fields: Record<string, unknown> = {}) =>
  JSON.stringify({
    step_index: agyStep++,
    source,
    type,
    status: "DONE",
    created_at: "2026-12-08T08:49:46Z",
    ...fields,
  });
/** 利用者の指示。agy は発話を <USER_REQUEST> で囲み、時刻などを <ADDITIONAL_METADATA> で後に足す。 */
export const agyUserInput = (
  request: string,
  metadata = "The current local time is: 2026-12-08T17:49:46+09:00.",
) =>
  agyRecord("USER_INPUT", "USER_EXPLICIT", {
    content: `<USER_REQUEST>\n${request}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\n${metadata}\n</ADDITIONAL_METADATA>`,
  });
export const agyPlanner = (content: string | null, toolCalls: unknown[] = []) =>
  agyRecord("PLANNER_RESPONSE", "MODEL", {
    model: "gemini-4-hydrogen-low",
    ...(content === null ? {} : { content }),
    ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
  });
export const agyEdit = (path: string) =>
  agyPlanner(null, [{ name: "edit_file", args: { Path: path, Target: "a", Replacement: "b" } }]);
/** ファイル全体を書く write_file。agy 1.5.27 で、行を足す指示に対してこの形で書いた。 */
export const agyWrite = (path: string) =>
  agyPlanner(null, [{ name: "write_file", args: { Content: "x\n", Path: path } }]);
/** ツールの結果。run_command の結果は、時刻の行の後に終了コードの行を置く。 */
export const agyToolResult = (content: string, fields: Record<string, unknown> = {}) =>
  agyRecord("GENERIC", "MODEL", {
    content: `Created At: 2026-12-08T20:19:58+09:00\nCompleted At: 2026-12-08T20:20:02+09:00\n${content}`,
    ...fields,
  });
export const agySystemMessage = (text: string) =>
  agyRecord("SYSTEM_MESSAGE", "SYSTEM", {
    content: `The following is a <SYSTEM_MESSAGE> not actually sent by the user.\n\n<SYSTEM_MESSAGE>\n${text}\n</SYSTEM_MESSAGE>`,
  });
/** agy が会話を圧縮したときの記録。欄は agy 1.6.4 の環境の transcript の形に合わせる。content は圧縮後の要約で、過去の利用者の発話を引用する。 */
export const agyCompaction = (quoted: string) =>
  agyRecord("CHECKPOINT", "SYSTEM", {
    content: `# Resuming from a compaction\n\n## User requests\n- "${quoted}"\n\n## Progress\nREADME の表を整えた。`,
    input_tokens: 1000,
    output_tokens: 100,
    cache_read_tokens: 0,
  });
