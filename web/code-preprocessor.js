// 保留物理行号，只遮蔽条件分支；不求宏值、不执行源码，也不展开宏函数。
export function maskCLiterals(source) {
  return source.replace(
    /(?:u8|u|U|L)?R"([^ ()\\\t\r\n]{0,16})\([\s\S]*?\)\1"|\/\*[\s\S]*?\*\/|\/\/(?:\\\n|[^\n])*|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'/g,
    (value) => value.replace(/[^\n]/g, " "),
  );
}

export function conditionalSources(source) {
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
      const group = { branches: [{ start: index + 1, end: lines.length }] };
      groups.push(group);
      stack.push(group);
    } else if (["else", "elif"].includes(kind) && stack.length) {
      const group = stack.at(-1);
      group.branches.at(-1).end = start;
      group.branches.push({ start: index + 1, end: lines.length });
    } else if (kind === "endif" && stack.length)
      stack.pop().branches.at(-1).end = start;
  }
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
