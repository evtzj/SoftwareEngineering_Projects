import { languages } from "./logic.js";
import { buildCodeReport } from "./code-report.js";
export function readReportBackup(value, name = "导入报告") {
  const snapshots = Array.isArray(value)
    ? value
    : [
        {
          version: 1,
          id: crypto.randomUUID(),
          name,
          date: new Date().toISOString(),
          report: value,
        },
      ];
  if (!snapshots.length || !validSnapshots(snapshots))
    throw new Error("请选择本网站导出的报告 JSON 或历史备份。");
  // 导入的是历史结果，不用当前分析规则重写过去的数字。
  return structuredClone(snapshots);
}
export function createSnapshot(
  name,
  files,
  id = crypto.randomUUID(),
  date = new Date().toISOString(),
) {
  return {
    version: 1,
    id,
    name: name.trim().slice(0, 80) || "项目统计",
    date,
    report: buildCodeReport(structuredClone(files)),
  };
}
export function validSnapshots(value) {
  const count = (n) => Number.isSafeInteger(n) && n >= 0;
  const lines = (row) =>
    row &&
    ["code", "blank", "comment", "total"].every((k) => count(row[k])) &&
    row.total === row.code + row.blank + row.comment;
  const metric = (n) => n === null || (Number.isFinite(n) && n >= 0);
  const totals = (row) =>
    lines(row) &&
    count(row.files) &&
    typeof row.language === "string" &&
    ["functionCount", "max", "min", "mean", "median"].every((k) =>
      metric(row[k]),
    );
  const definition = (fn) =>
    fn &&
    typeof fn.name === "string" &&
    count(fn.startLine) &&
    fn.startLine > 0 &&
    count(fn.endLine) &&
    fn.endLine >= fn.startLine &&
    count(fn.length) &&
    fn.length <= fn.endLine - fn.startLine + 1;
  return (
    Array.isArray(value) &&
    new Set(value.map((s) => s?.id)).size === value.length &&
    value.every(
      (s) =>
        s?.version === 1 &&
        typeof s.id === "string" &&
        typeof s.name === "string" &&
        typeof s.date === "string" &&
        Number.isFinite(Date.parse(s.date)) &&
        s.report &&
        s.report.policy &&
        typeof s.report.policy === "object" &&
        Object.values(s.report.policy).every((v) => typeof v === "string") &&
        Array.isArray(s.report.files) &&
        Array.isArray(s.report.functions) &&
        s.report.functions.every(
          (fn) =>
            definition(fn) &&
            typeof fn.file === "string" &&
            typeof fn.language === "string",
        ) &&
        Array.isArray(s.report.summary) &&
        totals(s.report.total) &&
        s.report.summary.every(
          (row) => totals(row) && Object.hasOwn(languages, row.key),
        ) &&
        s.report.files.every(
          (f) =>
            lines(f) &&
            typeof f.name === "string" &&
            Object.hasOwn(languages, f.language) &&
            Array.isArray(f.functions) &&
            f.functions.every(definition),
        ),
    )
  );
}
export function compareSnapshots(before, after) {
  if (before.id === after.id) throw new Error("请选择两份不同的报告。");
  if (
    JSON.stringify(before.report.policy) !== JSON.stringify(after.report.policy)
  )
    throw new Error("两份报告的统计口径不同，无法直接比较。");
  const delta = (a, b) =>
    a === null || b === null || !Number.isFinite(a) || !Number.isFinite(b)
      ? null
      : b - a;
  const metrics = [
    "files",
    "code",
    "blank",
    "comment",
    "total",
    "functionCount",
  ].map((key) => ({
    key,
    before: before.report.total[key],
    after: after.report.total[key],
    delta: delta(before.report.total[key], after.report.total[key]),
  }));
  const keys = [
    ...new Set(
      [...before.report.summary, ...after.report.summary].map((r) => r.key),
    ),
  ];
  const languages = keys.map((key) => {
    const a = before.report.summary.find((r) => r.key === key),
      b = after.report.summary.find((r) => r.key === key);
    return {
      language: (b || a).language,
      before: a?.code ?? 0,
      after: b?.code ?? 0,
      delta: (b?.code ?? 0) - (a?.code ?? 0),
      functionDelta: delta(a ? a.functionCount : 0, b ? b.functionCount : 0),
    };
  });
  return { before: before.name, after: after.name, metrics, languages };
}
export function comparisonCSV(comparison) {
  const labels = {
    files: "源文件数",
    code: "代码行",
    blank: "空行",
    comment: "注释行",
    total: "总行数",
    functionCount: "函数个数",
  };
  const cell = (v) => '"' + String(v ?? "").replaceAll('"', '""') + '"';
  return (
    "\ufeff" +
    [
      ["指标", comparison.before, comparison.after, "变化"],
      ...comparison.metrics.map((m) => [
        labels[m.key],
        m.before,
        m.after,
        m.delta,
      ]),
      [],
      ["语言", "原代码行", "新代码行", "代码行变化", "函数数变化"],
      ...comparison.languages.map((r) => [
        r.language,
        r.before,
        r.after,
        r.delta,
        r.functionDelta,
      ]),
    ]
      .map((row) => row.map(cell).join(","))
      .join("\r\n")
  );
}
