#!/usr/bin/env node
// 配布スキルの `.mjs` で、型の検査を警告なしに外す JSDoc の書き方を検査する（lefthook pre-commit + CI）。
// `.mjs` は `tsconfig.skills.json` の `checkJs` で型を検査するが、次の書き方は検査を外してもエラーにならない。
// TypeScript の側で同じ書き方を禁じている `oxlint.config.ts` の規則は、JavaScript の JSDoc を読まないので、ここで検査する。
//   - JSDoc の型の表明 `/** @type {X} */ (v)`。TypeScript の `as X` と同じで、絞り込みを確かめずに型を付ける。
//     宣言の注釈（`/** @type {X} */ const v = ...`）・`@satisfies`・`/** @type {const} */ (v)` は、型を外さないので許す。
//   - JSDoc の型の `any`・`*`・`?` と、`Function`・型引数の無い `Object`。
//     どれも `any` として扱われる。`Function` も、呼び出しの戻り値が `any` になるので同じ扱いにする。
//   - `@ts-ignore`・`@ts-expect-error`・`@ts-nocheck` のコメント。
// 対象は `tsconfig.skills.json` の include と同じ、`skills/*/**/*.mjs`。
// 構文は TypeScript のパーサで読む。文字列・正規表現・テンプレートの中の `/**` や `@ts-ignore` を、コメントとして扱わない。
// 判定は構文だけで行い、型チェッカーは使わない。
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type JSDocTypeTag,
  type Node,
  type ParenthesizedExpression,
  ScriptKind,
  SyntaxKind,
  getAllJSDocTags,
  getLeadingCommentRanges,
  getTrailingCommentRanges,
  isIdentifier,
  isJSDocNullableType,
  isJSDocTypeExpression,
  isJSDocTypeTag,
  isParenthesizedExpression,
  isTypeReferenceNode,
} from "typescript/ast";
import { listFiles, repoRoot } from "../../lib/git.ts";
import { errorMessage } from "../../lib/errors.ts";
import { isVendored } from "../../lib/source-scope.ts";
import { isCliEntry } from "../../lib/cli/entry.ts";
import { withSourceFile } from "../../lib/ts/source.ts";

const TARGET_RE = /^skills\/[^/]+\/.*\.mjs$/;
// TypeScript が指示として読む位置の @ts-*。行コメントは先頭、ブロックコメントは最後の行の先頭だけを読む
// （TypeScript の scanner の commentDirectiveRegExSingleLine / MultiLine と同じ）。説明の文章の途中の語や、
// 複数行のブロックコメントの途中の行は指示ではないので数えない。@ts-nocheck は行コメントでだけ有効になる。
const LINE_DIRECTIVE_RE = /^\/\/\/?\s*(@ts-(?:ignore|expect-error|nocheck))\b/;
const BLOCK_DIRECTIVE_RE = /^(?:\/|\*)*\s*(@ts-(?:ignore|expect-error))\b/;

/** コメント 1 つの中の @ts-* の指示と、その位置（コメントの先頭からの文字数）。指示でなければ null。 */
function directiveOf(comment: string): { name: string; offset: number } | null {
  if (comment.startsWith("//")) {
    const m = LINE_DIRECTIVE_RE.exec(comment);
    return m ? { name: m[1], offset: 0 } : null;
  }
  const lastLineStart = comment.lastIndexOf("\n") + 1;
  const m = BLOCK_DIRECTIVE_RE.exec(comment.slice(lastLineStart));
  return m ? { name: m[1], offset: lastLineStart } : null;
}
/** 検査の対象のパス（リポジトリのルートからの `/` 区切り）か。 */
// 外部のパッケージから作った生成物（同梱した jsonc-parser と mdast-gfm）は、tsconfig.skills.json の対象から外しているので見ない。
export const isTarget = (path: string): boolean => TARGET_RE.test(path) && !isVendored(path);

/** JSDoc の型のうち、`any` として扱われるものなら、その書き方を返す。 */
function anyLike(node: Node): string | null {
  if (node.kind === SyntaxKind.AnyKeyword) return "any";
  if (node.kind === SyntaxKind.JSDocAllType) return "*";
  // 型名の無い `?` は、中身の型が空（pos === end）の JSDocNullableType として解析される。
  if (isJSDocNullableType(node) && node.type.pos === node.type.end) return "?";
  if (
    isTypeReferenceNode(node) &&
    isIdentifier(node.typeName) &&
    node.typeName.text === "Object" &&
    node.typeArguments === undefined
  )
    return "Object";
  // `Function` は呼び出しの戻り値が `any` になる（`f().x` を tsc が検査しない）。
  if (
    isTypeReferenceNode(node) &&
    isIdentifier(node.typeName) &&
    (node.typeName.text === "Function" || node.typeName.text === "function")
  )
    return "Function";
  return null;
}

/**
 * 括弧に付いた `@type` が、型の検査を外す表明か。`@type {const}` は TypeScript の `as const` と同じで、
 * 値から型を狭めるだけで検査を外さないので、表明として扱わない（`oxlint.config.ts` も `as const` を許している）。
 */
function isCast(tag: JSDocTypeTag | undefined): boolean {
  if (tag === undefined || !isJSDocTypeExpression(tag.typeExpression)) return false;
  const type = tag.typeExpression.type;
  return !(
    isTypeReferenceNode(type) &&
    isIdentifier(type.typeName) &&
    type.typeName.text === "const"
  );
}

/**
 * 括弧そのものに付いた `@type`。`getAllJSDocTags` は親の宣言の JSDoc までさかのぼるので、
 * `/** @type {X} *\/ const v = (w);` の宣言の注釈まで表明として数えてしまう。TypeScript が表明として読むのは、
 * 括弧の直前に置いた JSDoc だけである。同じ括弧に複数の `@type` があるときも、すべて返す。
 */
function ownTypeTags(node: ParenthesizedExpression): readonly JSDocTypeTag[] {
  return getAllJSDocTags(node, isJSDocTypeTag).filter((tag) => tag.parent.parent === node);
}

/** 1 ファイルの違反（`行: 理由`）。 */
export function findEscapes(path: string, text: string): string[] {
  return withSourceFile({ fileName: path, sourceText: text, scriptKind: ScriptKind.JS }, (sf) => {
    const out: string[] = [];
    const seenComments = new Set<number>();
    const lineOf = (pos: number) => sf.getLineAndCharacterOfPosition(pos).line + 1;
    const visit = (node: Node) => {
      // 文頭の括弧に付く JSDoc は、元の JSDoc に加えて長さ 0 の合成 JSDoc にも同じ子が付く。二重に数えないよう飛ばす。
      if (node.kind === SyntaxKind.JSDoc && node.pos === node.end) return;
      // コメントは、トークンを含むすべての子の前と後ろに付く。同じコメントを 2 回数えないよう、位置で重複を除く。
      for (const range of [
        ...(getLeadingCommentRanges(text, node.pos) ?? []),
        ...(getTrailingCommentRanges(text, node.end) ?? []),
      ]) {
        if (seenComments.has(range.pos)) continue;
        seenComments.add(range.pos);
        const d = directiveOf(text.slice(range.pos, range.end));
        if (d) out.push(`${lineOf(range.pos + d.offset)}: ${d.name} で型の検査を外さない`);
      }
      if (isParenthesizedExpression(node) && ownTypeTags(node).some(isCast)) {
        out.push(
          `${lineOf(node.getStart(sf))}: JSDoc の型の表明（/** @type {X} */ (v)）を使わない。型ガードで絞る`,
        );
      }
      const any = anyLike(node);
      if (any) out.push(`${lineOf(node.getStart(sf))}: JSDoc の型に ${any} を書かない`);
      for (const child of node.getChildren(sf)) visit(child);
    };
    visit(sf);
    return out;
  });
}

function main(cwd = "."): number {
  let root: string;
  let files: string[];
  try {
    root = repoRoot(cwd);
    files = listFiles(root, ["skills"]).filter(isTarget);
  } catch (error) {
    console.error(`jsdoc-types: ${errorMessage(error)}`);
    return 2;
  }
  // 対象が 0 件なのは、対象が無いのではなく走査の範囲を取り違えている（判定できない）。
  if (files.length === 0) {
    console.error(`jsdoc-types: 対象のファイルが 0 件（${root}）。判定できないので失敗にする`);
    return 2;
  }
  const violations: string[] = [];
  for (const file of files) {
    // 作業ツリーから消して、まだ index に残っているファイルは、消す途中なので読まない。
    if (!existsSync(join(root, file))) continue;
    const text = readFileSync(join(root, file), "utf8");
    for (const v of findEscapes(file, text)) violations.push(`${file}:${v}`);
  }
  if (violations.length) {
    console.error("jsdoc-types: 型の検査を外す JSDoc の書き方:");
    for (const v of violations) console.error(`  - ${v}`);
    console.error(
      "Fix: 型ガード・instanceof・typeof で絞り、JSDoc には具体的な型か unknown を書く（docs/tooling.md「型の検査」）。",
    );
    return 1;
  }
  console.log(`jsdoc-types: OK（${files.length} 件）`);
  return 0;
}

if (isCliEntry(import.meta.url)) process.exit(main());
