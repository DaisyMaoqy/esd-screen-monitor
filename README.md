# 静电监控大屏监测工具（esd-screen-monitor）

基于 Electron 的工业静电监测大屏应用，通过串口服务器接入 Modbus-TCP 静电传感器，实现多链路多从站实时采集、三级报警、趋势可视化与历史回放。

配套硬件：中科飞龙 JDC-W03ZF 本安型防爆静电传感器（RS485 → 串口服务器 → Modbus-TCP）。

## 界面预览

![主界面](docs/screenshots/main.png)

## 功能特性

- **多链路多从站采集**：每条串口服务器链路可挂多个传感器，按可配置间隔轮询，支持超时重试与断线检测
- **三级报警**：按静电压绝对值判定 一级（黄）/ 二级（橙）/ 三级（红），阈值全局可配、支持点位级独立阈值
- **声光提醒**：分级 Web Audio 蜂鸣（一级 4s 单声、二级 2s 双声、三级 1s 三声，取最高等级），可总开关/分级开关/试听
- **大屏概览**：实时概况 KPI、报警统计、全点位采样与告警统计、各厂区静电值对比、在线/离线点位表
- **点位详情**：弧形仪表盘、实时趋势（ECharts）、温湿度、近 24 小时统计
- **历史回放**：按日期与时间范围查询，趋势图 + 分页明细联动，支持自动播放/暂停、逐帧高亮
- **数据存储**：JSON 按年分文件、文件内按月分块，支持自定义存储目录，可在存储概览中查看数据量与占用空间
- **桌面集成**：系统托盘、桌面悬浮球（最差等级/最差点位/在线离线统计）、关闭到托盘不中断监测
- **离线可用**：ECharts 本地引入，无网络依赖；崩溃日志写入 `logs/crash.log`

## 技术栈

| 模块 | 方案 |
|------|------|
| 桌面框架 | Electron 28 |
| 渲染层 | 原生 JavaScript（ESM 源码）+ 原生 CSS，esbuild 打包为 IIFE |
| 图表 | 本地 ECharts（`lib/echarts.min.js`） |
| 通讯 | Node `net` 自实现 Modbus-TCP（功能码 04 读输入寄存器）+ Mock 模拟链路 |
| 存储 | JSON 按年分文件、文件内按月分块（预留 SQLite 升级方案） |
| 打包 | electron-builder（Windows NSIS） |

## 系统架构

![系统架构](docs/architecture.svg)

- 现场层：静电传感器 RS485 总线 → 串口服务器转 Modbus-TCP（功能码 04）
- 主进程：链路轮询与判级、JSON 落盘、配置与崩溃日志，另有托盘与悬浮球窗口
- 渲染层：大屏概览、点位详情/历史回放、配置与存储弹窗，经 `preload` contextBridge 与主进程 IPC 通信

## 目录结构

```
esd-screen-monitor/
├── main.js                 # 主进程：采集调度、IPC、托盘、悬浮球、崩溃日志
├── preload.js              # 主窗口安全桥
├── scripts/build.mjs       # esbuild 构建脚本（out/app.js + out/app.css）
├── lib/echarts.min.js      # 本地图表库
├── src/
│   ├── screen.html         # 大屏主界面
│   ├── float.html          # 桌面悬浮球
│   ├── modbus-link.js      # Modbus-TCP 链路 + MockLink
│   ├── database.js         # JSON 数据存储
│   ├── esd-rules.js        # 判级规则与默认阈值
│   ├── css/                # 按职责编号拆分的样式（00-base ... 90-utilities）
│   └── js/
│       ├── app.js          # 顶层编排
│       ├── core/           # api / constants / dom / state
│       └── features/       # 各功能模块（表格、趋势、历史、配置、存储等）
├── 使用说明.md             # 面向最终用户的交互说明
├── project_summary.md      # 开发记录与踩坑经验
└── AGENTS.md               # Git 协作约定
```

## 快速开始

环境要求：Node.js 18+（首次需可访问 npm 源安装开发依赖）。

```bash
npm install
npm start        # 先 esbuild 构建，再启动 Electron
```

也可以直接双击 `启动.bat`（自动处理 Node 路径与 Electron 环境变量）。

开发时可用监听模式：

```bash
npm run watch    # 修改 src/ 后自动重建到 out/
```

无硬件时可保持模拟模式（默认 `mock: true`），界面、曲线、报警均会正常演示。

## 硬件接入

现场架构：传感器 RS485 → 串口服务器 → 以太网 → 本工具（Modbus-TCP）。

关键参数：

| 项目 | 值 |
|------|-----|
| 协议 | Modbus-TCP，功能码 **04**（读输入寄存器） |
| 端口 | 串口服务器 Modbus-TCP 端口，通常 4001 |
| 从站地址 | 1~15，出厂默认 1（拨码可改） |
| 字节序 | 大端（float32 高字节在前） |

寄存器表（十进制）：

| 寄存器 | 数量 | 类型 | 含义 |
|--------|------|------|------|
| 1000 | 2 | float32 | 温度 ℃ |
| 1002 | 2 | float32 | 湿度 % |
| 1004 | 2 | float32 | 静电压 kV |
| 1006 | 2 | float32 | 传感器原始值 |
| 1008 | 1 | uint16 | 报警状态（0/1/2/3） |

接入步骤：

1. 打开 **⚙ 配置**，把对应链路的 **模拟模式** 取消（`mock` 改为 `false`）
2. 填写串口服务器 IP 与端口，点 **测试连接** 确认可达
3. 添加从站通道：从站地址与现场拨码一致，点位名称按「厂区名-设备名」命名（如 `BY-ESD01`），前缀对应的厂区可在配置弹窗的 **🏭 厂区管理** 中维护
4. 需要单独阈值的点位可勾选 **独立阈值**
5. 点 **开始采集**

首次接不上时，优先检查：`mock` 是否还开着、IP 能否 ping 通、从站地址是否正确、RS485 A/B 是否接反。

## 报警与阈值

- 首次启动默认阈值：一级 500 V、二级 1000 V、三级 1500 V（以 **⚙ 配置** 中的实际值为准）
- 判级依据：静电压绝对值 `|V|` 与三档阈值比较，等级由高到低取最严重
- 点位可设置独立阈值覆盖全局默认
- 蜂鸣节奏：一级 4s 单声 880Hz / 二级 2s 双声 1200Hz / 三级 1s 三声 1600Hz

## 数据存储

- 开发运行：数据写入项目目录下 `ESD-DB/`、配置写入 `ESD-CONFIG/screen-config.json`
- 安装包运行：默认写入 `%APPDATA%\esd-screen-monitor\ESD-DB\`
- 可在 **💾 存储** 中更改存储目录（重启生效），历史文件不自动迁移
- 按年分文件：`esd_YYYY.json`（如 `esd_2026.json`），文件内按月分块存储 `{"year":2026,"months":{"01":[...]}}`，事件按秒级原始值记录

## 打包

```bash
npm run dist
```

产物输出到 `dist/`，默认生成 NSIS 安装包 `esd-screen-monitor-<version>-x64.exe`，并附带 `win-unpacked/` 免安装绿色版。

首次打包需下载 Electron/NSIS 资源，若网络受限可设置镜像：

```bash
set ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/
set ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/
```

## 文档

- [使用说明.md](使用说明.md)：顶栏按钮、大屏区域、点位详情、历史回放、悬浮球、配置项
- [project_summary.md](project_summary.md)：架构、协议踩坑、存储方案演进、变更记录
- [AGENTS.md](AGENTS.md)：分支模型与提交信息约定

## 许可证

UNLICENSED · 中科飞龙（广州）
