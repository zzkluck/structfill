# StructFill — C 结构体成员自动补全

[![CI](https://github.com/zzkluck/structfill/actions/workflows/ci.yml/badge.svg)](https://github.com/zzkluck/structfill/actions/workflows/ci.yml)
[![GitHub release](https://img.shields.io/github/v/release/zzkluck/structfill?display_name=tag)](https://github.com/zzkluck/structfill/releases)
[![License: MIT](https://img.shields.io/github/license/zzkluck/structfill.svg)](./LICENSE)

**StructFill** 是一个面向 C 语言的 VS Code 插件：声明结构体变量时，一键补全全部成员的指定初始化。默认左右大括号独占行、成员逐行排列，自动把同一层级的 `=` 按列对齐，最后一个成员后也带逗号，并为浮点成员填入 `NAN`。

生成的是标准 C99 指定初始化器（designated initializer），C11 / C17 / C23 与主流 C 编译器均可使用。插件本身不调用编译器，不联网、不执行项目代码。

仓库地址：[github.com/zzkluck/structfill](https://github.com/zzkluck/structfill) · 问题反馈：[Issues](https://github.com/zzkluck/structfill/issues)

## 功能亮点

- **补全全部成员**：在结构体变量声明处触发，按声明顺序为每个成员生成 `.成员 = 值`。
- **默认大括号换行**：默认 `multiline` 排版，开括号 `{` 后立即换行、闭括号 `}` 独占一行；即使只有两个成员的小结构体也是如此。需要紧凑输出时可显式改为 `auto` 或 `singleLine`。
- **最后一项也带逗号**：每个初始化列表的最后一个成员赋值后都有尾随逗号，嵌套的内联结构体 / 联合体同样遵循；方便以后追加成员，也避免差异对比时因补逗号产生额外变更。
- **按等号对齐**：在每个聚合层级中按最长成员名的显示宽度补空格，同级所有 `=` 位于同一列；单行、多行、嵌套内联和 Snippet 占位符输出都保持对齐。
- **浮点默认为 `NAN`**：`float`、`double`、`long double`、typedef 别名、浮点数组及首成员为浮点的联合体均使用 `NAN`，明确表达“尚未赋值”，不再与合法的 `0.0` 混淆。
- **跨文件索引工作区**：支持头文件定义、源文件使用；未保存的编辑立即生效，文件新建 / 修改 / 删除和配置变化会自动更新索引。
- **理解多种 C 声明**：具名 `struct`、匿名或命名 `typedef`、多层别名、前向 `typedef`、嵌套 `struct` / `union`、匿名聚合、位域、柔性数组、函数指针、指针数组、指向数组的指针、常见属性。
- **默认值安全且可编辑**：接受补全后，每个值都是被选中的 Snippet 占位符，可直接输入替换；`Tab` 跳到下一个成员，`Esc` 保留默认值。
- **上下文安全**：不会在指针 / 数组变量、函数参数、结构体成员声明、普通赋值、注释、字符串、预处理指令或已有部分初始化器中误触发。

## 安装

### 从 GitHub Release 安装（推荐）

前往 [Releases](https://github.com/zzkluck/structfill/releases/latest) 下载最新的 `structfill-0.3.0.vsix`，然后：

1. 在 VS Code 中打开 **扩展（Extensions）** 视图。
2. 点击右上角 `…` → **Install from VSIX…**，选择该文件。
3. 用 VS Code 打开你的实际 C 工程文件夹，在 `.c` / `.h` 文件中使用。

也可以使用命令行下载并安装：

```bash
curl -L -o structfill-0.3.0.vsix \
  https://github.com/zzkluck/structfill/releases/download/v0.3.0/structfill-0.3.0.vsix
code --install-extension structfill-0.3.0.vsix
```

或使用 GitHub CLI：

```bash
gh release download v0.3.0 --repo zzkluck/structfill --pattern '*.vsix'
code --install-extension structfill-0.3.0.vsix
```

### 从源码构建

需要 Node.js 20 或更高版本：

```bash
git clone https://github.com/zzkluck/structfill.git
cd structfill
npm ci
npm run package
code --install-extension structfill-0.3.0.vsix
```

安装后不需要额外配置。插件在 `c` / `cpp` 语言文件中激活，并在后台索引工作区里的 C 源文件与头文件。

## 快速上手

假设项目中有：

```c
typedef struct {
    int width;
    int height;
} Size;

typedef struct {
    const char *name;
    Size size;
    int *pixels;
    double exposure;
    unsigned int flags : 3;
} Image;
```

在 `.c` 文件中输入变量声明时，以下位置会自动出现补全建议：

```c
void demo(void) {
    Image img =          // 输入等号或等号后的空格时出现；按 Enter / Tab 接受
}
```

也可以输入 `Image img `（变量名后的空格）接受建议；若建议列表被关闭，按 `Ctrl+Space`（macOS 为 `⌃Space`）或执行命令 **StructFill: 填充结构体成员初始化** 手动触发。

接受后得到（默认开启可编辑占位符）：

```c
    Image img = {
        .name     = NULL,
        .size     = { .width  = 0, .height = 0, },
        .pixels   = NULL,
        .exposure = NAN,
        .flags    = 0,
    };
```

注意：

- `.exposure` 默认是 `NAN`。**使用浮点默认值的 C 文件需要包含 `<math.h>`**（或通过包含它的头文件间接引入）；否则编译器不认识 `NAN` 宏。不需要 `NAN` 时可在设置中把 `structFill.floatingDefault` 改为 `0.0`、`0.0f` 等。
- `.pixels` 是普通指针，默认 `NULL`；`.name` 是指针，也默认 `NULL`。
- 嵌套的 `Size` 被展开为 `{ .width  = 0, .height = 0, }`，内部等号自成一列，同时 `.size` 的等号与外层成员对齐。内层最后一项 `.height` 和外层最后一项 `.flags` 后都有逗号。

### 在空花括号中触发

输入左花括号后，即使编辑器自动补上了右花括号，也可以直接补全：

```c
    Image img = {|}        // | 为光标；接受补全
```

结果为：

```c
    Image img = {
        .name     = NULL,
        .size     = { .width  = 0, .height = 0, },
        .pixels   = NULL,
        .exposure = NAN,
        .flags    = 0,
    };
```

若光标后没有右花括号，插件会同时补上 `}` 和结尾的 `;`；若已经存在则复用，不重复添加。自动闭括号被换到下一行并带缩进时，补全仍会保持对齐和合法闭合。

### 逐项填写值（Snippet 占位符）

接受补全后，每个默认值都是选中的占位符：

```c
    Image img = {
        .name     = NULL,      // ← 直接输入可替换 NULL
        ...
    };
```

- 直接输入：替换当前选中的默认值，等号左侧的对齐空格不会被破坏。
- `Tab`：保留或确认当前值，跳到下一个成员的值。
- `Esc`：退出占位符模式，保留所有默认值。

不想要可编辑占位符时，把 `structFill.snippetPlaceholders` 设为 `false`，插件会直接插入纯文本（仍然换行、对齐等号并保留尾随逗号）。

## 等号对齐规则

StructFill 在**每个花括号组内部**独立对齐成员赋值：

1. 找到当前聚合层级最长的成员名（按编辑器显示列宽，而不是简单按字符数）。
2. 在较短成员名后补空格，再写统一的 ` = `。
3. 同一层级所有 `=` 位于同一列；嵌套聚合作为独立组，在自己的花括号内部对齐。

例如：

```c
typedef struct { int width; int height; } Size;
typedef struct { Size size; int x; int depth; } Box;

Box b = {
    .size  = { .width  = 0, .height = 0, },
    .x     = 0,
    .depth = 0,
};
```

- **多行输出**：每行一个成员，等号纵向对齐。
- **单行输出**（显式 `layout: "singleLine"` 或 `auto` 未达阈值）：同样按同级最长成员名补齐，例如 `.a           = 0, .longer_name = NAN, .mid         = NAN,` 中较短名字后会增加空格，使逗号分隔的各赋值等号落在同一列。上面 `Box` 改成单行时输出为 `Box b = { .size  = { .width  = 0, .height = 0, }, .x     = 0, .depth = 0, };`。
- **嵌套内联块**：外层和内层分别对齐。例如 `Box` 示例中内层 `.width` / `.height` 的等号互相重合，外层 `.size` / `.x` / `.depth` 的等号互相重合。
- **Unicode 名称**：中文等全角字符占两列，组合附加符号占零列，因此中英文混合成员名也能在视觉上对齐。
- **Snippet 与纯文本**：空格位于成员名和 `=` 之间，不进入占位符默认值，切换占位符开关不会改变对齐。

### 尾随逗号规则

- 每个生成的指定初始化列表都会在**最后一个成员赋值之后**保留逗号，紧接着的闭括号仍位于逗号之后：多行为 `,` 换行 `}`，单行为 `, }`。
- 嵌套的按值聚合也是初始化列表，因此内层最后一个成员同样带逗号，例如 `.size  = { .width  = 0, .height = 0, },`。内层逗号属于内层列表，内层右花括号之后的逗号属于外层 `.size` 赋值。
- `union` 只生成一个成员时同样带逗号，例如 `{ .i = 0, }`。
- 数组首元素占位写法 `{ 0 }`、`{ NAN }`、`{ NULL }`、`{ { 0 } }` 以及未知类型回退 `{ 0 }` 是紧凑的值表达式，不在内部添加逗号；它们作为成员值时，外层赋值后仍照常带逗号，例如 `.values = { 0 },`。
- 尾随逗号是标准 C99 语法，C11 / C17 / C23 均允许放在闭花括号前，不改变初始化语义，也不会多初始化一个成员。

## 生成规则

| 成员情况 | 生成的默认值 / 行为 |
| --- | --- |
| 整数、枚举、位域、`char`、`bool` | `0`（可用 `structFill.integerDefault` 修改） |
| `float`、`double`、`long double`、浮点 typedef 别名 | `NAN`（可用 `structFill.floatingDefault` 修改） |
| 任意指针，包括函数指针、typedef 后的指针 | `NULL`（可用 `structFill.pointerDefault` 修改）；指针成员不向下展开 |
| 数组 | 为首元素生成默认值并加花括号，如 `.values = { 0 }`、`.samples = { NAN }`、`.names = { NULL }`；其余元素由 C 自动清零。结构体数组为 `.points = { { 0 } }` |
| 按值嵌套的结构体 | 默认递归展开并逐层对齐、末项带逗号：`.size   = { .width  = 0, .height = 0, },`；可关闭 `expandNestedAggregates` 退回 `.size   = { 0 },` |
| `union`（具名或匿名） | 只初始化**第一个可初始化的成员**，避免多个成员共享存储时互相覆盖；首成员为浮点时同样使用 `NAN`，写法如 `{ .af = NAN, }` |
| 匿名 `struct` / `union` 成员（C11） | 把提升到外层的字段按声明顺序扁平化生成，例如外层直接得到 `.x   = 0` 与其它成员对齐 |
| 柔性数组成员 `T data[]` | 跳过。C 不允许在对象初始化器中初始化柔性数组成员 |
| 无法解析的第三方类型 | 保守使用 `{ 0 }`。它在 C 中对算术类型、指针和聚合类型都有效 |

`size_t`、`int32_t`、`uint64_t`、`wchar_t`、`time_t` 等常见标准整数 typedef 已被内置识别，默认生成 `0`；项目自己定义的同名 typedef 优先。浮点默认值只对已识别为浮点的成员生效；完全来自未索引外部头文件且无法判断的 typedef 仍走 `{ 0 }` 回退，此时可在项目中显式声明或改用已知 typedef。

### `NAN` 的使用提示

- `NAN` 是 `<math.h>` 提供的 C99 宏，类型为 `float`，可隐式转换用于 `float`、`double`、`long double` 及浮点数组首个元素。
- 生成的初始化器只包含值，不会自动插入 `#include <math.h>`。请在对应 `.c` 文件或其包含的项目头文件中引入；示例工程已示范。
- `NAN` 是“非数字”，适合表示未计算 / 未赋值。若业务要求零值初始化，把 `structFill.floatingDefault` 设为 `0.0` 即可；也可用 `INFINITY`、自定义默认文本等。
- 使用 `-ffast-math` 等假设不存在 NaN 的编译选项时，请自行评估运行语义。

### 排版规则

- `layout: "multiline"`（**默认**）：总是生成多行初始化器。`{` 后立即换行，每个成员独占一行并以逗号结尾（包括最后一个），`}` 独占一行并与声明行对齐。两个成员的小结构体也一样换行。
- `layout: "auto"`：显式选用时，生成的标量值总数达到 `multilineThreshold`（默认 `4`）使用多行，否则使用单行；两种模式都对齐等号并带尾随逗号。
- `layout: "singleLine"`：显式选用时始终单行，紧凑显示但同样按组对齐、每项后带逗号。
- 多行时沿用当前声明行的缩进，每级缩进遵守 VS Code 的 `editor.insertSpaces` 与 `editor.tabSize`。
- 多行时嵌套聚合仍紧凑地内联显示，但每个花括号组内部独立对齐并带尾随逗号。这样既保持紧凑，也不会出现未对齐或缺少末项逗号的成员赋值。

## 配置项

在 VS Code 设置中搜索 `StructFill` 或 `structFill`：

| 设置 | 默认值 | 说明 |
| --- | --- | --- |
| `structFill.enabled` | `true` | 是否启用补全 |
| `structFill.snippetPlaceholders` | `true` | 是否把默认值做成可编辑的 Snippet 占位符 |
| `structFill.expandNestedAggregates` | `true` | 是否递归展开按值嵌套的结构体 / 联合体 |
| `structFill.layout` | `"multiline"` | 默认左右大括号独占行；可选 `"auto"`、`"singleLine"` 或 `"multiline"`；均对齐等号并带尾随逗号 |
| `structFill.multilineThreshold` | `4` | `auto` 模式下达到多少个标量值后使用多行（`2`–`200`） |
| `structFill.integerDefault` | `"0"` | 整数等成员的默认值文本 |
| `structFill.floatingDefault` | `"NAN"` | 浮点成员的默认值文本；需包含 `<math.h>` |
| `structFill.pointerDefault` | `"NULL"` | 指针成员的默认值文本；C++ 项目可改为 `"nullptr"` |
| `structFill.exclude` | `node_modules`、`.git`、`build`、`dist`、`out` 等目录 | 索引时排除的 glob |
| `structFill.maxFileSizeKB` | `2048` | 忽略大于该大小的源文件（`16`–`10240` KB） |

示例 `settings.json`：

```json
{
  "structFill.pointerDefault": "NULL",
  "structFill.floatingDefault": "NAN",
  "structFill.layout": "multiline",
  "structFill.multilineThreshold": 4,
  "structFill.integerDefault": "0"
}
```

若旧项目不需要浮点占位符，可只覆盖这一项：

```json
{
  "structFill.floatingDefault": "0.0"
}
```

## 索引范围与边界

- 默认扫描工作区中的 `.c`、`.h`、`.inc`、`.cc`、`.cpp`、`.cxx`、`.hpp`、`.hh`、`.hxx` 文件；可按需修改 `exclude` 与 `maxFileSizeKB`。
- 文件新建、修改、删除会通过文件监视器更新索引；已打开文档（包括未保存的头文件修改）会实时覆盖磁盘版本；排除规则变化会重建索引。
- 同名标签或 typedef 冲突时，优先当前文件，其次同目录文件。
- **不使用工作区外的系统头文件或第三方库头文件建索引**，也不运行预处理器。若结构体完全由宏生成、或者成员类型是未索引的外部 typedef，插件只能按可见文本分析；未知类型会退回 `{ 0 }`。这是轻量静态解析器的有意取舍。
- 仅对**结构体 / 联合体对象本身**提供补全。指针变量（`Image *p`）、结构体数组（`Image imgs[2]`）、函数参数、函数返回值、结构体成员声明中的类型不会触发；这些位置不能用顶层 `.成员 = 值` 直接初始化。
- 一次声明多个变量（如 `Image a, b`）暂不补全；请拆成单变量声明。初始化器创建后，仍可用 VS Code 的多光标编辑。
- 只生成完整的空初始化器。若已经手写了部分成员（例如 `Image img = { .name = NULL, | };`），不会覆盖或补写剩余成员；请先完成本次生成再编辑具体值。这也避免干扰其他 C 语言补全扩展。
- 默认值只是类型层面的初始值：指针为 `NULL`，浮点为 `NAN`，不会从字段名或上下文猜测业务数据。
- 插件也注册了 `cpp` 语言触发，但主要针对 C 验证；在 C++ 中请使用支持指定初始化器的 C++20，并建议将 `pointerDefault` 改为 `nullptr`。严格的 ISO C++ 禁止 C 的一些写法（如匿名结构体扩展、柔性数组），请按编译器诊断调整。

## 验证与开发

```bash
npm ci                            # 按 package-lock.json 安装构建依赖
npm test                          # 40 个自动化测试，含严格 C 编译与运行
npm run package                   # 生成 structfill-0.3.0.vsix
npm run test:integration          # 真实 VS Code 扩展宿主端到端测试（macOS 默认路径）
```

持续集成配置见 [`.github/workflows/ci.yml`](./.github/workflows/ci.yml)：每次推送到 `main` 或提交 Pull Request 时，在 Node.js 20 / 22 上运行全部测试，并打包、上传 VSIX 构建产物；推送 `v*` 标签（例如 `v0.3.0`）时额外创建 GitHub Release 并附带 VSIX。完整的版本记录见 [CHANGELOG.md](./CHANGELOG.md)。

测试覆盖：

- **词法 / 结构体解析**：注释、字符串、预处理指令隔离，typedef 别名链、前向声明、嵌套与匿名聚合、位域、柔性数组、函数指针 / 数组 / 指向数组的指针、Unicode 标识符、畸形输入容错。
- **跨文件符号解析**：当前文件优先、动态更新、删除、循环 typedef 防护、常见标准 typedef 识别。
- **补全与渲染**：各触发位置、已存在分号 / 闭括号、CRLF、多行缩进、占位符转义、配置组合、拒绝不支持的上下文；专项断言检查默认多行模式对两成员结构体也换行、单行 / 多行 / 嵌套每个列表最后一项后的逗号、单行 / 多行 / 嵌套 / Unicode 的等号列，以及各类浮点成员的 `NAN` 默认值。另有配置默认值测试直接校验发布包中的 `layout = "multiline"` 与 `floatingDefault = "NAN"`。
- **真实编译器验证**：由补全结果生成的 19 类初始化器同时以纯文本和保留 Snippet 默认值两种方式生成，使用 `clang -std=c11 -Wall -Wextra -Werror -Wpedantic` 编译并运行成功；测试夹具包含 `<math.h>`，因此生成的 `NAN` 通过严格告警检查。
- **真实 VS Code 端到端验证**：在隔离的 VS Code 扩展宿主中加载扩展，验证自动激活与命令贡献、跨文件补全、真实 Suggest 弹窗筛选与接受、Snippet 占位符输入替换与 `Tab` 跳转、自动闭括号（同一行与换行缩进）、未保存头文件实时生效、配置热更新、两成员结构体在默认配置下的大括号换行与尾随逗号、对 `NAN`、等号对齐及末项逗号的最终文档断言等 14 个步骤。传入 `--extension-path <解包后的扩展目录>` 可对已安装的 VSIX 产物执行同一套检查；其他安装路径可用 `STRUCTFILL_CODE_BIN` 指定 VS Code 可执行文件。

项目结构：

```text
src/lexer.ts           容错 C 词法分析（忽略注释/字符串/预处理行，保留偏移）
src/parser.ts          结构体、联合体、成员声明、typedef 解析
src/model.ts           解析模型类型
src/index.ts           跨文件符号索引与类型解析（纯逻辑）
src/renderer.ts        C 指定初始化器渲染：默认多行、尾随逗号、等号对齐、默认值与占位符、嵌套
src/completion.ts      光标上下文识别、补全编辑计划（纯逻辑）
src/workspaceIndex.ts  VS Code 工作区扫描与实时缓冲同步
src/extension.ts       扩展入口、CompletionItemProvider、命令与配置
samples/demo/          可编译的演示工程（见其 README）
scripts/               图标生成与真实 VS Code 集成测试启动脚本
test/                  单元测试、真实编译器测试与扩展宿主测试
.github/workflows/    持续集成、VSIX 打包产物与标签发布流程
```

Snippet 续行只携带相对缩进，由 VS Code 自动缩进对齐到声明所在行；纯文本（占位符关闭）则写入绝对缩进。两条路径均经过真实扩展宿主验证，默认大括号换行、尾随逗号与等号对齐的补空格在所有路径中保持一致。

## License

MIT License，完整文本见插件目录中的 `LICENSE` 文件。
