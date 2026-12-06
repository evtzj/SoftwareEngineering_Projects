import { Parser, Language } from "./vendor/tree-sitter.js";
import { styleFunctions, sqlFunctions } from "./code-extra-analysis.js";
import { countCode } from "./logic.js";
import {
  conditionalSources,
  conditionalFunctionChunks,
  maskCLiterals,
} from "./code-preprocessor.js";

const grammars = {
  c: "c",
  cpp: "cpp",
  java: "java",
  python: "python",
  csharp: "c-sharp",
  javascript: "javascript",
  typescript: "typescript",
};
const definitions = {
  c: new Set(["function_definition"]),
  cpp: new Set(["function_definition"]),
  java: new Set([
    "method_declaration",
    "constructor_declaration",
    "compact_constructor_declaration",
  ]),
  python: new Set(["function_definition"]),
  csharp: new Set([
    "method_declaration",
    "constructor_declaration",
    "destructor_declaration",
    "local_function_statement",
    "operator_declaration",
    "conversion_operator_declaration",
  ]),
  javascript: new Set([
    "function_declaration",
    "generator_function_declaration",
    "function_expression",
    "generator_function",
    "arrow_function",
    "method_definition",
  ]),
  typescript: new Set([
    "function_declaration",
    "generator_function_declaration",
    "function_expression",
    "generator_function",
    "arrow_function",
    "method_definition",
  ]),
};
let initialized;
const loaded = new Map();

async function loadGrammar(name) {
  initialized ??= Parser.init({
    locateFile: () =>
      new URL("./vendor/tree-sitter.wasm", import.meta.url).href,
  });
  await initialized;
  if (!loaded.has(name)) {
    const url = new URL(`./vendor/tree-sitter-${name}.wasm`, import.meta.url);
    // 浏览器和 Node 共用算法；Node 的 Language.load 接收本地文件路径。
    const source =
      url.protocol === "file:"
        ? (await import("node:url")).fileURLToPath(url)
        : url.href;
    loaded.set(name, await Language.load(source));
  }
  return loaded.get(name);
}
function walk(root, visit) {
  const stack = [root];
  while (stack.length) {
    const node = stack.pop();
    visit(node);
    const children = node.namedChildren;
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
  }
}
function functionName(node) {
  const name = node.childForFieldName("name");
  if (name) return name.text;
  let declarator = node.childForFieldName("declarator");
  while (declarator) {
    if (declarator.type === "function_declarator") {
      const parameters = declarator.childForFieldName("parameters");
      if (declarator.hasError && parameters) {
        const prefix = node.text.slice(
          0,
          parameters.startIndex - node.startIndex,
        );
        const identifier = /([A-Za-z_]\w*(?:::[A-Za-z_]\w*)*)\s*$/.exec(prefix);
        if (identifier) return identifier[1];
      }
      return declarator.childForFieldName("declarator")?.text || "匿名函数";
    }
    declarator = declarator.childForFieldName("declarator");
  }
  if (
    ["variable_declarator", "pair", "public_field_definition"].includes(
      node.parent?.type,
    )
  ) {
    return (
      (
        node.parent.childForFieldName("name") ||
        node.parent.childForFieldName("key")
      )?.text || "匿名函数"
    );
  }
  return node.type.includes("operator") ? "operator" : "匿名函数";
}
function hasClosedCDefinition(node, body) {
  // 宏标注或条件编译可能让函数内部产生 ERROR，但定义名、参数和边界仍可定位。
  if (
    body.type !== "compound_statement" ||
    body.lastChild?.type !== "}" ||
    body.lastChild.isMissing
  )
    return false;
  let declarator = node.childForFieldName("declarator");
  while (declarator && declarator.type !== "function_declarator")
    declarator = declarator.childForFieldName("declarator");
  if (!declarator || functionName(node) === "匿名函数") return false;
  const header = maskCLiterals(
    node.text.slice(0, body.startIndex - node.startIndex),
  );
  let depth = 0;
  for (const char of header) {
    if (char === "(") depth++;
    if (char === ")" && --depth < 0) return false;
  }
  return header.includes("(") && depth === 0;
}
const cControlWords = new Set([
  "if",
  "else",
  "for",
  "while",
  "switch",
  "catch",
  "do",
  "sizeof",
  "alignof",
  "return",
]);
function cSignature(node, body, parser, maskedSource) {
  const prefix = node.firstNamedChild;
  if (node.hasError && prefix?.type === "macro_type_specifier") {
    const header = maskedSource.slice(prefix.endIndex, body.startIndex);
    const start = header.search(/\S/);
    if (start >= 0 && header.slice(0, start).includes("\n")) {
      // 行首的独立宏调用有时被当成后续函数的返回类型。
      const probe = parser.parse(header.slice(start) + "{}");
      try {
        const definition = probe.rootNode.firstNamedChild;
        if (
          !probe.rootNode.hasError &&
          probe.rootNode.namedChildCount === 1 &&
          definition?.type === "function_definition" &&
          functionName(definition) === functionName(node)
        ) {
          const startLine =
            node.startPosition.row +
            1 +
            maskedSource
              .slice(node.startIndex, prefix.endIndex + start)
              .split("\n").length -
            1;
          return { name: functionName(definition), startLine };
        }
      } finally {
        probe.delete();
      }
    }
  }
  let declarator = node.childForFieldName("declarator");
  if (!declarator?.hasError)
    return { name: functionName(node), startLine: node.startPosition.row + 1 };
  const ownHeader = maskCLiterals(
    node.text.slice(0, body.startIndex - node.startIndex),
  );
  // 标注宏只会影响类型解析；没有跨越其他语句时，保留已经定位的函数签名。
  if (!/[;{}]/.test(ownHeader))
    return { name: functionName(node), startLine: node.startPosition.row + 1 };
  let start = 0,
    depth = 0;
  for (let index = body.startIndex - 1; index >= 0; index--) {
    const char = maskedSource[index];
    if (char === ")") depth++;
    else if (char === "(") depth--;
    else if (depth === 0 && ";{}".includes(char)) {
      start = index + 1;
      break;
    }
  }
  const header = maskedSource.slice(start, body.startIndex);
  const leading = header.search(/\S/);
  if (leading < 0) return null;
  const probe = parser.parse(header + "{}");
  try {
    const definition = probe.rootNode.namedChildren.find(
      (child) => child.type === "function_definition",
    );
    if (!definition) return null;
    const name = functionName(definition);
    return {
      name,
      startLine: maskedSource.slice(0, start + leading).split("\n").length,
    };
  } finally {
    probe.delete();
  }
}
function countLines(source, comments) {
  const pieces = [];
  let offset = 0;
  for (const comment of comments.sort((a, b) => a.startIndex - b.startIndex)) {
    pieces.push(source.slice(offset, comment.startIndex));
    pieces.push(
      source.slice(comment.startIndex, comment.endIndex).replace(/[^\n]/g, " "),
    );
    offset = comment.endIndex;
  }
  pieces.push(source.slice(offset));
  const original = source.split("\n"),
    masked = pieces.join("").split("\n");
  if (original.at(-1) === "") {
    original.pop();
    masked.pop();
  }
  const counts = { total: original.length, code: 0, blank: 0, comment: 0 };
  original.forEach((line, index) => {
    if (!line.trim()) counts.blank++;
    else if (masked[index].trim()) counts.code++;
    else counts.comment++;
  });
  return counts;
}

export async function analyzeSource({ name, language, text }) {
  const source = text.replace(/\r\n?/g, "\n");
  if (["css", "json", "scss", "sql", "html"].includes(language)) {
    let functions = [],
      partial = false;
    if (language === "scss" || language === "sql") {
      ({ functions, partial } =
        language === "scss" ? styleFunctions(source) : sqlFunctions(source));
    }
    if (language === "html") {
      // Mask HTML comments before looking for executable script blocks.
      const document = source.replace(/<!--[\s\S]*?-->/g, (value) =>
        value.replace(/[^\n]/g, " "),
      );
      for (const match of document.matchAll(
        /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi,
      )) {
        const type = /\btype\s*=\s*["']([^"']+)["']/i.exec(match[1])?.[1];
        if (
          type &&
          ![
            "module",
            "text/javascript",
            "application/javascript",
            "text/typescript",
          ].includes(type.toLowerCase())
        )
          continue;
        const offset = match.index + match[0].indexOf(">") + 1;
        const embedded = await analyzeSource({
          name: "embedded." + (type === "text/typescript" ? "ts" : "js"),
          language: type === "text/typescript" ? "typescript" : "javascript",
          text: match[2],
        });
        const lineOffset = source.slice(0, offset).split("\n").length - 1;
        functions.push(
          ...embedded.functions.map((fn) => ({
            ...fn,
            startLine: fn.startLine + lineOffset,
            endLine: fn.endLine + lineOffset,
          })),
        );
        partial ||= embedded.functionStatus !== "complete";
      }
    }
    return {
      name,
      language,
      ...countCode(source, language),
      functions,
      functionStatus: partial ? "partial" : "complete",
      warning: partial
        ? "部分函数定义无法识别，当前为部分统计；SQL 仅支持美元引号或 BEGIN/END 函数体"
        : "",
    };
  }
  if (!grammars[language])
    return {
      name,
      language,
      ...countCode(source, language),
      functions: [],
      functionStatus: "unsupported",
      warning: "此语言仅统计行数",
    };
  let parser, tree;
  try {
    const grammar =
      language === "typescript" && /\.tsx$/i.test(name)
        ? "tsx"
        : grammars[language];
    const loadedGrammar = await loadGrammar(grammar);
    parser = new Parser();
    parser.setLanguage(loadedGrammar);
    tree = parser.parse(source);
    const comments = [],
      records = new Map();
    const sourceLines = source.split("\n");
    const collect = (root, original = false, view = source, lineOffset = 0) => {
      const maskedSource = ["c", "cpp"].includes(language)
        ? maskCLiterals(view)
        : "";
      walk(root, (node) => {
        if (
          original &&
          ["comment", "line_comment", "block_comment"].includes(node.type)
        )
          comments.push(node);
        if (!definitions[language].has(node.type)) return;
        // 只统计有实现的定义，忽略接口/抽象方法和 C/C++ 原型声明。
        const body = node.childForFieldName("body");
        if (!body) return;
        if (
          node.hasError &&
          (!["c", "cpp"].includes(language) ||
            !hasClosedCDefinition(node, body))
        )
          return;
        const signature = ["c", "cpp"].includes(language)
          ? cSignature(node, body, parser, maskedSource)
          : { name: functionName(node), startLine: node.startPosition.row + 1 };
        if (
          !signature ||
          (["c", "cpp"].includes(language) &&
            (cControlWords.has(signature.name) ||
              signature.name === "匿名函数"))
        )
          return;
        const startLine = signature.startLine + lineOffset;
        const endLine =
          node.endPosition.row +
          (node.endPosition.column > 0 ? 1 : 0) +
          lineOffset;
        const length = sourceLines
          .slice(startLine - 1, endLine)
          .filter((line) => line.trim()).length;
        const name = signature.name;
        const key = `${name}:${body.startPosition.row + lineOffset}:${body.startPosition.column}`;
        const previous = records.get(key);
        // 同一函数体在分支视图中可能重复出现，优先采用函数体完整的边界。
        if (previous && (!previous.bodyError || body.hasError)) {
          if (startLine < previous.fn.startLine) {
            previous.fn.startLine = startLine;
            previous.fn.length = sourceLines
              .slice(startLine - 1, previous.fn.endLine)
              .filter((line) => line.trim()).length;
          }
          return;
        }
        records.set(key, {
          bodyError: body.hasError,
          bodyStartLine: body.startPosition.row + 1 + lineOffset,
          fn: {
            name,
            startLine,
            endLine,
            length,
            status: node.hasError ? "partial" : "complete",
          },
        });
      });
      // 旧式 C 允许省略 int 返回类型，例如 Tiny 编译器样例中的 main(... )。
      if (original && language === "c") {
        for (const match of maskedSource.matchAll(
          /^[ \t]*main\s*\([^;{}]*\)\s*\{/gm,
        )) {
          const open = match.index + match[0].lastIndexOf("{");
          const row = maskedSource.slice(0, open).split("\n").length - 1;
          const column = open - maskedSource.lastIndexOf("\n", open) - 1;
          const key = `main:${row}:${column}`;
          if (records.has(key)) continue;
          let depth = 1,
            end = open + 1;
          while (end < maskedSource.length && depth) {
            if (maskedSource[end] === "{") depth++;
            if (maskedSource[end] === "}") depth--;
            end++;
          }
          if (depth) continue;
          const startLine = maskedSource
              .slice(0, match.index)
              .split("\n").length,
            endLine = maskedSource.slice(0, end).split("\n").length;
          records.set(key, {
            bodyError: true,
            fn: {
              name: "main",
              startLine,
              endLine,
              length: sourceLines
                .slice(startLine - 1, endLine)
                .filter((line) => line.trim()).length,
              status: "partial",
            },
          });
        }
      }
    };
    collect(tree.rootNode, true);
    const partial = tree.rootNode.hasError;
    if (partial && ["c", "cpp"].includes(language)) {
      const views = conditionalSources(source);
      for (const view of views) {
        const branchTree = parser.parse(view);
        try {
          collect(branchTree.rootNode, false, view);
        } finally {
          branchTree.delete();
        }
      }
      // Cython 的 C 文件同时包含 __cplusplus 分支中的模板函数。
      if (language === "c" && /\btemplate\s*</.test(maskCLiterals(source))) {
        const cppParser = new Parser();
        try {
          cppParser.setLanguage(await loadGrammar("cpp"));
          for (const view of [source, ...views]) {
            const branchTree = cppParser.parse(view);
            try {
              collect(branchTree.rootNode, false, view);
            } finally {
              branchTree.delete();
            }
          }
        } finally {
          cppParser.delete();
        }
      }
      const chunks = conditionalFunctionChunks(
        source,
        [...records.values()]
          .map((record) => ({
            startLine: record.bodyStartLine,
            endLine: record.fn.endLine,
          }))
          .filter((body) => body.startLine),
      );
      for (const chunk of chunks) {
        for (const view of conditionalSources(chunk.source)) {
          const branchTree = parser.parse(view);
          try {
            collect(branchTree.rootNode, false, view, chunk.startLine - 1);
          } finally {
            branchTree.delete();
          }
        }
      }
    }
    const functions = [...records.values()]
      .map((record) => record.fn)
      .sort((a, b) => a.startLine - b.startLine || a.endLine - b.endLine);
    return {
      name,
      language,
      ...countLines(source, comments),
      functions,
      functionStatus: partial ? "partial" : "complete",
      warning: partial
        ? "部分统计：源码含宏、条件编译或语法错误；已保留可定位的函数定义，未执行预处理，结果可能有遗漏"
        : "",
    };
  } catch (error) {
    return {
      name,
      language,
      ...countCode(source, language),
      functions: [],
      functionStatus: "failed",
      warning: `语法分析失败：${error.message}`,
    };
  } finally {
    tree?.delete();
    parser?.delete();
  }
}
