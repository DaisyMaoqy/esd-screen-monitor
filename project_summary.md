# 静电监控大屏监测系统 - 项目记忆

**项目路径**: E:\mqy\git\esd-screen-monitor\（最终交付位置）
**创建日期**: 2026-12-02
**硬件**: 中科飞龙 JDC-W03ZF 本安型防爆静电传感器（Modbus-RTU/TCP）

---

## 一、项目架构（关键文件）

```
esd-screen-monitor/
├── 启动.bat              ← 双击启动（诊断模式，秒退后不关闭窗口）
├── main.js               ← Electron 主进程：采集+IPC+悬浮球+崩溃日志
├── preload.js            ← 主窗口安全桥
├── package.json
├── project_summary.md    ← 本文件
├── node_modules/         ← Electron + modbus 库
└── src/
    ├── screen.html       ← 大屏主界面（详情弹窗+历史回放都在这）
    ├── float.html        ← 悬浮球
    ├── float-preload.js  ← 悬浮球预加载
    ├── database.js       ← JSON 文件存储（目前用，后续可换 SQLite）
    ├── modbus-link.js    ← Modbus-TCP + MockLink（模拟模式）
    ├── esd-rules.js      ← 静电判级规则
    └── audio/            ← 蜂鸣音频
```

## 二、硬件接入（踩坑经验，别再犯）

### 协议关键参数（来自产品说明书）
| 项目 | 值 | 说明 |
|------|-----|------|
| 通讯 | RS485 → 串口服务器 → TCP:4001 | 现场架构 |
| 协议 | **Modbus 功能码 04**（读输入寄存器 RO） | ❌ 之前写成 03 会读不出 |
| 从站地址 | 1~15，出厂默认 1 | 传感器拨码开关可改 |
| 字节序 | **大端大端**（高字节在前、高字在前） | float32 解析用 readFloatBE |

### 寄存器地址表（DEC 十进制）
| 寄存器 | 数量 | 类型 | 含义 |
|--------|------|------|------|
| 1000 | 2 | float32 | 温度 ℃ |
| 1002 | 2 | float32 | 湿度 % |
| **1004** | 2 | **float32** | **静电压 kV** ← 页面核心值 |
| 1006 | 2 | float32 | 传感器原始值 |
| 1008 | 1 | uint16 | 报警状态（0/1/2/3） |

### 从 main.js 改配置的 3 步（接真实硬件）
```javascript
// main.js 里的 DEFAULT_CONFIG，改这三处：
mock: false,                     // ① 关掉模拟
host: '192.168.1.174',          // ② 改成串口服务器 IP（先 ping 通）
slaves: [
  { slave: 1, deviceId: 'ESD-01', label: '点位名' },  // ③ 从站地址+点位名
]
```

### 接不上时的 7 步排查（按顺序）
1. mock 有没有改 false？（90% 的首次接不上是这个）
2. ping 串口服务器 IP 通不通？
3. MEMS 采集软件（桌面快捷方式）能不能连上同一 IP:端口？
4. 从站地址对不对？（传感器拨码开关/MEMS 软件看）
5. 传感器底部 9V 电源灯亮不亮？
6. RS485 A/B 线换一下试试（接反）
7. 功能码 04 不行？临时改成 0x03 再试（极少数老设备）

### modbus-link.js 关键代码位置
```javascript
// 功能码：
buf.writeUInt8(0x04, 7);  // 改成 0x03 可兼容老设备

// parseFloat32BE 函数（大端大端 float32 解析）
// 寄存器 1000-1001 → 温度，1004-1005 → 电压
```

---

## 三、数据存储方案演进

### 当前：JSON 文件存储（开箱即用，零编译）
```
路径: C:\Users\Win10\AppData\Roaming\esd-screen-monitor\ESD-DB\
格式: esd_2026.json → {"year":2026, "months":{"01":[...], "12":[...]}}
每行约 10 字段，JSON 序列化
```
- ✅ 优点：零依赖、可人工读、原子写入
- ⚠️ 缺点：单月超 10 万条后查询变慢、无索引
- **100 点位 × 1Hz ≈ 250GB/三年**（需要磁盘空间）

### 未来升级：SQLite better-sqlite3（推荐上线前做）

#### 升级步骤（30 分钟能搞定）

```bash
# ========== 1. 装 Python 3  ========== （3 分钟）
# 去 https://www.python.org/downloads/ 下载 3.11.x
# 安装时勾 "Add Python to PATH"（关键！）
# 装完验证：python --version

# ========== 2. 装 C++ Build Tools  ========== （10 分钟）
# 方式 A：VSCode 里按 Ctrl+Shift+X 搜 "C/C++" 按提示装
# 方式 B：命令行一键装（管理员 PowerShell）
npm install --global windows-build-tools
# 或装精简版：
npm install --global --production windows-build-tools

# ========== 3. 装 better-sqlite3  ========== （2-5 分钟）
cd esd-screen-monitor
npm install better-sqlite3

# ========== 4. 自动切换 ==========
# database.js 已写好自动检测逻辑：
# const Database = require('better-sqlite3'); // 没有就 throw，回退 JSON
# 装上后首次 init() 会自动创建 SQLite 库
```

#### SQLite 版存储架构（三级分层 + 按月分表）
```
热层（30天）  raw_202612      ← 秒级原始值，按月分表
温层（1年）   agg_min_202612  ← 1分钟聚合
冷层（3-5年） agg_day_2026    ← 天级聚合
事件表（永久） esd_events     ← 超阈值告警独立存
```
- **3年 100 点位 ≈ 15GB**（压缩比 600:1）
- 查询性能：历史回放从"遍历 JSON"变成"索引命中"

### AI 推荐的分层方案值得采纳的点
| 模块 | 评价 |
|------|------|
| 按月分表 raw_YYYYMM | ✅ 过期 DROP 是原子操作，不会碎片 |
| 热(30天)→温(1年)→冷(3年)分层 | ✅ 99%历史查询走聚合表，3年存储从 9TB → 15GB |
| 事件表独立存 | ✅ 报警是安全事件，清理原始数据不能丢报警 |
| 定期清理 + dry-run | ⚠️ 必须加安全闸门 |

---

## 四、Electron 开发踩坑

| 坑 | 解法 |
|----|------|
| **SyntaxError 导致窗口秒退** | main.js 多余的 `}` 没配对，加崩溃日志才能定位 |
| **单实例锁 Lock file Error code 5** | main.js 里 gotLock=false 不 quit；bat 加 --no-sandbox |
| bat 文件中文乱码 | Windows CMD 默认 GBK，bat 里别写中文，用纯 ASCII |
| better-sqlite3 要 Python + C++ 编译 | 先用 JSON 文件，上线前再装 SQLite |
| PowerShell 不支持 && \|\| | 用 ; 或 if ($LASTEXITCODE -eq 0) |
| cmd /c 被禁用 | 直接 PowerShell 原生命令 |
| Set-Content 会被杀软拦 | 用 Write 工具 |

---

## 五、样式调整记录

### 弹窗滚动条问题
- 原来 `overflow:auto` 会产生滚动条
- 现在用全局禁止：`.modal *::-webkit-scrollbar{display:none !important}`

### 弧形图样式（参考用户截图图二）
- 原来：连续渐变色 + 细指针
- 现在：分段仪表盘（9 段独立色块）+ 粗蓝指针 + 中间同心圆
- 用 CSS transform 旋转（不用 SVG transform）

### 趋势图尺寸
- 原来：跟随容器响应式
- 现在：固定 720×300，X 轴时间窗口动态滑动

---

## 六、崩溃日志位置

程序闪退时自动写日志到：
```
%APPDATA%\esd-screen-monitor\crash.log
即：C:\Users\Win10\AppData\Roaming\esd-screen-monitor\crash.log
```

---

## 七、现有可复用资源（源码在 E:\mqy\git\，资料在 E:\mqy\静电\）

| 路径 | 用途 |
|------|------|
| E:\mqy\git\esd-multimon\ | 多路监测工具源码（node_modules 可复用） |
| E:\mqy\git\esd-desktop\ | 单路直连版源码 |
| 静电监控大屏.html | 原始大屏排版参考 |
| 静电传感器数据格式与页面展示对接指南.html | **寄存器地址权威文档** |
| 产品图/JDC-W03ZF.png | 传感器外观 |
| 桌面: MEMS静电传感器数据采集程序.lnk | 原厂采集软件（验证链路用）|

---

*记录时间：2026-12-02*
*下次继续：接真实硬件、装 SQLite、三级分层存储重构*

## 2026-12-03 蜂鸣报警
- screen.html 新增 Web Audio 蜂鸣：一级 4s 单声 880Hz / 二级 2s 双声 1200Hz / 三级 1s 三声 1600Hz，多等级取最高
- 配置存 screen-config.json 的 buzzer:{enabled,lv1,lv2,lv3}，渲染进程默认全开
- 顶栏 🔊 蜂鸣按钮快捷切换总开关并即存（api.getConfig→改→api.setConfig）；配置弹窗有总开关+分级开关+试听
- onData 中 maybeBuzz(lv) 按 lv[1..3] 计数触发，lastBuzzTs 控制周期；AudioContext 首次点击页面解锁

## 2026-12-03 点位详情上下布局
- 实时监测/历史回放统一为上排 gauge-panel（仪表+读数+mini统计+24h统计/播放键），下排全宽 chart-panel；窄屏不再左右挤压
- 两个 SVG 仪表盘统一为圆心(150,170)、半径110的标准8段半圆，preserveAspectRatio=xMidYMid meet，防止拉伸
- rtChart 移除固定 720×300 和行内像素 style；rt/hist canvas 均按 clientWidth/clientHeight × DPR 设置 backing store，仅绘图像素自适应，数据窗口仍固定120秒
- openDetail、switchTab、window resize 通过 redrawActiveDetailChart 在 requestAnimationFrame 后重绘；隐藏/未完成布局（宽<100或高<60）直接跳过
- 历史表格区域缩至86px可滚动，为全宽趋势图留出空间

## 2026-12-03 统一可视滚动条
- 用户明确要求可滚动区域显示滚动条，替代此前“隐藏滚动条”的规则，避免不知道还有更多内容
- screen.html 统一 panel-body / table-scroll / 所有弹窗子元素：7px、深色轨道、科技青渐变滑块、hover高亮、无上下箭头，仅内容溢出时出现
- 移除 .modal * 的 scrollbar-width:none 和 ::-webkit-scrollbar display:none；移除 .table-scroll 的 overflow:hidden!important
- detailModal 主体仍固定不滚动，只有历史表格等内容区滚动；链路从站通道（max-height160px）、配置链路、存储文件明细均显示同一样式

## 2026-12-03 详情图表参考 esd-desktop（覆盖此前分段仪表/实时canvas方案）
- 弧形图复用 esd-desktop/src/index.html：viewBox 10 28 310 192，M35 185 A130...295 185，#123a5e 19px底轨 + 14px连续渐变（rtArcGrad/hArcGrad），实时和历史共用样式
- setGaugeNeedle(id,v,lv) 用 rotate(ang,165,185)，ang=v/3000*90；指针线/圆点和dValue/hValue均随LVC报警颜色变化
- 从 esd-desktop/lib 复制本地 lib/echarts.min.js（1,029,203 bytes），screen.html 以 ../lib/echarts.min.js 引入，无网络依赖
- rtChart 从 canvas 改 div + ECharts：animation:false、smooth:true、smoothMonotone:x、2px #00d9ff、area rgba(0,217,255,.12)、yAxis scale:true、category时间轴、axis tooltip
- 动态逻辑与参考一致：每次onData先push且超过MAX_TREND=120即shift，drawRealtimeChart仅setOption更新labels/values；不足120条类目轴铺满，满后整体左滚，不再有旧canvas只画左侧/阈值虚线/等级散点
- redrawActiveDetailChart在打开/切Tab/resize后调用，rtChart按容器尺寸resize

## 2026-12-03 历史回放复用 ECharts
- histChart 同样从 canvas 改 div + 本地 ECharts，配置与实时趋势一致：平滑青线、浅青面积、自适应Y轴、时间类目轴、axis tooltip、animation:false
- 保留最多500个抽样点；showHistoryFrame每帧setOption更新黄色markPoint圆点和markLine竖线，联动表格和弧形指针，自动播放逻辑不变
- 查询结果为空时清空xAxis/series/markPoint/markLine并显示暂无数据，不残留上一次曲线

## 2026-12-03 详情信息标签与历史表格布局
- .mini-stat span 中文标签从10px升至12px、颜色改#a8c6df，数值从15px升至16px；实时温湿度/原始值/更新时间与历史温湿度/序号/总条数共用
- 历史下方新增.history-content：grid-template-columns minmax(0,1.65fr) minmax(340px,1fr)，左ECharts趋势、右等高明细表，查询条件仍全宽置顶
- 右侧表格取消86px高度限制，独立overflow:auto，thead sticky吸顶；固定六列比例，时间显示MM-DD HH:mm:ss并以title保留完整日期，避免侧栏过宽

## 2026-12-03 链路弹窗滚动位置保持
- 根因：renderLinkStatus每次onData调用renderLinkModal，list.innerHTML重建导致原滚动元素销毁、scrollTop归0
- 从站滚动容器新增.link-slave-list及data-link-id；renderLinkModal重建前按linkId保存scrollTop，同时保存modal-body位置
- innerHTML更新后同步恢复各列表和主体滚动位置，保留下一秒实时状态刷新且不再自动回顶

## 2026-12-03 中列柱状图坐标偏移
- drawMainTrend原按parentElement.getBoundingClientRect设置canvas像素及行内CSS尺寸，父panel-body的padding被重复计入，导致X轴时间标签向下/向右偏移
- 改为cv.clientWidth/clientHeight作为逻辑尺寸，backing store按DPR设置，不再写行内style；绘图严格限制在canvas实际内容区

## 2026-12-03 中列图表命名与统计口径明确
- 标题“实时静电趋势”改“全点位采样与告警统计”，副标题“最近120秒·每15秒统计”
- 图例改“采样记录数/告警记录数”，不改变现有聚合逻辑：a累加所有在线有效样本，b累加其中grade>=1样本，均不按deviceId去重
- 24点1Hz时每15秒青柱360是采样记录而非传感器数；橙柱表示告警持续记录而非告警点位或新增事件

## 2026-12-03 用户自定义存储目录
- 配置新增storagePath绝对路径字段，main.js dbDir优先使用该值，空值仍回退dataRoot()/ESD-DB；normalizeConfig会保留并规范化该字段
- 存储概览新增“更改存储目录…”按钮，preload桥接chooseDbFolder→主进程choose-db-folder，系统目录选择后校验目录可写并保存screen-config.json
- 采用重启生效方案，不动态切换运行中的数据库；get-storage-info同时返回active dbPath和configuredDbPath，前端黄色提示待生效新目录
- 重启前open-db-folder仍打开当前数据库目录；旧历史文件保留原目录不自动迁移，用户可在彻底退出后手动复制esd_*.json
- main/preload/screen内嵌脚本node --check均exit=0

## 2026-12-03 中列最高电压信息条温湿度字段
- 修复msTemp/msHum误读topDev.temp/hum导致始终--的问题，统一数据源字段为temperature/humidity
- 实时表格和点位详情原本已使用正确字段；MockLink和ModbusTcpLink也统一输出temperature/humidity

## 2026-12-03 点位近24小时统计单位修复
- 数据库存value为kV，database.queryStats读取后统一*1000返回V；screen打开点位详情时又对max/min/avg *1000，导致显示放大1000倍
- 移除弹窗二次换算，直接Math.round(s.max/s.min/s.avg)显示V；截图2154000V/-1321000V/7000V应为约2154V/-1321V/7V
- 统计口径：近24h queryRaw最多100000条；max/min为带符号最大最小值，avg为带符号算术平均（正负会抵消），maxGrade为样本最高报警等级

## 2026-12-03 配置弹窗输入框与删除按钮
- 新增.cfg-link输入框统一CSS：28px高、深色背景、边框/聚焦光晕、placeholder、复选框accent-color；修复端口/间隔/超时原生白底样式
- 所有链路按钮flex-shrink:0且不换行；从站删除按钮固定46px并改文字“删除”，独立阈值区不压缩，避免被点位名称弹性输入框挤窄

## 2026-12-03 历史明细完整展示与倒序
- 实测ESD-01在10:52~11:52数据库queryRaw正好1393条，最后11:46:17；区间存在6个>2s采集空档，总空档约1861s、最大731s，数量少不是查询丢失
- 原renderHistTable写死slice(0,100)只显示最早100条，现展示查询结果全部行；historyData仍保持时间正序供趋势/播放，表格用{r,idx}按timestamp倒序，最新在前且onclick保留原帧idx
- 自动播放不再每200ms innerHTML整表重建，updateHistTableSelection只更新前后两个选中行，保留滚动位置并降低大结果集开销

## 2026-12-03 配置输入长度与范围统一校验
- 字段规则：IP必填maxlength45（IPv4/IPv6）；port必填1~65535/data-digits5；interval 200~600000/6位；timeout 200~60000/5位；slave 1~247/3位；label/deviceId必填maxlength32；全局及独立阈值1~3000/4位且一级<二级<三级
- 静态及动态输入添加data-field/data-required/data-digits/min/max/step/title；独立阈值未勾选时disabled，不参与校验
- beforeinput拦截文本超长并提示；input处理数字type=number不支持maxlength的问题，超位立即截回并提示，粘贴同样生效
- cfgFormHint底部字段级提示+红边/黄色警告；validateConfigForm保存前复查必填、长度、整数、范围、阈值顺序并focus/alert，阻止非法配置落盘
- 页面脚本node --check exit=0

## 2026-12-03 历史明细表分页
- 右列改为 .hist-col 纵向布局：上方 table-scroll（flex:1 独立滚动），下方 .history-pager 固定分页栏
- 分页栏：首页/上一页/下一页/末页 + 共X条·第a/b页 + 每页条数下拉 20(默认)/30/50/100；首末页按钮禁用态随页码变化
- 新增 historySorted（按时间倒序的{r,idx}）与 historyPage/historyPageSize 状态；loadHistory 建表后 historyPage=1，清空数据时一并重置
- renderHistTable 仅 slice 当前页渲染，序号 = (page-1)*pageSize + i + 1（从1连续）；updateHistPager 处理越界纠正与禁用态
- showHistoryFrame 中用 pageOfHistIdx 定位当前帧页码，跨页时 renderHistTable 翻页高亮，同页时只 updateHistTableSelection 更新两行，播放流畅不卡
- 切换 pageSize 回到首页避免越界空白页；页面脚本 node --check exit=0

## 2026-12-03 厂区柱状图语义澄清
- 多点位厂区的单根柱子是聚合值，原图例“当前电压/近期峰值”易被误解为厂区整体电压
- 图例改为“当前最高电压”（厂区内点位当前电压绝对值max）与“近2分钟峰值”（近2分钟绝对值max）
- X轴厂区名下方从“N台”改为“N台 · M报警”，M=该厂区当前在线且grade>=1的点位数，M>0标红，表达规模与严重程度
- 页面脚本 node --check exit=0；使用说明 2.4 已同步
