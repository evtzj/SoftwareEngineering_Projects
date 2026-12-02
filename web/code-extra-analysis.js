// Supplemental definitions for document and style languages. Strings/comments
// are masked so braces and keywords inside them cannot create fake functions.
function mask(source, sql = false) {
  return source.replace(sql
    ? /--[^\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|"(?:""|[^"])*"/g
    : /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'/g,
  text => text.replace(/[^\n]/g, ' '));
}
function definition(source, name, start, end) {
  const startLine = source.slice(0, start).split('\n').length;
  const endLine = source.slice(0, end).split('\n').length;
  const length = source.split('\n').slice(startLine - 1, endLine).filter(line => line.trim()).length;
  return { name, startLine, endLine, length };
}
export function styleFunctions(source) {
  const masked = mask(source), functions = [];
  let partial = false;
  for (const match of masked.matchAll(/@(function|mixin)\s+([\w-]+)/g)) {
    const open = masked.indexOf('{', match.index + match[0].length);
    if (open < 0 || masked.slice(match.index, open).includes(';')) { partial = true; continue; }
    let depth = 1, end = open + 1;
    while (end < masked.length && depth) {
      if (masked[end] === '{') depth++;
      if (masked[end] === '}') depth--;
      end++;
    }
    if (depth) { partial = true; continue; }
    functions.push(definition(source, match[2], match.index, end));
  }
  return { functions, partial };
}
export function sqlFunctions(source) {
  const masked = mask(source, true), functions = [];
  let partial = false;
  const starts = [...masked.matchAll(/\bCREATE\s+(?:OR\s+(?:REPLACE|ALTER)\s+)?(?:FUNCTION|PROCEDURE)\s+([\w.]+)/gi)];
  for (const [index, match] of starts.entries()) {
    const limit = starts[index + 1]?.index ?? source.length;
    const body = masked.slice(match.index, limit);
    // PostgreSQL dollar-quoted bodies; BEGIN/END bodies in common SQL dialects.
    const dollar = /\$(?:[A-Za-z_]\w*)?\$/.exec(body);
    let end;
    if (dollar) {
      const close = body.indexOf(dollar[0], dollar.index + dollar[0].length);
      if (close >= 0) end = match.index + close + dollar[0].length;
    } else {
      const begin = /\bBEGIN\b/i.exec(body);
      if (begin) {
        // Procedural control flow differs by dialect; do not guess its boundary.
        if (/\b(?:IF|LOOP|WHILE|REPEAT)\b/i.test(body.slice(begin.index))) { partial = true; continue; }
        let depth = 0;
        for (const token of body.slice(begin.index).matchAll(/\b(BEGIN|CASE|END)\b/gi)) {
          if (token[0].toUpperCase() === 'END') depth--; else depth++;
          if (depth === 0) { end = match.index + begin.index + token.index + token[0].length; break; }
        }
      }
    }
    if (end === undefined) { partial = true; continue; }
    functions.push(definition(source, match[1], match.index, end));
  }
  return { functions, partial };
}
