# StructFill 演示工程

这个目录是一个最小但完整的 C 工程，用来试用 **StructFill**。

## 先看生成结果

直接用 VS Code 打开 `samples/demo` 这个目录（不是外层插件目录），然后打开 `src/main.c`。里面的 `Packet packet` 和 `Device device` 初始化器就是本插件生成的：

- `Packet` 的成员按最长名字 `.payload_length` 补齐空格，所有顶层 `=` 纵向对齐，最后一个成员 `.user_data` 后也有逗号。
- `Device` 的浮点成员 `.calibration` 默认是 `NAN`；嵌套的 `Identity`、`Date`、`Packet` 按值递归展开，每个花括号组内部的等号各自对齐，且每个列表的最后一个成员后都有逗号。
- 默认排版下左右大括号独占行；指针成员得到 `NULL`；`RegisterValue` 是联合体，只初始化第一个成员 `.raw`（写作 `{ .raw = 0, }`）。
- `src/main.c` 已包含 `<math.h>`，所以默认值 `NAN` 可以直接编译。

编译运行（在 `samples/demo` 目录下）：

```bash
mkdir -p build
clang -std=c11 -Wall -Wextra -Werror -Wpedantic -I include src/main.c -o build/demo
./build/demo
```

用 GCC 时把 `clang` 换成 `gcc` 即可。程序会输出类似：

```text
state: idle -> done
device: Acme Sensor-1 serial=1001 calibration=0.125 enabled=1
packet: v1.0 sequence=42 length=0 status=done
```

## 亲手试一次

1. 在 VS Code 中打开 `samples/demo` 文件夹，等待约 1 秒让插件完成索引。
2. 新建 `src/playground.c`，输入：

   ```c
   #include <math.h>
   #include "protocol.h"
   #include "device.h"

   void try_it(void) {
       Device device = 
   }
   ```

   > `Device` 含有 `double calibration`，StructFill 默认填入 `NAN`，因此演示文件包含 `<math.h>`。

3. 在 `=` 后输入空格或直接按 `Ctrl+Space`（macOS 为 `⌃Space`）。会出现建议 **填充 Device 的全部成员**。
4. 按 `Enter` 或 `Tab` 接受。全部 10 个直接成员会被补全，嵌套成员递归展开，等号对齐；默认大括号独占行，最后一个成员后也带逗号：

   ```c
   void try_it(void) {
       Device device = {
           .identity        = { .vendor = NULL, .model  = NULL, },
           .serial          = 0,
           .calibration     = NAN,
           .samples         = NULL,
           .sample_capacity = 0,
           .enabled         = 0,
           .state           = 0,
           .on_state_change = NULL,
           .commissioned    = { .year  = 0, .month = 0, .day   = 0, },
           .last_packet     = { .version        = { .major = 0, .minor = 0, }, .sequence       = 0, .payload        = { 0 }, .payload_length = 0, .checksum       = { .raw = 0, }, .status         = 0, .user_data      = NULL, },
       };
   }
   ```

   每个默认值都处于选中状态：
   - 直接输入新值即可替换，例如输入 `1001` 替换 `.serial` 的 `0`。空格只补在成员名和 `=` 之间，输入值时对齐不会跑掉。
   - 按 `Tab` 跳到下一个成员的值。
   - 按 `Esc` 保留剩余默认值。

5. 也可以试试先输入左花括号：

   ```c
   Packet packet = {
   ```

   输入 `{` 后接受建议，插件会填入 `.version`、`.sequence`、`.payload` 等全部成员，并复用编辑器已经补上的 `}`。生成的顶层赋值如下：

   ```c
       Packet packet = {
           .version        = { .major = 0, .minor = 0, },
           .sequence       = 0,
           .payload        = { 0 },
           .payload_length = 0,
           .checksum       = { .raw = 0, },
           .status         = 0,
           .user_data      = NULL,
       };
   ```

6. 如果希望看“等号必须对齐”的另一个例子，把声明改成 `Rect` 或在 `playground.c` 中定义：

   ```c
   typedef struct { int width; int height; } Size;
   typedef struct { Size size; int x; int depth; } Box;
   void layout(void) {
       Box b = { .size = { .width = 0, .height = 0 }, .x = 0, .depth = 0 };
   }
   ```

   删掉 `b` 的初始化器，在 `Box b = ` 处触发补全，会得到：

   ```c
   void layout(void) {
       Box b = {
           .size  = { .width  = 0, .height = 0, },
           .x     = 0,
           .depth = 0,
       };
   }
   ```

   即使把 `structFill.layout` 设为 `"singleLine"`，同一花括号组内的等号也会按最长成员名补齐，且每项（包括最后一项）后仍有逗号。

## 再试几个类型

```c
#include <math.h>
#include "protocol.h"
#include "device.h"

void more_examples(void) {
    struct ProtocolVersion version =     /* 具名 struct 标签 */
    PacketStatus status =                /* 普通枚举 typedef */
    RegisterValue reg =                  /* 联合体：只取第一个成员 .raw */
    ProtocolVersion *ptr =               /* 指针变量：不会给出 .成员 补全 */
    ProtocolVersion versions[4] =        /* 数组变量：不会给出 .成员 补全 */
}
```

在 `version = `、`status = `、`reg = ` 后触发补全；`ptr` 和 `versions` 处不应出现本插件的建议（它们不能用顶层 `.成员 = 值` 初始化，这属于预期行为）。
