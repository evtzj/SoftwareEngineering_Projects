// 保留物理行号，只遮蔽条件分支；不求宏值、不执行源码，也不展开宏函数。
export function maskCLiterals(source) {
  return source.replace(
    /(?:u8|u|U|L)?R"([^ ()\\\t\r\n]{0,16})\([\s\S]*?\)\1"|\/\*[\s\S]*?\*\/|\/\/(?:\\\n|[^\n])*|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'/g,
    (value) => value.replace(/[^\n]/g, " "),
  );
}

function conditionalLayout(source) {
  const lines = source.split("\n"),
    masked = maskCLiterals(source).split("\n");
  const directives = new Set(),
    groups = [],
    stack = [];
  for (let index = 0; index < lines.length; index++) {
    const directive = /^\s*#\s*(\w+)/.exec(masked[index]);
    if (!directive) continue;
    const start = index;
    directives.add(index);
    while (/\\\s*$/.test(lines[index]) && index + 1 < lines.length)
      directives.add(++index);
    const kind = directive[1];
    if (["if", "ifdef", "ifndef"].includes(kind)) {
      const group = {
        start,
        branches: [{ start: index + 1, end: lines.length }],
      };
      groups.push(group);
      stack.push(group);
    } else if (["else", "elif"].includes(kind) && stack.length) {
      const group = stack.at(-1);
      group.branches.at(-1).end = start;
      group.branches.push({ start: index + 1, end: lines.length });
    } else if (kind === "endif" && stack.length) {
      const group = stack.pop();
      group.branches.at(-1).end = start;
      group.end = start;
    }
  }
  return { lines, directives, groups };
}

// 条件签名后的共享函数体单独解析，避免文件前面不兼容的分支遮住定义。
export function conditionalFunctionChunks(source, bodies) {
  const { lines, groups } = conditionalLayout(source);
  const endings = new Map(groups.map((group) => [group.end, group.start]));
  const ranges = new Map();
  for (const { startLine, endLine } of bodies) {
    let start = startLine - 1;
    for (let index = startLine - 2; index >= 0; index--) {
      if (!lines[index].trim()) continue;
      if (!/^\s*#\s*endif\b/.test(lines[index])) break;
      if (endings.has(index)) start = Math.min(start, endings.get(index));
    }
    if (start < startLine - 1)
      ranges.set(`${start}:${endLine}`, {
        startLine: start + 1,
        source: lines.slice(start, endLine).join("\n"),
      });
  }
  return [...ranges.values()];
}

export function conditionalSources(source) {
  const { lines, directives, groups } = conditionalLayout(source);
  if (!groups.length) return [];
  const views = [];
  const choices = Math.max(...groups.map((group) => group.branches.length));
  for (let choice = 0; choice < choices; choice++) {
    const hidden = new Int32Array(lines.length + 1);
    for (const group of groups) {
      const selected = Math.min(choice, group.branches.length - 1);
      group.branches.forEach((branch, index) => {
        if (index !== selected) {
          hidden[branch.start]++;
          hidden[branch.end]--;
        }
      });
    }
    let depth = 0;
    const view = lines
      .map((line, index) => {
        depth += hidden[index];
        return depth || directives.has(index) ? line.replace(/./g, " ") : line;
      })
      .join("\n");
    if (!views.includes(view)) views.push(view);
  }
  return views;
}
