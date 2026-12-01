# 字形工作台 Glyph Workbench

浏览器端的招牌字形设计工作台：把手绘风格的几何字形做成**可反复改笔画、排成词组、交给印刷方的矢量稿**。
纯前端应用（React + TypeScript + Canvas + SVG + IndexedDB），不生成系统字体、无后端、无登录账号。

- 设计空间 **y 轴向上为正**；每个轮廓 = 显式起点 + 首尾相接的**二次贝塞尔段**，直线用“控制点=两端中点”表示。
- 允许多轮廓重叠/嵌套，填充统一按 **非零绕数（non-zero winding）**；反向内轮廓形成孔洞。
- 相邻段**共用同一个端点 id**，移动端点不会留细缝；拆分/删除保持闭合与**稳定段身份**；零面积轮廓不能发布。
- 两种光栅化策略共用同一轮廓与 non-zero 规则：**直接法**（逐行对二次曲线求根）与**折线法**（受误差约束的自适应细分）。
- 导出保留**真实二次曲线（SVG `Q` 指令）**，不是放大的截图；工程可存 IndexedDB、可导出/导入 JSON。
- **中心线描字模式**：作者画折线并给每条线一个沿线恒定的正宽度，系统把“距离 ≤ 半宽”的点集真正合成**外轮廓**（交叉处不留内部缝），可预览填充、确认后一键转成可编辑字形（见下文）。

## 技术栈

| 关注点 | 选型 |
| --- | --- |
| 框架/语言 | React 18 + TypeScript 5（strict） |
| 构建/开发 | Vite 5 |
| 画布 | Canvas 2D（`quadraticCurveTo` + ImageData 扫描线掩码） |
| 矢量 | 内联 SVG 与 `.svg` 文件导出（真实 Q 曲线 + `fill-rule="nonzero"`） |
| 持久化 | IndexedDB（库 `glyph-workbench`，对象库 `projects`） |
| 测试 | Vitest（几何/光栅化/模型/中心线并集 44 例 + React SSR 4 例 = 48） |

## 本地启动

需要 Node 22（容器内固定 `/opt/node-22/bin/node`）。依赖走 npmmirror 镜像。

```bash
# 1. 安装依赖（若默认 npm 缓存目录无写权限，可指定临时缓存，见下）
npm install
#   备用：npm_config_cache=/tmp/npm-cache npm install

# 2. 开发服务器（默认 http://localhost:8000 ，监听 0.0.0.0）
npm run dev

# 3. 生产构建（先 tsc 类型检查，再 vite 打包到 dist/）
npm run build

# 4. 本地预览生产产物
npm run preview          # http://localhost:8000

# 5. 单元测试
npm test
```

### Docker / Compose 一键启动

交付物包含可一键启动的 `Dockerfile`（多阶段：Node 构建 → nginx 托管静态文件）与 `docker-compose.yml`。

```bash
docker compose up --build
# 打开 http://localhost:8000
```

> 当前隔离容器内没有 Docker 守护进程，无法在此执行 `docker build`；
> 但容器内等价的构建步骤 `npm run build` 已实际通过（见“验证记录”）。Dockerfile 仅用标准 `node:22-alpine` 与 `nginx:alpine` 镜像。

## 测试账号

本应用是**纯本地前端工具，没有账号/鉴权系统**，打开即用，数据保存在浏览器自身的 IndexedDB 中，不涉及服务端账号。

## 在应用内验证本题（手工走查）

1. 顶栏点 **中心线描字**。工程默认带一笔“十”字样稿（两条半宽 60 的折线），可看到其并集填充——**交叉处只有外边界、没有内部缝**。
2. 右面板“求交工作量”同时列出**全局法 vs 增量法**的求交判定/交点/去重边；“两路等价性”卡片显示两路实体边界逐点一致。
3. 用 **画笔（折线）** 工具单击加点、双击结束新笔画；用 **选择/拖动** 拉动折点，填充预览实时更新而中心线稿不被破坏。
4. 调整某笔**宽度**或**误差界**：观察实体变化、实际弦偏差始终 ≤ 误差界；改成零宽则将出现校验错误且该笔被排除。
5. 把某笔端点拖成自交 → 校验报“中心线自相交”，转字按钮禁用。
6. 点 **确认转成可编辑字形**：切回“字形编辑”，新字形出现在左侧列表并带“中心线”标记，轮廓为直边二次直线段；导出 SVG 的 `<desc>` 标注“折线近似，非原生精确圆弧”。中心线稿仍保留在工程里。
7. 顶栏撤销/重做在中心线模式下作用于中心线历史；转字后回到中心线再改宽度可再次转字。

## 功能与需求对照

| 需求 | 实现位置 |
| --- | --- |
| y 向上设计空间、显式起点、首尾相接二次段、直线中点控制 | `src/core/geometry.ts` |
| 多轮廓重叠/嵌套、non-zero 填充、反向内轮廓成孔 | `src/core/rasterize.ts` |
| 共用端点、移动无细缝、拆分/删除保持闭合与段身份 | `src/core/model.ts` |
| 零面积/未闭合轮廓不能发布 | `model.validateForPublish` |
| 直接法逐采样位置求根；折线法自适应细分 | `rasterizeDirect` / `flattenGlyph` |
| 细分偏差 ≤ 当前显示坐标 0.25px、多点采样（非只查两端） | `src/core/flatten.ts` |
| 放大后重新细分；保持孔洞/相交，窄孔消失则继续细分，否则标未完成 | `flattenGlyph` + `checkTopology`（`CheckPanel` 自适应收紧 0.25→0.03） |
| 两策略同一 non-zero 规则；半开区间；切触不额外改绕数 | `halfOpenHit` / `splitAtYExtrema` + 切触专项测试 |
| Canvas 与 SVG 轴向变换一致 | `src/core/transform.ts`（`matrix(s 0 0 -s ox oy)`） |
| 外 CCW 内 CW 环形字样；反转内框孔填实 | `samples.makeRing` + `CheckPanel`③ |
| 控制点拉出端点包围盒，真实曲线极值定边界 | `geometry.segBounds/glyphBounds` + `samples.makeCurvedDiamond` + `CheckPanel`④ |
| 样句按字宽推进、非包围盒紧拼；负边距笔画伸出推进框 | `SampleLine.tsx`、`svg.exportLineSvg` |
| 左边距=minX（改则整体平移、字宽不变）；右边距=advance−maxX（仅改字宽） | `model.setLeftSideBearing/setRightSideBearing` |
| 编辑/缩放/样句/导出共用已确认版本；撤销恢复段身份与边距 | `src/core/project.ts`、`useWorkbench.ts` |
| 小字号与放大预览的孔/边缘/求值工作量可检查 | `SamplePanel` + `CheckPanel`①② |
| 保存再开不改变填充或曲线 | IndexedDB 结构化克隆（真实曲线原样落盘） |
| 导出 SVG 真实曲线 + 工程文件 | `src/core/svg.ts`、`src/core/storage.ts` |
| 中心线折线 + 每条线恒定正宽、不依赖母版/组合字 | `src/core/centerline.ts`（`CenterStroke`） |
| 笔画实体=折线距离≤半宽点集；圆端、圆连接 | `centerline.strokeOutline`（外凸弧 + 内凹斜接 + 半圆帽） |
| 交叉多笔取并集，交叉处无内部缝 | `union.unionPolygons` + `solid.buildSolid` |
| 圆弧按设计单位误差界自适应细分（非固定边数） | `centerline.circleSegments` / `strokeOutline` 的 `delta` |
| 全局法一次构造平面安排；增量法逐笔并入 | `union.unionPolygons` / `union.incrementalUnion` |
| 两路对同一近似生成相同实体边界 | `solid.loopSetsEquivalent` + `CenterlinePanel` 等价性卡片 |
| 外环/孔环绕向整理、重合边去重、相切不成通道 | `union.ts` 焊接/去重/T 结点/追踪；专项测试 |
| 直边转二次直线段、圆弧误差随工程保存并进输出说明 | `solid.loopsToGlyph` + `glyph.source` + `svg.svgApproxNote` |
| 十字（半宽 1，端点不同、段长非零、不自交）只有外边界 | `geometry.test`「十字并集」组 |
| 作者拖中心线、预览填充、确认转字前不破坏中心线稿 | `CenterlineCanvas` + `CenterlinePanel` + `centerlinePast/Future` 撤销 |
| 零宽/自交/相切/撤销/宽度快速改动验证 | `geometry.test`「中心线描字校验」「作者交互」组 |

### 内置几何字样

启动即载入 4 个字样（`src/core/samples.ts`，1000 单位字身、基线 y=0）：

- `O` 圆环：外框逆时针 CCW + 内框顺时针 CW，默认带孔；
- `■` 实心方框：单 CCW 直线环（直线段控制点为中点）；
- `◇` 曲线菱形：控制点外推到端点包围盒之外，用于验证真实极值决定边界；
- `8` 双环相叠：两个部分重叠的 CCW 圆，验证重叠区 non-zero 仍填充。

圆弧用 4 段二次贝塞尔近似，控制系数 q = √2 − 0.5 ≈ 0.9142，使每段中点精确落在圆弧上。

## 中心线描字模式

顶栏“中心线描字”切换到该模式。作者在画布上画**折线**并给每条线一个**沿线恒定**的正宽度，系统把笔画真正合成外轮廓，而不是留下可见内部边。

### 笔画实体的定义

- 笔画实体 = 折线到“距离 ≤ 半宽”的点集；每条线独立，**不依赖母版或组合字**。
- 转折处与两端都用**圆连接**（round join / round cap）；单笔外轮廓沿折线左岸→末端半圆帽→右岸→起点半圆帽走一圈（`centerline.strokeOutline`）。
- 交叉多笔再取**并集**得到字形实体（`union.unionPolygons`）。
- 校验：每条折线端点不同、段长非零、**自身不相交**、宽度为正；零宽、自交中心线直接拒绝且不参与并集（`validateStrokes`）。

### 圆弧细分：按作者给的误差界自适应

- 圆弧转折 / 圆端沿弧细分，使**弧与弦的最大偏差 ≤ ε**（设计单位，面板可调，默认 0.1）。
- 细分步数由 `ε` 与半径共同决定，**绝不使用固定边数**：圆端/圆连接用外凸偏差 `r(1/cos(π/n) − 1) ≤ ε` 求段数（`circleSegments`）；圆角折线转弯用弦偏差 `r(1−cos(δ/2)) ≤ ε` 求单段圆心角 `δ`（`strokeOutline`/`cornerArc`）。面板显示本次实际达到的最大弦偏差并断言 `≤ ε`。

### 两路合并：全局法 vs 增量法

- **全局法**：一次构造全部边（各笔的源边）的**平面安排**，两两求交（含 T 形接触与共线重叠），统一切分、去重、判内外、追踪边界。稀疏笔画也建立整图。
- **增量法**：逐笔把新笔段轮廓并入当前实体（当前边界环以 CW 孔环计入绕数和，天然表示已有实体）。密集交叉时会反复切分已有边——工作量如实统计在“求交工作量”表。
- 两路对**相同折线近似**得到**相同实体边界**；面板实时给出两路在 140×140 采样点上的逐点比较（`loopSetsEquivalent`，差异应为 0）。测试亦断言 `k 条重复交叉` 与 `互不相交` 两种场景下两路等价。

### 边界整理与转换

- 环绕向整理为：**外环 CCW、孔环 CW**（内部恒在行进方向左侧），交父任务 non-zero 填充；孔洞自然是孔。
- **重合边去重**、退化/近切触残段清洗、T 结点补切（`union.ts`），保证接触点合并而**不会凭空变成正宽通道**。
- 转成可编辑字形时：**直边 → 父任务的二次“直线段”**（控制点 = 两端中点，`loopsToGlyph`），轮廓闭合、段共用端点 id。
- **圆弧近似误差随工程保存**（`glyph.source`：误差界、实际最大弦偏差、每笔近似明细），导出 SVG 带 `<desc>` 说明与 `data-arc-*` 属性，**明确标注为折线近似、非原生精确圆弧**。

### 作者交互（预览与确认分离）

- 拖动中心线折点只改**填充预览**，中心线稿不被破坏；确认转字（“确认转成可编辑字形”）才生成已确认字形，**中心线稿仍保留**可继续修改并再次转字。
- 画笔工具：单击加点、双击结束；每条线宽度可单独快速修改（单调重算，无崩溃）。
- 零宽、自交、相切圆端、撤销确认、宽度快速改动均在校验/测试中覆盖。

## 两种光栅化策略

- **直接法 `direct`**：帧首把每条二次段在 y 极值处切成 y 单调片（切触一分为二），每个像素行对命中的单调片解 `B(t).y = y` 的二次方程。求根每行重复进行，不缓存跨字号几何。工作量指标 = 求根调用次数。
- **折线法 `flat`**：de Casteljau 递归细分，二次曲线到弦的最大偏差有解析值 `0.5·|C−M|`（恰在 t=0.5），并额外采样 t=0.25/0.5/0.75 复核；偏差 ≤0.25px 才停止。折线几何只在当前字号有效，**放大后以新缩放重新细分**。工作量指标 = 边区间判定次数。

两者都用同一套半开区间扫描线：有向边仅在 `min(y) ≤ 扫描y < max(y)` 命中，端点/极值行不重复计数；切触点两片贡献一正一负互相抵消。`CheckPanel` 并排放出两套掩码与工作量，并断言差异（若有）只出现在轮廓边缘像素。

### 拓扑保持与“未完成”标记

`checkTopology` 用**对原始曲线直接求根**作为真值，校验折线的：① 每轮廓面积符号与面积比（窄孔塌缩会被抓住）；② 轮廓间嵌套关系。
`CheckPanel` 在 0.25px 不满足时自动收紧到 0.125/0.0625/0.03 继续细分；深度上限（24）耗尽仍不达标则明确显示“未完成”，不会静默通过。

## 验证记录（实际执行过的验证）

以下命令均在本容器内实际执行：

1. **类型检查**：`./node_modules/.bin/tsc -b` 通过，无错误（`strict` + `noUncheckedIndexedAccess`）。
2. **单元测试**：`npm test` → **2 个测试文件、48 个用例全部通过**。覆盖：
   - 环形外 CCW 内 CW、闭合性、圆弧中点落在半径上；
   - non-zero 孔洞、反转内框填实、双策略掩码（直线逐像素一致；曲线仅边缘亚像素差异且收紧公差后收敛）；
   - 切触行半开区间与逐点绕数求值**逐像素一致**；
   - 细分误差 ≤0.25px、放大重新细分顶点增加、拓扑/嵌套保持；
   - 移动端点无细缝、拆分保留原段 id、删除普通/起点顶点合并后仍闭合（含段数组旋转）、撤销恢复段身份与度量；
   - 左右边距/字宽规则、负边距、真实极值超出端点盒、零面积拦截发布、SVG 含 Q 与 nonzero；
   - **中心线描字**：零宽/零长段/自交被拒绝；十字（半宽 1）并为单一外环、横穿中心无内部缝（进入/离开仅两次）；多条重复交叉与互不相交两路（全局/增量）等价；完全重复笔画去重后实体不变；仅相切不生成正宽通道；圆弧外凸偏差 ≤ ε 且段数随 r/ε 变化（非固定边数）；圆角折线收紧误差界折点增多且偏差下降；
   - **转换与来源**：直边控制点=中点、闭合、外 CCW 内 CW（带孔字形中心 non-zero 为孔）；SVG 含 `<desc>`/`data-arc-native="false"`；工程 JSON 往返保留误差界/实际偏差/中心线稿；拖动/宽度快速改动/相切除都可安全重算。
3. **生产构建**：`npm run build` 成功，56 模块，产出 `dist/`（JS 218KB / gzip 74KB）。
4. **开发服务器冒烟**：`vite --host 0.0.0.0 --port 8000` 启动后，`/`、`/src/main.tsx`、`/src/App.tsx`、`/src/components/CenterlineCanvas.tsx`、`/src/components/CenterlinePanel.tsx`、`/src/core/{union,centerline,solid}.ts` 经 Vite 按需编译均返回 HTTP 200。
5. **React 渲染冒烟**：用 `react-dom/server` 服务端渲染 `GlyphSvg`/`SampleLine`，断言输出真实 `Q` 路径、`fill-rule="nonzero"`、双子路径与按字宽 `translate` 推进（3 例）。
6. **导出物人工核对**：实际打印导出 SVG，确认使用 `matrix(1 0 0 -1 …)` 与 Canvas 同向翻转、路径为真实 Q 曲线；曲线菱形真实包围盒（如 maxX≈866.23）确实超出端点包围盒（860）。

> 未执行：容器内无浏览器/Docker 守护进程，因此未做真实浏览器像素截图与 `docker build`；Canvas/IDB 相关逻辑由核心模块单测与 SSR 冒烟覆盖，Dockerfile 的构建步骤与已验证的 `npm run build` 完全一致。

## 目录结构

```
src/
  core/            纯逻辑层（无 React，可单测）
    geometry.ts    二次贝塞尔、包围盒、Green 面积、绕向、闭合、拆分/合并、GlyphSource
    transform.ts   y 向上设计空间 → 屏幕/SVG 的统一轴向变换
    flatten.ts     0.25px 误差自适应折线细分
    rasterize.ts   non-zero 扫描线（直接法/折线法）、半开区间、拓扑校验
    model.ts       稳定 id 的编辑操作、度量、发布校验
    centerline.ts  中心线折线笔画：校验、外轮廓生成、误差界自适应圆弧细分
    union.ts       多边形并集平面安排：求交/焊接/去重/内外判定/追环（全局与增量）
    solid.ts       笔画组→实体、两路等价核对、实体→可编辑字形（直边=二次直线段）
    samples.ts     内置几何字样 + 内置中心线样稿
    project.ts     工程、草稿/已确认版本、中心线工作区、撤销重做
    storage.ts     IndexedDB 与工程 JSON 导入导出
    svg.ts         真实曲线 SVG 导出 + 圆弧近似说明
    canvasRender.ts Canvas 矢量/折线/掩码/控制柄/中心线/实体绘制
  components/       React UI（编辑画布、中心线画布与面板、字形列表、度量、样句、自检、导出）
  hooks/useWorkbench.ts  全局状态与动作（含中心线模式）
```
