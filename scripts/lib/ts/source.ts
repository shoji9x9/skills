// TypeScript の同期コンパイラ API（`typescript/sync`）を共有して使うための補助。
//
// `new API()` はネイティブの子プロセスを 1 つ起動する。ファイルごとに作り直すと起動の費用が重なるので、
// 1 プロセスにつき 1 つの `API` を使い回す（`typescript/sync` は子プロセスを `unref` し、終了時に片付ける）。
// 作った `RetainedSourceFile` は、コールバックが終わり次第 `dispose()` してコンパイラ側の保持を解放する。
import { API, type ScriptKind, type TranspileOptions, type TranspileOutput } from "typescript/sync";
import {
  type Node,
  type SourceFile,
  isCallExpression,
  isIdentifier,
  isStringLiteralLikeNode,
} from "typescript/ast";

let sharedApi: API | undefined;

function tsApi(): API {
  sharedApi ??= new API();
  return sharedApi;
}

/** ソーステキストを解析して `SourceFile` を `fn` に渡し、戻り値を得た後に保持を解放する。 */
export function withSourceFile<T>(
  input: { fileName: string; sourceText: string; scriptKind?: ScriptKind },
  fn: (sourceFile: SourceFile) => T,
): T {
  const options = input.scriptKind === undefined ? undefined : { scriptKind: input.scriptKind };
  const retained = tsApi().createSourceFile(input.fileName, input.sourceText, options);
  try {
    return fn(retained.sourceFile);
  } finally {
    retained.dispose();
  }
}

/** TypeScript の `transpileModule` を共有の `API` で実行する。 */
export function transpileModule(input: string, options?: TranspileOptions): TranspileOutput {
  return tsApi().transpileModule(input, options);
}

/**
 * ファイルの中の import・export from・`import()`・`import = require()`・`require()` のモジュール指定子を返す。
 * `SourceFile.imports` に加えて、TypeScript ファイルの中の `require("...")` も構文木から拾う。
 * 文字列やコメントの中の `from "..."` は構文木に現れないので拾わない。
 */
export function importedFiles(
  fileName: string,
  sourceText: string,
  scriptKind?: ScriptKind,
): string[] {
  return withSourceFile({ fileName, sourceText, scriptKind }, (sf) => {
    const specifiers = new Set<string>();
    for (const node of sf.imports) {
      if (isStringLiteralLikeNode(node)) specifiers.add(node.text);
    }
    const visit = (node: Node): void => {
      if (
        isCallExpression(node) &&
        isIdentifier(node.expression) &&
        node.expression.text === "require" &&
        node.arguments.length > 0 &&
        isStringLiteralLikeNode(node.arguments[0])
      ) {
        specifiers.add(node.arguments[0].text);
      }
      node.forEachChild(visit);
    };
    visit(sf);
    return [...specifiers];
  });
}
