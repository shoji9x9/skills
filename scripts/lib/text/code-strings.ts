// ソースコードと eval の定義から、人が読む文字列（テスト名・利用者に表示するメッセージ・eval の prompt と assertion）を取り出す。
// lint-prose が、使わない語の一覧（`.textlint/words.json`）だけをこの文字列に当てる。
//
// なぜ要るか: コメントと Markdown だけを見ると、テスト名・メッセージ・eval の文字列に旧称が残る。
// 新しいテストや eval を書くときに既存のものを手本にすると、旧称がそのまま広がる（#567）。
// 文字列は文章の書式（文の長さ・感嘆符など）を守る対象ではないので、語の規則だけを当てる。
//
// 取り出し方:
// - JavaScript・TypeScript: TypeScript のパーサで文字列リテラルとテンプレートリテラルの各部分を得る。
//   値（エスケープを解いた文字列）を見る。テンプレートの式の部分は見ない。
// - `evals/<name>/evals.json`: 各 eval の `prompt`・`expected_output`・`assertions` の文字列を得る。
//
// 取り出した文字列は、1 つずつ別の段落にした Markdown にする（前後の文字列と 1 語につながらないように）。
// 文字列の中の Markdown の書式は、コメントと同じ意味で扱う。バッククォートで囲んだ語は字義どおりの言及として見ない。
// ただし、文字列が Markdown のブロックの構文として読まれ、中の語が見えなくなる形は、CommonMark のブロックの種類から挙げて無効にする。
// - HTML のブロックとコメント: `<` を空白にする。
// - コードフェンス: 3 つ以上続くバッククォート・チルダを空白にする。
// - 字下げのコードブロック: 行頭の空白を外す。
// - 入れ物（リストの項目・引用）: 行頭のリストの記号（`-`・`*`・`+`・`1.`・`1)`）と `>` を、空白と一緒に外す。
//   入れ物の中には、字下げやリンク参照の定義など、すべてのブロックを書けるためである。記号は語ではないので、外しても検出は変わらない。
// - リンク参照の定義: 行頭の `[ラベル]:` の `[` を空白にする。
// - front matter: Markdown の先頭を空行にする（先頭の `---` を front matter として読ませない）。
// 見出し・表・区切り線・強調は、中の文字を語として読むので、そのままにする。
//
// コメントだけの行 `textlint-disable` と `textlint-enable`（`scripts/lib/text/code-comments.ts` と同じ）は、
// その間の文字列をチェックから外す。わざと旧称を入れたテストの入力に使う。
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type Expression,
  type LineAndCharacter,
  type NoSubstitutionTemplateLiteral,
  type Node,
  type ObjectLiteralExpression,
  ScriptKind,
  type SourceFile,
  type StringLiteral,
  type TemplateHead,
  type TemplateMiddle,
  type TemplateTail,
  isArrayLiteralExpression,
  isExportDeclaration,
  isExpressionStatement,
  isImportDeclaration,
  isNoSubstitutionTemplateLiteral,
  isObjectLiteralExpression,
  isPropertyAssignment,
  isStringLiteral,
  isTemplateHead,
  isTemplateMiddle,
  isTemplateTail,
} from "typescript/ast";
import { type CommentMarkdown, commentDirectives, scriptKind } from "./code-comments.ts";
import { errorMessage } from "../errors.ts";
import { isRecord } from "../guards.ts";
import { isArray } from "../is-array.ts";
import { withSourceFile } from "../ts/source.ts";

/** 値を `\n` で分けた各部分が始まる、ソースの行と桁（0 始まり）。 */
type Origin = { line: number; column: number };

/** 取り出す対象の文字列ノード（文字列リテラルとテンプレートの各部分）。どれも text を持つ。 */
type StringOrTemplateNode =
  | StringLiteral
  | NoSubstitutionTemplateLiteral
  | TemplateHead
  | TemplateMiddle
  | TemplateTail;

/** 取り出した文字列（文字列リテラルとテンプレートの各部分）と、ディレクティブの行を位置の順に並べたもの。 */
type Entry =
  | { pos: number; node: StringOrTemplateNode; d?: undefined }
  | { pos: number; d: ReturnType<typeof commentDirectives>[number]; node?: undefined };

export const JS_EXTENSIONS = [".js", ".mjs", ".cjs", ".ts"];
const EVALS = /^evals\/[^/]+\/evals\.json$/;
// key は文字列のキーでないプロパティでは undefined になるので、undefined も引数に取れるようにする。
const EVAL_STRING_KEYS = new Set<string | undefined>(["prompt", "expected_output"]);

/** 日本語の文字（ひらがな・カタカナ・漢字）を含むか。 */
const JAPANESE = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u;
const WORDS_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  ".textlint",
  "words.json",
);

/**
 * 使わない語の一覧（`.textlint/words.json`）の `term` のうち、日本語を含まない語（`fail-closed` など）。
 * `term` は「・」で複数の語を並べることがあるので、分けてから選ぶ。
 */
export function englishTerms(
  words: unknown = JSON.parse(readFileSync(WORDS_PATH, "utf8")),
): string[] {
  const entries = (isRecord(words) ? words.entries : undefined) ?? [];
  if (!isArray(entries)) throw new Error(`${WORDS_PATH}: entries が配列でない`);
  return entries
    .flatMap((e: unknown) => (isRecord(e) && typeof e.term === "string" ? e.term.split("・") : []))
    .map((t) => t.trim())
    .filter((t) => t && !JAPANESE.test(t) && /[A-Za-z]/.test(t));
}

/** 英語の語のどれかを含むかの正規表現。`-` は空白も許す（一覧は `fail closed` も検出する）。語が無ければ何にも一致しない。 */
export function englishTermPattern(terms: readonly string[]): RegExp {
  if (terms.length === 0) return /(?!)/;
  const parts = terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/-/g, "[- ]"));
  return new RegExp(`\\b(?:${parts.join("|")})\\b`, "i");
}

/** 日本語を含まない文字列でも、この語を含めば見る（語の一覧から作るので、一覧に英語の語を足せば追随する）。 */
const ENGLISH_TERMS = englishTermPattern(englishTerms());

export function hasStrings(path: string): boolean {
  return EVALS.test(path) || JS_EXTENSIONS.some((ext) => path.endsWith(ext));
}

/**
 * 文字列を Markdown にする。戻り値の形は `commentMarkdown` と同じ。
 */
export function stringMarkdown(path: string, source: string): CommentMarkdown {
  if (!hasStrings(path)) throw new Error(`${path}: 文字列を取り出せないファイル`);
  const isEvals = EVALS.test(path);
  if (isEvals) validateJson(path, source);
  const kind = isEvals ? ScriptKind.JSON : scriptKind(path);
  return withSourceFile({ fileName: path, sourceText: source, scriptKind: kind }, (sf) =>
    buildStringMarkdown({ path, source, sf, isEvals }),
  );
}

/** `SourceFile` から取り出した文字列とディレクティブを Markdown に組み立てる。 */
function buildStringMarkdown({
  path,
  source,
  sf,
  isEvals,
}: {
  path: string;
  source: string;
  sf: SourceFile;
  isEvals: boolean;
}): CommentMarkdown {
  const { emit, build } = markdownBuilder();
  for (const entry of sortedEntries({ path, source, sf, isEvals })) {
    if (entry.d) {
      emit("", entry.d.line, 0);
      emit(`<!-- textlint-${entry.d.directive} -->`, entry.d.line, 0);
      continue;
    }
    const { node } = entry;
    const text = node.text;
    if (!JAPANESE.test(text) && !ENGLISH_TERMS.test(text)) continue;
    // 値の先頭は、引用符（テンプレートの部分なら `` ` `` か `}`）の次の桁にある。
    const start = sf.getLineAndCharacterOfPosition(node.getStart(sf) + 1);
    // 値の改行がソースの改行か（テンプレートリテラル）、エスケープ（`\n`）かで、行の対応が変わる。
    // 1 つのテンプレートに両方が含まれることもあるので、改行ごとにどちらかを読み分ける。
    const origins = partOrigins(source.slice(node.getStart(sf), node.getEnd()), start);
    // 文字列の前には必ず空行を置く。前の文字列と段落を分け、Markdown の先頭も空行になる
    // （先頭の `---` が front matter として読まれない）。
    emit("", start.line, 0);
    text.split("\n").forEach((part, i) => {
      // 行頭の空白と、入れ物（リストの項目・引用）の記号を外す。記号の後ろには空白か行末が要る（`-正本` や `1.5` は外さない）。
      // 正規表現は先頭だけに一致する（空の文字列にも一致する）ので、外して短くなった分が記号と空白の長さになる。
      const lead =
        part.length - part.replace(/^(?:\s|>|[-*+](?=\s|$)|\d{1,9}[.)](?=\s|$))*/, "").length;
      // textlint は単独の `\r` も改行として読むので、空白にする（行の対応がずれないように）。
      const body = part
        .slice(lead)
        .replace(/\r/g, " ")
        .replace(/</g, " ")
        .replace(/`{3,}|~{3,}/g, (m) => " ".repeat(m.length))
        .replace(/^\[(?=[^\]]*\]:)/, " ");
      // `\u000a` などで値の改行の数がソースと合わなければ、最後に分かった位置で近似する。
      // origins は最初の部分の位置を必ず持つので、最後の要素は空でない。
      const origin = origins[i] ?? origins[origins.length - 1];
      emit(body, origin.line, origin.column + lead);
    });
  }
  return build();
}

/** evals.json を JSON として読めるか確かめる。構文エラーは Error にする。 */
function validateJson(path: string, source: string): void {
  try {
    JSON.parse(source);
  } catch (error) {
    throw new Error(`${path}: JSON として読めない: ${errorMessage(error)}`, { cause: error });
  }
}

/** 取り出した文字列と、ディレクティブの行を、位置の順に並べる。ディレクティブは Markdown のコメントにする。 */
function sortedEntries({
  path,
  source,
  sf,
  isEvals,
}: {
  path: string;
  source: string;
  sf: SourceFile;
  isEvals: boolean;
}): Entry[] {
  const items = isEvals ? evalStrings(sf) : jsStrings(sf);
  const directives = isEvals ? [] : commentDirectives(path, source);
  const entries: Entry[] = [
    ...items.map((node) => ({ pos: node.getStart(sf), node })),
    ...directives.map((d) => ({ pos: sf.getPositionOfLineAndCharacter(d.line, 0), d })),
  ];
  return entries.sort((a, b) => a.pos - b.pos);
}

/**
 * Markdown の行と、各行が元のファイルのどの行と桁に当たるかを順に溜める。
 * emit で 1 行を足し、build で `commentMarkdown` と同じ形の結果にする。文章は桁 column の直後から始まるとして扱う。
 */
function markdownBuilder(): {
  emit: (text: string, line: number, column: number) => void;
  build: () => CommentMarkdown;
} {
  const md: string[] = [];
  const lines: number[] = [];
  const columns: number[] = [];
  const starts: number[] = [];
  const emit = (text: string, line: number, column: number) => {
    md.push(text);
    lines.push(line);
    columns.push(column);
    starts.push(column + 1);
  };
  return { emit, build: () => ({ markdown: md.join("\n"), lines, columns, starts }) };
}

/**
 * 値を `\n` で分けた各部分が、ソースのどの行と桁で始まるか。raw は引用符を含むソースの範囲。
 * ソースの改行の後の部分は次の行の先頭から始まる。エスケープ（`\n`）の後の部分は同じ行に残り、
 * 桁は文字列の始まりの桁で近似する。行の継続（`\` と改行）は値に改行を作らない。
 */
function partOrigins(raw: string, start: LineAndCharacter): Origin[] {
  const origins: Origin[] = [{ line: start.line, column: start.character }];
  let line = start.line;
  for (let i = 1; i < raw.length; i++) {
    if (raw[i] === "\\") {
      const next = raw[i + 1];
      if (next === "n") origins.push({ line, column: start.character });
      else if (next === "\n") line++;
      else if (next === "\r" && raw[i + 2] === "\n") {
        line++;
        i++;
      }
      i++;
    } else if (raw[i] === "\n") {
      line++;
      origins.push({ line, column: 0 });
    }
  }
  return origins;
}

/**
 * JavaScript・TypeScript の文字列リテラルとテンプレートの各部分。import 宣言と export 宣言の指定子は除く。
 * `require("a")`・`import("a")`・`import x = require("a")` の引数は除かない。
 */
function jsStrings(sf: SourceFile): StringOrTemplateNode[] {
  const out: StringOrTemplateNode[] = [];
  // 文字列リテラルとテンプレートの部分は、どれも text を持つ。
  const visit = (node: Node) => {
    if (isStringLiteral(node)) {
      if (!isImportDeclaration(node.parent) && !isExportDeclaration(node.parent)) out.push(node);
    } else if (
      isNoSubstitutionTemplateLiteral(node) ||
      isTemplateHead(node) ||
      isTemplateMiddle(node) ||
      isTemplateTail(node)
    ) {
      out.push(node);
    }
    node.forEachChild(visit);
  };
  visit(sf);
  return out;
}

/** `evals[].prompt`・`evals[].expected_output`・`evals[].assertions[]` の文字列。 */
function evalStrings(sf: SourceFile): StringLiteral[] {
  const out: StringLiteral[] = [];
  // JSON として解析した SourceFile は、値を 1 つの式の文として持つ。
  const first = sf.statements.at(0);
  const root = first && isExpressionStatement(first) ? first.expression : undefined;
  const evals = objectProperty(root, "evals");
  if (!evals || !isArrayLiteralExpression(evals)) return out;
  for (const item of evals.elements) {
    if (isObjectLiteralExpression(item)) out.push(...evalItemStrings(item));
  }
  return out;
}

/** eval 1 件の `prompt`・`expected_output`・`assertions[]` の文字列。 */
function evalItemStrings(item: ObjectLiteralExpression): StringLiteral[] {
  const out: StringLiteral[] = [];
  // 構文エラーの無い JSON のオブジェクトの要素は、すべて PropertyAssignment（`"キー": 値`）である。
  for (const prop of item.properties) {
    if (!isPropertyAssignment(prop)) continue;
    const key = prop.name && isStringLiteral(prop.name) ? prop.name.text : undefined;
    if (EVAL_STRING_KEYS.has(key) && isStringLiteral(prop.initializer)) out.push(prop.initializer);
    if (key === "assertions" && isArrayLiteralExpression(prop.initializer))
      out.push(...prop.initializer.elements.filter((a) => isStringLiteral(a)));
  }
  return out;
}

function objectProperty(node: Expression | undefined, name: string): Expression | undefined {
  if (!node || !isObjectLiteralExpression(node)) return undefined;
  // 構文エラーの無い JSON のオブジェクトの要素は、すべて PropertyAssignment（`"キー": 値`）である。
  for (const prop of node.properties) {
    if (!isPropertyAssignment(prop)) continue;
    if (isStringLiteral(prop.name) && prop.name.text === name) return prop.initializer;
  }
  return undefined;
}
