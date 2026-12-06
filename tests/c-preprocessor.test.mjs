import test from "node:test";
import assert from "node:assert/strict";
import { analyzeSource } from "../web/code-analysis.js";
import { buildCodeReport } from "../web/code-report.js";
import { conditionalSources } from "../web/code-preprocessor.js";

test("C 标注宏不再丢弃函数，宏参数类型不作为函数名", async () => {
  const row = await analyzeSource({
    name: "macros.c",
    language: "c",
    text: `
static CYTHON_INLINE int increment(int value) { return value + 1; }
static void * CJSON_CDECL allocate(size_t size) { return 0; }
static bool ATTRIBUTE_PURE is_prime(uintmax_t value) { return value > 1; }
static void log_error(MAYBE_UNUSED struct context *ctx, char const *text) {}
`,
  });
  assert.deepEqual(
    row.functions.map((fn) => fn.name),
    ["increment", "allocate", "is_prime", "log_error"],
  );
  assert.equal(row.functionStatus, "partial");
});

test("条件编译中共用函数体的同名签名只计一次，后续函数仍能识别", async () => {
  const row = await analyzeSource({
    name: "branches.c",
    language: "c",
    text: `#if VERSION
static int lookup(int key, int version)
#else
static int lookup(int key)
#endif
{
#if VERSION
    if (key) {
#else
    if (key > 0) {
#endif
        return 1;
    }
    return 0;
}
static int next(void) { return 2; }
`,
  });
  assert.deepEqual(
    row.functions.map((fn) => fn.name),
    ["lookup", "next"],
  );
  assert.equal(
    new Set(row.functions.map((fn) => fn.name + fn.endLine)).size,
    2,
  );
  assert.equal(row.functions.find((fn) => fn.name === "next").length, 1);
  assert.equal(buildCodeReport([row]).total.functionCount, 2);
});

test("带类型参数的语句宏不会伪造 DEFINE_PROC 或 if 函数", async () => {
  const row = await analyzeSource({
    name: "attach.cpp",
    language: "cpp",
    text: `int setup() {
  DEFINE_PROC(handle, PyThreadState*, "thread", 0);
  if (handle) { return 1; }
  return 0;
}
DECLDIR int attach(bool enabled) { return enabled; }
`,
  });
  assert.deepEqual(
    row.functions.map((fn) => fn.name),
    ["setup", "attach"],
  );
});

test("旧式 C main 可定位，缺失括号或函数体结束符仍不伪造完整函数", async () => {
  const legacy = await analyzeSource({
    name: "MAIN.C",
    language: "c",
    text: "main(int argc, char *argv[]) {\n return 0;\n}\n",
  });
  assert.deepEqual(
    legacy.functions.map((fn) => [fn.name, fn.startLine, fn.endLine]),
    [["main", 1, 3]],
  );
  for (const text of [
    "int broken(int value { return 0; }",
    "int broken(int value) {",
  ]) {
    const row = await analyzeSource({ name: "broken.c", language: "c", text });
    assert.equal(row.functionStatus, "partial");
    assert.equal(row.functions.length, 0);
  }
});

test("分支遮蔽保留行号，字符串、注释和宏定义中的伪函数不进入统计", async () => {
  const source = `const char *text = "#if FALSE";
/* #else */
#define MACRO(x) \\
  int fake() { return x; }
#if FIRST
int first() { return 1; }
#elif SECOND
int second() { return 2; }
#else
int third() { return 3; }
#endif
`;
  const views = conditionalSources(source);
  assert.equal(views.length, 3);
  assert.ok(
    views.every(
      (view) => view.split("\n").length === source.split("\n").length,
    ),
  );
  const row = await analyzeSource({
    name: "options.c",
    language: "c",
    text: source,
  });
  assert.deepEqual(
    row.functions.map((fn) => fn.name),
    ["first", "second", "third"],
  );
});

test("文件前面的分支语法错误不遮住后面的共享函数体和初始化入口", async () => {
  const row = await analyzeSource({
    name: "branch-entry.c",
    language: "c",
    text: `
#if FIRST
unrelated invalid (
#else
int normal(void) { return 0; }
#endif
#if FAST
static int fast_error(State *state, Object **error)
#else
static int slow_error(Object **error)
#endif
{ return 1; }
#if OLD
INIT init_module(void)
#else
INIT PyInit_module(void)
#if MULTI
{ return 0; }
static int exec_module(Object *module)
#endif
#endif
{ return 1; }
`,
  });
  assert.deepEqual(
    new Set(row.functions.map((f) => f.name)),
    new Set([
      "normal",
      "fast_error",
      "slow_error",
      "init_module",
      "PyInit_module",
      "exec_module",
    ]),
  );
});

test("独立宏调用和上方注释不计入下一函数的起始行与长度", async () => {
  const row = await analyzeSource({
    name: "printf.c",
    language: "c",
    text: `STRTOX (long double, convert, lib_convert (s, &end))

/* Output one character. */

static void
print_char (char c)
{
  putchar(c);
}
`,
  });
  assert.deepEqual(
    row.functions.map((fn) => [fn.name, fn.startLine, fn.endLine, fn.length]),
    [["print_char", 5, 9, 5]],
  );
});
