import { test, expect } from '@playwright/test';
test('附加语言在浏览器解析并汇总，不将无函数文件标成失败', async ({ page }) => {
  await page.goto('/#code');
  const report = await page.evaluate(async () => {
    const { analyzeSource } = await import('/code-analysis.js');
    const { buildCodeReport } = await import('/code-report.js');
    const samples = [
      ['css', 'a.css', 'a { color: red; }'],
      ['json', 'a.json', '{"x":1}'],
      ['scss', 'a.scss', '@function f($x) { @return $x; }'],
      ['sql', 'a.sql', 'CREATE FUNCTION f() RETURNS INT BEGIN RETURN 1; END;'],
      ['html', 'a.vue', '<script>const f = () => 1;</script>'],
    ];
    return buildCodeReport(await Promise.all(samples.map(([language, name, text]) => analyzeSource({ language, name, text }))));
  });
  expect(report.total.files).toBe(5);
  expect(report.total.functionCount).toBe(3);
  expect(report.files.every(f => f.functionStatus === 'complete')).toBe(true);
  for (const key of ['css', 'json']) {
    const row = report.summary.find(r => r.key === key);
    expect(row.functionCount).toBe(0);
    expect(row.max).toBeNull();
  }
});
