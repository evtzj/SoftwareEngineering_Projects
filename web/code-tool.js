import {
  createSnapshot,
  validSnapshots,
  compareSnapshots,
  comparisonCSV,
  readReportBackup,
} from "./code-history.js";
import { repositoryFiles } from "./github-source.js";
import { languages, sourceLanguage } from "./logic.js";
import {
  buildCodeReport,
  summaryColumns,
  summaryRows,
  metricPolicy,
  reportCSV,
} from "./code-report.js";
import { codeSamples } from "./code-samples.js";
import { reportInsights, selectFunctions } from "./code-insights.js";

const $ = (selector) => document.querySelector(selector);
const escape = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const number = (value) =>
  value == null
    ? "未识别"
    : value.toLocaleString("zh-CN", { maximumFractionDigits: 2 });
let rows = [],
  busy = false,
  message = "",
  worker;
let restoredReport = null;
function currentReport() {
  return restoredReport || buildCodeReport(rows);
}
let archives = [];
try {
  const stored = JSON.parse(
    localStorage.getItem("code-report-history") || "[]",
  );
  if (validSnapshots(stored)) archives = stored.slice(0, 10);
} catch {}
let comparison = null,
  comparisonMode = "metrics";
let functionQuery = "",
  functionOrder = "source",
  selectedFunction = null,
  selectedFile = "",
  fileQuery = "",
  fileLanguage = "",
  fileState = "all",
  filePage = 0,
  functionPage = 0,
  compareBefore = "",
  compareAfter = "",
  reportName = "";
const DETAIL_PAGE_SIZE = 40;
function resetDetails() {
  selectedFunction = null;
  selectedFile = fileQuery = fileLanguage = functionQuery = "";
  fileState = "all";
  functionOrder = "source";
  filePage = functionPage = 0;
}
const metricLabels = {
  files: "源文件数",
  code: "代码行",
  blank: "空行",
  comment: "注释行",
  total: "总行数",
  functionCount: "函数个数",
};
const difference = (value) =>
  value == null ? "不可比" : value > 0 ? `+${number(value)}` : number(value);
function archiveView() {
  const comparing = location.hash === "#code/compare";
  return `<section class="feature-surface code-archive"><div class="feature-title"><div><h2>${comparing ? "版本对比" : "报告历史"}</h2><p>${comparing ? "选择两份报告，看看项目发生了哪些变化。" : "保存最多 10 份完整报告，刷新后仍可查看。"}</p></div><div class="feature-actions"><button class="button outline small" id="import-report-backup">导入报告 JSON</button><button class="text-link" id="export-report-history" ${archives.length ? "" : "disabled"}>备份全部历史 ↓</button><input id="report-backup-file" type="file" accept=".json,application/json" hidden></div></div><nav class="archive-switch" aria-label="报告历史功能"><a href="#code/history" ${!comparing ? 'aria-current="page"' : ""}>历史报告</a><a href="#code/compare" ${comparing ? 'aria-current="page"' : ""}>版本对比</a></nav><div class="archive-list">${archives.map((s) => `<article class="archive-row"><div><h3>${escape(s.name)}</h3><p>${escape(new Date(s.date).toLocaleString("zh-CN"))} · ${number(s.report.total.files)} 个文件 · ${number(s.report.total.total)} 行</p></div><div class="feature-actions"><button class="text-link" data-archive-open="${escape(s.id)}">打开报告</button><button class="text-link" data-archive-delete="${escape(s.id)}" aria-label="删除报告：${escape(s.name)}">删除</button></div></article>`).join("") || '<div class="feature-empty">还没有保存报告。完成一次统计后，在报告页点击“保存到历史”。</div>'}</div>${archives.length >= 2 ? `<form id="compare-form"><div class="feature-fields"><label>较早报告<select id="compare-before">${archives.map((s, i) => `<option value="${escape(s.id)}" ${s.id === compareBefore || (!compareBefore && i === 1) ? "selected" : ""}>${escape(s.name)}</option>`).join("")}</select></label><label>较新报告<select id="compare-after">${archives.map((s) => `<option value="${escape(s.id)}" ${s.id === compareAfter ? "selected" : ""}>${escape(s.name)}</option>`).join("")}</select></label></div><button class="button primary" type="submit">对比报告</button></form>` : ""}<p id="compare-status" role="status"></p><div id="code-comparison">${comparisonView()}</div>${comparing && archives.length < 2 ? '<div class="feature-empty">至少保存两份报告后，即可比较指标变化。</div>' : ""}<p class="feature-footnote">报告保存在当前浏览器，包含文件与函数明细。变化表示指标增减，不等同于工作量或代码质量。</p></section>`;
}
function comparisonView() {
  if (!comparison) return "";
  const metrics = table(
    [
      ["label", "指标"],
      ["before", "原值"],
      ["after", "新值"],
      ["change", "变化"],
    ],
    comparison.metrics.map((r) => ({
      ...r,
      label: metricLabels[r.key],
      change: difference(r.delta),
    })),
  );
  const byLanguage = table(
    [
      ["language", "语言"],
      ["before", "原代码行"],
      ["after", "新代码行"],
      ["change", "代码行变化"],
      ["functions", "函数数变化"],
    ],
    comparison.languages.map((r) => ({
      ...r,
      change: difference(r.delta),
      functions: difference(r.functionDelta),
    })),
  );
  const highlights = comparison.metrics.filter((r) =>
    ["files", "code", "functionCount"].includes(r.key),
  );
  return `<div class="feature-title"><div><h2>统计变化</h2><p>${escape(comparison.before)} → ${escape(comparison.after)}</p></div><button class="button outline small" id="download-comparison">导出对比 CSV</button></div><div class="comparison-highlights">${highlights.map((r) => `<div><span>${metricLabels[r.key]}</span><strong class="${r.delta > 0 ? "delta-up" : r.delta < 0 ? "delta-down" : ""}">${difference(r.delta)}</strong><small>${number(r.before)} → ${number(r.after)}</small></div>`).join("")}</div><div class="filter-group comparison-filter" role="group" aria-label="对比维度"><button data-comparison-mode="metrics" aria-pressed="${comparisonMode === "metrics"}">总体变化</button><button data-comparison-mode="languages" aria-pressed="${comparisonMode === "languages"}">按语言比较</button></div>${comparisonMode === "metrics" ? metrics : byLanguage}<p class="feature-footnote">函数指标不可用时，变化列显示“不可比”。</p>`;
}
function storeArchives(next) {
  try {
    localStorage.setItem("code-report-history", JSON.stringify(next));
    archives = next;
    return true;
  } catch {
    setStatus(
      "浏览器空间不足或存储不可用，报告历史未能更新。请先导出报告备份。",
    );
    return false;
  }
}
function redrawCode() {
  if (!$(".code-page")) return;
  $("#main").innerHTML = codeView();
  bindCode();
}
function analyze(input) {
  worker ??= new Worker(new URL("./code-worker.js", import.meta.url), {
    type: "module",
  });
  return new Promise((resolve, reject) => {
    worker.onmessage = (event) => resolve(event.data);
    worker.onerror = () => {
      worker.terminate();
      worker = null;
      reject(new Error("无法启动代码分析，请刷新页面后重试"));
    };
    worker.postMessage(input);
  });
}
function download(content, filename, type) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function setStatus(text) {
  message = text;
  if ($("#code-status")) $("#code-status").textContent = text;
  if ($(".report-status")) $(".report-status").textContent = text;
}
function toggleBusy(value) {
  busy = value;
  for (const id of [
    "choose-files",
    "choose-folder",
    "load-project-sample",
    "count-paste",
    "clear-code",
    "count-repository",
    "save-snapshot",
  ])
    if ($("#" + id))
      $("#" + id).disabled = value || (id === "save-snapshot" && !rows.length);
}
export function codeView() {
  const route = location.hash.slice(1);
  return `<div class="page-container code-page"><div class="breadcrumb"><a href="#start">首页</a><span>/</span><span>代码统计</span></div>
    <div class="tool-page-heading"><div><span class="eyebrow">让每一行，都有迹可循</span><h1>代码统计</h1><p>按语言整理代码规模，查看函数长度，导出一份完整报告。</p></div></div>
    <nav class="task-nav" aria-label="代码统计页面">${[
      ["code", "1. 导入源码"],
      ["code/report", "2. 统计报告"],
      ["code/files", "文件明细"],
      ["code/functions", "函数明细"],
      ["code/history", "历史与对比"],
    ]
      .map(
        ([key, label]) =>
          `<a href="#${key}" ${route === key || (key === "code/history" && route === "code/compare") ? 'aria-current="page"' : ""}>${label}</a>`,
      )
      .join(
        "",
      )}</nav><p class="report-status" role="status">${escape(message)}</p><div class="code-workspace"><section class="panel code-input"><div class="panel-title"><div><span class="eyebrow">SOURCE / 从源码开始</span><h2>导入源码</h2></div><a class="text-link" href="#code/history">导入已有报告 ↗</a></div>
      <div class="dropzone" id="dropzone"><span class="source-mark">&lt; / &gt;</span><h3>选择文件或整个项目</h3><p>也可以将代码文件拖到这里</p><div class="upload-buttons"><button class="button primary small" id="choose-files">选择文件</button><button class="button outline small" id="choose-folder">选择文件夹</button></div><small>C / C++ / JAVA / PYTHON / C# / JS / TS 等</small><input type="file" id="code-files" multiple hidden accept="${Object.values(
        languages,
      )
        .flatMap((l) => l.extensions.map((e) => "." + e))
        .join(
          ",",
        )}"><input type="file" id="code-folder" multiple webkitdirectory hidden></div>
      <details class="repository-details"><summary>GitHub 仓库</summary><form id="repository-form"><label>仓库链接<input id="repository-url" type="url" required placeholder="https://github.com/owner/repo"></label><div class="repo-fields"><label>分支（可选）<input id="repository-branch" placeholder="默认分支"></label><label>子目录（可选）<input id="repository-directory" placeholder="例如 src"></label></div><details><summary>访问 Token（可选）</summary><input id="repository-token" type="password" autocomplete="off" aria-label="GitHub Token" placeholder="仅本次请求使用，不保存"><p class="source-note">Token 仅发送到 GitHub API。源码下载需仓库公开可访问。</p></details><button class="button primary small" id="count-repository" type="submit">统计仓库 ↗</button></form></details>
      <button class="text-link project-sample" id="load-project-sample">载入五语言示例项目 ↗</button>
      <details class="paste-details"><summary>也可以直接粘贴代码 <span>＋</span></summary><div class="paste-heading"><label for="paste-language">语言</label><select id="paste-language">${Object.entries(
        languages,
      )
        .map(([k, l]) => `<option value="${k}">${l.label}</option>`)
        .join(
          "",
        )}</select><button class="text-link" id="load-sample">填入示例</button></div><textarea id="paste-code" rows="8" spellcheck="false" placeholder="在这里粘贴代码…" aria-label="粘贴代码"></textarea><button class="button primary small" id="count-paste">统计这段代码 ↗</button></details>
      <p class="source-note">本地源码只在浏览器内读取。自动跳过依赖环境、缓存和不支持的文件。Python 统计 .py 文件。</p><div id="code-status" class="status-message" role="status" aria-live="polite">${escape(message)}</div></section>
      <section class="panel code-overview"><div class="panel-title"><h2>统计概览</h2><button class="text-link" id="clear-code">清空</button></div><div id="code-overview"></div></section></div>
    <section class="panel code-report-panel"><div class="report-heading"><div><span class="eyebrow">ANALYSIS REPORT</span><h2>语言汇总</h2><p class="active-report-name" id="active-report-name">${escape(reportName || "当前统计结果")}</p></div><div class="report-exports"><button class="button outline small" data-export="csv" id="export-code">导出 CSV</button><button class="button outline small" data-export="json">导出 JSON</button><button class="button primary small" data-export="xlsx">导出 Excel</button></div></div><div class="snapshot-save"><label>报告名称<input id="snapshot-name" value="${escape(reportName)}" maxlength="80" placeholder="例如：项目初版"></label><button class="button outline small" id="save-snapshot">保存到历史</button></div><p class="report-caption">最大值、最小值、均值和中位数：函数的非空白行数，单位为行。确认无函数时，函数个数和长度指标统一填 0。窄屏下可横向滚动表格。</p><div id="code-summary"></div><div id="code-insights"></div>
    <div class="code-details-grid"><div class="files-page"><h3>文件明细</h3><p class="table-hint">左右滑动表格，查看全部指标 →</p><div class="detail-toolbar"><label>搜索文件路径<input id="file-search" type="search" value="${escape(fileQuery)}" placeholder="例如 src/ 或 .py"></label><label>语言<select id="file-language"><option value="">全部语言</option>${[...new Set(rows.map((r) => r.language))].map((key) => `<option value="${key}" ${fileLanguage === key ? "selected" : ""}>${languages[key].label}</option>`).join("")}</select></label><label>分析状态<select id="file-state"><option value="all">全部文件</option><option value="incomplete" ${fileState === "incomplete" ? "selected" : ""}>函数分析不完整</option></select></label><span id="file-count" role="status"></span></div><div id="code-files-table"></div><div class="detail-pagination" id="file-pagination"></div></div><div class="functions-page"><h3>函数明细</h3><p class="table-hint">左右滑动表格，查看完整路径及行号 →</p><div class="function-toolbar"><label>搜索文件或函数<input id="function-search" value="${escape(functionQuery)}" placeholder="例如 main 或 src/"></label><label>排列方式<select id="function-order"><option value="source" ${functionOrder === "source" ? "selected" : ""}>按源码顺序</option><option value="length" ${functionOrder === "length" ? "selected" : ""}>按长度降序</option></select></label><span id="function-count"></span></div><div id="function-location" class="function-location"></div><div id="code-functions-table"></div><div class="detail-pagination" id="function-pagination"></div></div></div></section>
    ${archiveView()}<details class="code-policy"><summary>统计口径与实现思路</summary><dl>${Object.entries(
      restoredReport?.policy || metricPolicy,
    )
      .map(
        ([key, value]) =>
          `<div><dt>${escape({ lines: "行数分类", functions: "函数定义", length: "函数长度", aggregation: "汇总方式", missing: "缺失值", headers: "文件与语言", input: "导入范围" }[key] || key)}</dt><dd>${escape(value)}</dd></div>`,
      )
      .join(
        "",
      )}</dl><p>源码 → 语法树识别注释与函数 → 单文件统计 → 按语言汇总 → 页面与多格式导出。分析、汇总、输出分别实现，修改导出格式不改变统计规则。详细说明见仓库 docs/代码统计设计.md。</p></details></div>`;
}
function table(columns, items, className = "") {
  return `<div class="table-scroll ${className}"><table><thead><tr>${columns.map((c) => `<th scope="col">${escape(c[1])}</th>`).join("")}</tr></thead><tbody>${items.map((item) => `<tr>${columns.map(([key]) => `<td>${typeof item[key] === "number" || item[key] === null ? number(item[key]) : escape(item[key])}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
}
function insightsView(report) {
  if (!report.files.length) return "";
  const insights = reportInsights(report),
    longest = insights.longest[0]?.length || 1;
  return `<div class="report-insights"><section class="insight-panel"><div class="insight-heading"><span>01 / COMPOSITION</span><h3>代码写在哪些语言里</h3><p>按代码行数占比，排除注释与空行。</p></div><div class="language-bars">${insights.languages.map((row, i) => `<button class="insight-language" data-insight-language="${escape(row.name)}" aria-label="查看 ${escape(row.name)} 文件"><div><b><i class="language-dot tone-${i % 5}"></i>${escape(row.name)}</b><span>${number(row.code)} 行 <small>· ${row.percent}%</small></span></div><div class="insight-track"><span class="tone-${i % 5}" style="width:${row.percent}%"></span></div></button>`).join("")}</div></section><section class="insight-panel"><div class="insight-heading"><span>02 / FUNCTION MAP</span><h3>从较长的函数看起</h3><p>点击定位定义位置；长度不计算空行。</p></div><div class="function-bars">${insights.longest.map((fn, i) => `<button class="function-bar" data-locate-function="${i}" aria-label="定位函数 ${escape(fn.name)}"><span class="function-bar-label"><b>${escape(fn.name)}</b><strong>${fn.length}<small> 行</small></strong></span><span class="insight-track"><span style="width:${(fn.length / longest) * 100}%"></span></span><small>${escape(fn.file)} : ${fn.startLine}–${fn.endLine}</small></button>`).join("") || '<p class="empty-inline">暂无完整解析的函数。</p>'}</div>${insights.incomplete ? `<p class="insight-note">${insights.incomplete} 个文件的函数解析不完整，图中仅展示完整解析的函数，见文件明细。</p>` : '<p class="insight-note">长度用于理解规模，可结合函数职责进一步阅读。</p>'}</section></div>`;
}
function renderFunctions(report) {
  const functions = selectFunctions(
    report.functions,
    functionQuery,
    functionOrder,
  ).filter(
    (fn) =>
      (!selectedFile || fn.file === selectedFile) &&
      (!selectedFunction ||
        (fn.file === selectedFunction.file &&
          fn.startLine === selectedFunction.startLine &&
          fn.name === selectedFunction.name)),
  );
  $("#function-count").textContent =
    `${functions.length} / ${report.functions.length} 个函数`;
  $("#function-location").innerHTML =
    selectedFunction || selectedFile
      ? `<span>已定位 ${selectedFunction ? `${escape(selectedFunction.name)} · ${escape(selectedFunction.file)} : ${selectedFunction.startLine}` : escape(selectedFile)}</span><button class="text-link" id="clear-function-location">查看全部函数</button>`
      : "";
  $("#clear-function-location")?.addEventListener("click", () => {
    selectedFunction = null;
    selectedFile = "";
    functionPage = 0;
    renderFunctions(report);
  });
  $("#code-functions-table").innerHTML = functions.length
    ? table(
        [
          ["file", "文件"],
          ["name", "函数"],
          ["startLine", "起始行"],
          ["endLine", "结束行"],
          ["length", "非空白行数"],
          ["analysis", "定义状态"],
        ],
        functions
          .map((fn) => ({
            ...fn,
            analysis:
              fn.status === "complete" ? "已定位" : "已定位 · 解析有警告",
          }))
          .slice(
            functionPage * DETAIL_PAGE_SIZE,
            (functionPage + 1) * DETAIL_PAGE_SIZE,
          ),
      )
    : '<p class="empty-inline">没有符合条件的函数。</p>';
  renderDetailPagination("function", functionPage, functions.length, (next) => {
    functionPage = next;
    renderFunctions(report);
  });
}
function renderDetailPagination(kind, current, count, change) {
  const target = $("#" + kind + "-pagination");
  const pages = Math.ceil(count / DETAIL_PAGE_SIZE);
  target.innerHTML =
    pages > 1
      ? `<button class="button outline small" data-detail-prev ${current === 0 ? "disabled" : ""}>上一页</button><span>第 ${current + 1} / ${pages} 页 · 每页 ${DETAIL_PAGE_SIZE} 条</span><button class="button outline small" data-detail-next ${current >= pages - 1 ? "disabled" : ""}>下一页</button>`
      : "";
  target
    .querySelector("[data-detail-prev]")
    ?.addEventListener("click", () => change(current - 1));
  target
    .querySelector("[data-detail-next]")
    ?.addEventListener("click", () => change(current + 1));
}
function renderFiles() {
  const files = rows.filter(
    (r) =>
      r.name
        .toLocaleLowerCase()
        .includes(fileQuery.trim().toLocaleLowerCase()) &&
      (!fileLanguage || r.language === fileLanguage) &&
      (fileState === "all" || r.functionStatus !== "complete"),
  );
  $("#file-count").textContent = `${files.length} / ${rows.length} 个文件`;
  $("#code-files-table").innerHTML = files.length
    ? `<div class="table-scroll"><table><thead><tr>${["文件", "语言", "代码", "注释", "空白", "函数", "分析状态"].map((label) => `<th scope="col">${label}</th>`).join("")}</tr></thead><tbody>${files
        .slice(filePage * DETAIL_PAGE_SIZE, (filePage + 1) * DETAIL_PAGE_SIZE)
        .map(
          (r) =>
            `<tr><td>${escape(r.name)}</td><td>${languages[r.language].label}</td><td>${number(r.code)}</td><td>${number(r.comment)}</td><td>${number(r.blank)}</td><td>${r.functions.length ? `<button class="file-functions-link" data-functions-in-file="${escape(r.name)}" aria-label="查看 ${escape(r.name)} 的函数">${r.functions.length}${r.functionStatus === "complete" ? "" : "（部分）"} ↗</button>` : r.functionStatus === "complete" ? "0" : "未识别"}</td><td><span class="status-pill ${r.warning ? "status-warning" : "status-complete"}">${escape(r.warning || "完成")}</span></td></tr>`,
        )
        .join("")}</tbody></table></div>`
    : '<p class="empty-inline">没有符合条件的文件。</p>';
  renderDetailPagination("file", filePage, files.length, (next) => {
    filePage = next;
    renderFiles();
  });
  document.querySelectorAll("[data-functions-in-file]").forEach((button) => {
    button.onclick = () => {
      selectedFile = button.dataset.functionsInFile;
      selectedFunction = null;
      functionQuery = "";
      functionPage = 0;
      location.hash = "code/functions";
    };
  });
}
function renderResults() {
  if (!$("#code-summary")) return;
  const report = currentReport(),
    total = report.total;
  $("#code-overview").innerHTML = rows.length
    ? `<div class="stat-total"><span>总行数 <small>/ ${rows.length} 个文件</small></span><strong>${number(total.total)}</strong></div><div class="code-stats">${[
        ["code", "代码行"],
        ["comment", "注释行"],
        ["blank", "空白行"],
      ]
        .map(
          ([key, label]) =>
            `<div><strong>${number(total[key])}</strong><span>${label}</span></div>`,
        )
        .join(
          "",
        )}</div><div class="composition-bar">${["code", "comment", "blank"].map((k) => `<span class="bar-${k}" style="width:${total.total ? (total[k] / total.total) * 100 : 0}%"></span>`).join("")}</div><div class="code-function-total"><span>函数 / 方法</span><strong>${number(total.functionCount)}</strong><span>平均长度 <b>${number(total.mean)}</b> 行</span></div>${rows.some((r) => r.warning) ? '<p class="analysis-warning">部分统计：函数个数及长度指标仅基于已识别的有效函数，可能有遗漏；见文件明细中的说明。</p>' : '<p class="analysis-complete">已完成语法分析 · 函数长度不计空行</p>'}`
    : `<div class="code-ready"><span>{ }</span><h3>从一份源码开始</h3><p>导入后即可查看语言汇总、文件明细和函数长度。也可以载入示例项目体验。</p></div>`;
  const incompleteLanguages = report.summary
    .filter((row) => row.functionStatus === "incomplete")
    .map((row) => row.language);
  const summaryWarning = incompleteLanguages.length
    ? `<p class="analysis-warning">${escape(incompleteLanguages.join("、"))} 的函数指标为部分统计。详见文件明细。</p>`
    : "";
  $("#code-summary").innerHTML =
    summaryWarning +
    table(summaryColumns, summaryRows(report), "summary-scroll");
  $("#code-insights").innerHTML = insightsView(report);
  document.querySelectorAll("[data-locate-function]").forEach(
    (button) =>
      (button.onclick = () => {
        selectedFile = "";
        functionPage = 0;
        selectedFunction =
          reportInsights(report).longest[Number(button.dataset.locateFunction)];
        functionQuery = "";
        location.hash = "code/functions";
      }),
  );
  renderFiles();
  for (const [id, update] of [
    ["file-search", (value) => (fileQuery = value)],
    ["file-language", (value) => (fileLanguage = value)],
    ["file-state", (value) => (fileState = value)],
  ])
    $("#" + id).addEventListener(
      id === "file-search" ? "input" : "change",
      (event) => {
        update(event.target.value);
        filePage = 0;
        renderFiles();
      },
    );
  document.querySelectorAll("[data-insight-language]").forEach((button) => {
    button.onclick = () => {
      fileLanguage =
        Object.keys(languages).find(
          (key) => languages[key].label === button.dataset.insightLanguage,
        ) || "";
      fileQuery = "";
      fileState = "all";
      filePage = 0;
      location.hash = "code/files";
    };
  });
  renderFunctions(report);
  $("#function-search").oninput = (event) => {
    functionQuery = event.target.value;
    selectedFile = "";
    functionPage = 0;
    selectedFunction = null;
    renderFunctions(report);
  };
  $("#function-order").onchange = (event) => {
    functionOrder = event.target.value;
    functionPage = 0;
    renderFunctions(report);
  };
  $("#save-snapshot").disabled = !rows.length || busy;
  document
    .querySelectorAll("[data-export]")
    .forEach((button) => (button.disabled = !rows.length));
}
async function processFiles(files, acquired = false) {
  if (busy && !acquired) return;
  toggleBusy(true);
  const next = [];
  let skipped = 0;
  const all = [...files];
  try {
    for (const [index, file] of all.entries()) {
      const name = file.webkitRelativePath || file.name;
      const relative = file.webkitRelativePath
        ? name.slice(name.indexOf("/") + 1)
        : name;
      const language = file.language || sourceLanguage(relative);
      if (!language) {
        skipped++;
        continue;
      }
      setStatus(`正在分析 ${index + 1} / ${all.length}：${name}`);
      try {
        next.push(
          await analyze({
            name,
            language,
            text: typeof file.text === "string" ? file.text : await file.text(),
          }),
        );
      } catch (error) {
        // 凑不齐输入时保留上次报告，避免把缺文件的汇总当成完整结果。
        setStatus(
          `本次导入未完成：${name} 读取或分析失败。${error.message}${rows.length ? " 当前仍为上次报告。" : ""}`,
        );
        return;
      }
    }
    rows = next.sort((a, b) => a.name.localeCompare(b.name));
    restoredReport = null;
    resetDetails();
    reportName =
      next.length === 1
        ? next[0].name
        : next.length
          ? `${next.length} 个文件的统计`
          : "";
    selectedFunction = null;
    functionQuery = "";
    if (next.length && location.hash.startsWith("#code"))
      location.hash = "code/report";
    renderResults();
    setStatus(
      `已统计 ${next.length} 个文件${skipped ? `，跳过 ${skipped} 个文件` : ""}。`,
    );
  } finally {
    toggleBusy(false);
  }
}
const simpleSample =
  '// 一个小小的问候\nfunction greet(name) {\n  /* 把想法变成现实 */\n  const message = "Hello, " + name;\n  console.log(message);\n}\n\ngreet("world");\n';
export function bindCode() {
  $("#import-report-backup").onclick = () => {
    if (!busy) $("#report-backup-file").click();
  };
  $("#export-report-history").onclick = () =>
    download(
      JSON.stringify(archives, null, 2),
      "代码报告历史.json",
      "application/json;charset=utf-8",
    );
  $("#report-backup-file").onchange = async (event) => {
    const file = event.target.files[0];
    if (!file || busy) return;
    try {
      const imported = readReportBackup(
        JSON.parse(await file.text()),
        file.name.replace(/\.json$/i, ""),
      );
      const ids = new Set(imported.map((item) => item.id));
      const next = [
        ...imported,
        ...archives.filter((item) => !ids.has(item.id)),
      ].slice(0, 10);
      if (!storeArchives(next)) return;
      rows = structuredClone(imported[0].report.files);
      restoredReport = structuredClone(imported[0].report);
      reportName = imported[0].name;
      resetDetails();
      comparison = null;
      compareBefore = compareAfter = "";
      setStatus(`已导入 ${imported.length} 份报告，历史最多保留最近 10 份。`);
      location.hash = "code/report";
      redrawCode();
    } catch (error) {
      setStatus(
        error instanceof SyntaxError
          ? "JSON 文件无法读取，请选择本网站导出的报告。"
          : error.message,
      );
    } finally {
      event.target.value = "";
    }
  };
  $("#save-snapshot").onclick = () => {
    if (busy || !rows.length) return;
    const name =
      $("#snapshot-name").value.trim() ||
      reportName ||
      `统计报告 ${archives.length + 1}`;
    const snapshot = createSnapshot(name, rows);
    snapshot.report = structuredClone(currentReport());
    reportName = name;
    if (storeArchives([snapshot, ...archives].slice(0, 10))) {
      setStatus(`已保存“${name}”，可在“历史与对比”中查看。`);
      redrawCode();
    }
  };
  document.querySelectorAll("[data-archive-open]").forEach(
    (b) =>
      (b.onclick = () => {
        if (busy) return;
        const snapshot = archives.find((s) => s.id === b.dataset.archiveOpen);
        if (!snapshot) return;
        rows = structuredClone(snapshot.report.files);
        restoredReport = structuredClone(snapshot.report);
        reportName = snapshot.name;
        resetDetails();
        selectedFunction = null;
        functionQuery = "";
        setStatus(`已打开历史报告“${snapshot.name}”。`);
        location.hash = "code/report";
        redrawCode();
      }),
  );
  document.querySelectorAll("[data-archive-delete]").forEach(
    (b) =>
      (b.onclick = () => {
        if (
          storeArchives(
            archives.filter((s) => s.id !== b.dataset.archiveDelete),
          )
        ) {
          comparison = null;
          compareBefore = compareAfter = "";
          redrawCode();
        }
      }),
  );
  $("#compare-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    try {
      const before = archives.find((s) => s.id === $("#compare-before").value),
        after = archives.find((s) => s.id === $("#compare-after").value);
      comparison = compareSnapshots(before, after);
      compareBefore = before.id;
      compareAfter = after.id;
      $("#compare-status").textContent = "";
      $("#code-comparison").innerHTML = comparisonView();
      bindComparison();
    } catch (error) {
      comparison = null;
      $("#code-comparison").innerHTML = "";
      $("#compare-status").textContent = error.message;
    }
  });
  for (const [id, update] of [
    ["compare-before", (value) => (compareBefore = value)],
    ["compare-after", (value) => (compareAfter = value)],
  ]) {
    const select = $("#" + id);
    if (!select) continue;
    const value = id === "compare-before" ? compareBefore : compareAfter;
    if (archives.some((item) => item.id === value)) select.value = value;
    select.onchange = () => {
      update(select.value);
      comparison = null;
      $("#code-comparison").innerHTML = "";
      $("#compare-status").textContent = "已更换报告，点击“对比报告”查看变化。";
    };
  }
  function bindComparison() {
    $("#download-comparison")?.addEventListener("click", () =>
      download(
        comparisonCSV(comparison),
        "代码统计对比.csv",
        "text/csv;charset=utf-8",
      ),
    );
    document.querySelectorAll("[data-comparison-mode]").forEach(
      (button) =>
        (button.onclick = () => {
          comparisonMode = button.dataset.comparisonMode;
          $("#code-comparison").innerHTML = comparisonView();
          bindComparison();
        }),
    );
  }
  bindComparison();
  $("#repository-form").onsubmit = async (event) => {
    event.preventDefault();
    if (busy) return;
    const value = $("#repository-url").value;
    const token = $("#repository-token").value;
    const branch = $("#repository-branch").value.trim();
    const directory = $("#repository-directory").value.trim();
    $("#repository-token").value = "";
    toggleBusy(true);
    try {
      const files = await repositoryFiles(value, {
        token,
        branch,
        directory,
        status: setStatus,
      });
      await processFiles(files, true);
    } catch (error) {
      setStatus(error.message);
    } finally {
      toggleBusy(false);
    }
  };
  $("#choose-files").onclick = () => $("#code-files").click();
  $("#choose-folder").onclick = () => $("#code-folder").click();
  for (const id of ["code-files", "code-folder"])
    $("#" + id).onchange = (event) => {
      processFiles(event.target.files);
      event.target.value = "";
    };
  const zone = $("#dropzone");
  zone.ondragover = (event) => {
    event.preventDefault();
    zone.classList.add("dragover");
  };
  zone.ondragleave = () => zone.classList.remove("dragover");
  zone.ondrop = (event) => {
    event.preventDefault();
    zone.classList.remove("dragover");
    processFiles(event.dataTransfer.files);
  };
  $("#load-project-sample").onclick = () => processFiles(codeSamples);
  $("#load-sample").onclick = () => {
    $("#paste-code").value =
      $("#paste-language").value === "javascript"
        ? simpleSample
        : codeSamples.find((s) => s.language === $("#paste-language").value)
            ?.text || "";
  };
  $("#count-paste").onclick = () => {
    const text = $("#paste-code").value,
      language = $("#paste-language").value;
    if (!text.trim()) {
      setStatus("请先粘贴代码。");
      $("#paste-code").focus();
      return;
    }
    processFiles([
      { name: "粘贴代码." + languages[language].extensions[0], language, text },
    ]);
  };
  $("#clear-code").onclick = () => {
    if (busy) return;
    rows = [];
    restoredReport = null;
    reportName = "";
    resetDetails();
    selectedFunction = null;
    functionQuery = "";
    renderResults();
    setStatus("");
    location.hash = "code";
  };
  document.querySelectorAll("[data-export]").forEach(
    (button) =>
      (button.onclick = async () => {
        const report = currentReport();
        try {
          if (button.dataset.export === "csv")
            download(
              reportCSV(report),
              "代码量统计.csv",
              "text/csv;charset=utf-8",
            );
          if (button.dataset.export === "json")
            download(
              JSON.stringify(report, null, 2),
              "代码量统计.json",
              "application/json;charset=utf-8",
            );
          if (button.dataset.export === "xlsx") {
            button.disabled = true;
            const { reportXLSX } = await import("./code-xlsx.js");
            download(
              reportXLSX(report),
              "代码量统计.xlsx",
              "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            );
          }
        } catch (error) {
          setStatus("导出失败：" + error.message);
        } finally {
          button.disabled = !rows.length;
        }
      }),
  );
  renderResults();
  toggleBusy(busy);
}
