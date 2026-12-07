import { test, expect } from "@playwright/test";
import { buildCodeReport } from "../../web/code-report.js";
import { mkdir, readFile, writeFile } from "node:fs/promises";

test("宏标注及条件编译文件显示已识别函数数量，并可进入明细", async ({
  page,
}) => {
  await page.goto("/#code");
  await page.locator("#code-files").setInputFiles({
    name: "annotated.c",
    mimeType: "text/plain",
    buffer: Buffer.from(
      "static CYTHON_INLINE int increment(int value) { return value+1; }\nint okay(void) { return 0; }\n",
    ),
  });
  await expect(page).toHaveURL(/code\/report$/);
  await expect(page.locator(".code-function-total strong").first()).toHaveText(
    "2",
  );
  await page.getByRole("link", { name: "文件明细", exact: true }).click();
  await expect(page.locator("[data-functions-in-file]")).toHaveText(
    "2（部分） ↗",
  );
  await page.locator("[data-functions-in-file]").click();
  await expect(page.locator("#function-location")).toContainText("annotated.c");
  await expect(page.locator("#code-functions-table tbody tr")).toHaveCount(2);
  await expect(page.locator("#code-functions-table")).toContainText(
    "increment",
  );
  await page.setViewportSize({ width: 390, height: 844 });
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
});

test("历史报告按保存时的指标和口径展示及导出，不被新版汇总规则改写", async ({
  page,
}) => {
  const report = buildCodeReport([
    {
      name: "old.c",
      language: "c",
      code: 1,
      comment: 0,
      blank: 0,
      total: 1,
      functionStatus: "partial",
      functions: [{ name: "old", startLine: 1, endLine: 1, length: 1 }],
    },
  ]);
  report.policy = {
    ...report.policy,
    missing: "旧版：不完整文件会让总函数指标缺失",
  };
  for (const key of ["functionCount", "max", "min", "mean", "median"]) {
    report.total[key] = null;
    report.summary[0][key] = null;
  }
  await page.addInitScript(
    (snapshot) =>
      localStorage.setItem("code-report-history", JSON.stringify([snapshot])),
    {
      version: 1,
      id: "old",
      name: "旧报告",
      date: "2026-11-04T00:00:00Z",
      report,
    },
  );
  await page.goto("/#code/history");
  await page.getByRole("button", { name: "打开报告", exact: true }).click();
  await expect(page.locator(".code-function-total strong").first()).toHaveText(
    "未识别",
  );
  const downloading = page.waitForEvent("download");
  await page.getByRole("button", { name: "导出 JSON", exact: true }).click();
  const file = await downloading;
  const exported = JSON.parse(await readFile(await file.path(), "utf8"));
  expect(exported.total.functionCount).toBeNull();
  expect(exported.policy.missing).toBe(report.policy.missing);
  await page.getByRole("link", { name: "历史与对比", exact: true }).click();
  await page.locator("#report-backup-file").setInputFiles({
    name: "旧版备份.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(exported)),
  });
  await expect(page.locator("#active-report-name")).toHaveText("旧版备份");
  await expect(page.locator(".code-function-total strong").first()).toHaveText(
    "未识别",
  );
});

test("导入文件夹保留 coverage 下的 Python 源码，汇总用 0 或明确状态", async ({
  page,
}, testInfo) => {
  const folder = testInfo.outputPath("sample");
  await mkdir(`${folder}/coverage`, { recursive: true });
  await writeFile(
    `${folder}/coverage/collector.py`,
    "def run():\n    return 1\n",
  );
  await writeFile(`${folder}/broken.c`, "int broken( {");
  await writeFile(`${folder}/types.pyi`, "def run() -> int: ...\n");
  await page.goto("/#code");
  await page.locator("#code-folder").setInputFiles(folder);
  await expect(page.locator("#code-status")).toContainText(
    "已统计 2 个文件，跳过 1 个文件",
  );
  const getRow = (lang) =>
    page
      .locator("#code-summary tbody tr")
      .filter({ has: page.getByRole("cell", { name: lang, exact: true }) })
      .getByRole("cell");
  await expect(getRow("Python")).toHaveText([
    "Python",
    "1",
    "2",
    "0",
    "0",
    "2",
    "1",
    "2",
    "2",
    "2",
    "2",
  ]);
  await expect(getRow("Java")).toHaveText(["Java", ...Array(10).fill("0")]);
  await expect(getRow("C").nth(7)).toHaveText("未识别");
});
