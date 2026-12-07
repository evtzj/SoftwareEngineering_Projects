import { languages } from "./logic.js";

export const summaryColumns = [
  ["language", "语言"],
  ["files", "源文件数"],
  ["code", "代码行数"],
  ["blank", "空行数"],
  ["comment", "注释行数"],
  ["total", "总行数"],
  ["functionCount", "函数个数"],
  ["max", "最大值"],
  ["min", "最小值"],
  ["mean", "均值"],
  ["median", "中位数"],
];
export const metricPolicy = {
  lines:
    "按物理行计；混合行归代码，纯注释行归注释，空行单列，末尾换行不额外计行。Python 三引号字符串归代码。",
  functions:
    "统计有实现的函数、方法及构造/析构函数；包含嵌套函数。Python 统计 def/async def，不计 lambda。JavaScript/TypeScript 包含箭头与匿名函数。C/C++/Java/C# 不计 lambda，C# 不计属性访问器。CSS/JSON 不定义函数，函数个数为 0；HTML/Vue 统计内嵌 JavaScript/TypeScript script，SCSS 统计 @function/@mixin，SQL 支持美元引号或 BEGIN/END 函数体。",
  length:
    "函数长度为定义首行到末行的非空白行数（含签名、括号和注释行，排除空行及仅空格/制表符的行）；不含 Python 装饰器。嵌套函数各计一次，外层长度包含内层。",
  aggregation:
    "最大值、最小值、均值、中位数均针对同一语言全部函数长度；合计按所有函数重新计算，不平均各语言的均值。均值保留两位小数。",
  missing:
    "确认无函数时，函数个数和四个长度指标均填 0。解析不完整时汇总可定位的定义并标明部分统计；没有可用结果时，表格写“未识别”，JSON 保留 null。",
  headers:
    ".h 默认归 C；C++ 头文件请选择 .hpp/.hxx/.hh，或使用粘贴模式选择 C++。C/C++ 遇到解析问题时尝试保留条件分支中可定位的函数，按名称与函数体位置合并重复记录；不求宏值、不展开宏或外部文件，也不等同于某个编译配置的有效函数数。",
  input:
    "按扩展名纳入支持的源码。Python 源文件指 .py，类型声明文件 .pyi 不计入。保留 coverage、vendor、build、dist 目录内的源码，跳过版本控制元数据、依赖环境和缓存。",
};
function lengthStats(lengths, available) {
  if (!lengths.length) {
    const empty = available ? 0 : null;
    return { max: empty, min: empty, mean: empty, median: empty };
  }
  const sorted = [...lengths].sort((a, b) => a - b),
    mid = Math.floor(sorted.length / 2);
  return {
    max: sorted.at(-1),
    min: sorted[0],
    mean:
      Math.round((sorted.reduce((a, b) => a + b, 0) / sorted.length) * 100) /
      100,
    median:
      sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2,
  };
}
function summarize(files, key) {
  const complete = files.every((f) => f.functionStatus === "complete");
  const lengths = files.flatMap((f) => f.functions.map((fn) => fn.length));
  const available = complete || lengths.length > 0;
  const counts = files.reduce(
    (sum, f) => {
      for (const k of ["total", "code", "blank", "comment"]) sum[k] += f[k];
      return sum;
    },
    { total: 0, code: 0, blank: 0, comment: 0 },
  );
  return {
    language: key === "total" ? "SUM / 合计" : languages[key].label,
    key,
    files: files.length,
    ...counts,
    functionCount: available ? lengths.length : null,
    ...lengthStats(lengths, available),
    functionStatus: complete ? "complete" : "incomplete",
  };
}
export function buildCodeReport(files) {
  const core = ["c", "cpp", "java", "python", "csharp"];
  const keys = [
    ...core,
    ...Object.keys(languages).filter(
      (key) => !core.includes(key) && files.some((f) => f.language === key),
    ),
  ];
  return {
    title: "代码量统计",
    policy: metricPolicy,
    summary: keys.map((key) =>
      summarize(
        files.filter((f) => f.language === key),
        key,
      ),
    ),
    total: summarize(files, "total"),
    files,
    functions: files.flatMap((f) =>
      f.functions.map((fn) => ({
        file: f.name,
        language: languages[f.language].label,
        ...fn,
        status: fn.status || f.functionStatus,
      })),
    ),
  };
}
export function summaryRows(report) {
  return [...report.summary, report.total].map((row) => {
    const values = { ...row };
    for (const key of ["functionCount", "max", "min", "mean", "median"])
      values[key] ??= row.functionCount === 0 ? 0 : "未识别";
    return values;
  });
}
export function reportTables(report) {
  return [
    {
      name: "语言汇总",
      columns: summaryColumns,
      rows: summaryRows(report),
    },
    {
      name: "文件明细",
      columns: [
        ["name", "文件"],
        ["languageLabel", "语言"],
        ["code", "代码行数"],
        ["blank", "空行数"],
        ["comment", "注释行数"],
        ["total", "总行数"],
        ["functionCount", "函数个数"],
        ["warning", "说明"],
      ],
      rows: report.files.map((f) => ({
        ...f,
        languageLabel: languages[f.language].label,
        functionCount:
          f.functionStatus === "complete" || f.functions.length
            ? f.functions.length
            : "未识别",
      })),
    },
    {
      name: "函数明细",
      columns: [
        ["file", "文件"],
        ["language", "语言"],
        ["name", "函数"],
        ["startLine", "起始行"],
        ["endLine", "结束行"],
        ["length", "非空白行数"],
        ["status", "解析状态"],
      ],
      rows: report.functions,
    },
    {
      name: "统计口径",
      columns: [
        ["item", "项目"],
        ["value", "说明"],
      ],
      rows: Object.entries(report.policy).map(([item, value]) => ({
        item,
        value,
      })),
    },
  ];
}
export function reportCSV(report) {
  const table = reportTables(report)[0];
  const cell = (value) => '"' + String(value ?? "").replaceAll('"', '""') + '"';
  return (
    "\ufeff" +
    [
      table.columns.map((c) => c[1]),
      ...table.rows.map((r) => table.columns.map(([key]) => r[key])),
    ]
      .map((row) => row.map(cell).join(","))
      .join("\r\n")
  );
}
