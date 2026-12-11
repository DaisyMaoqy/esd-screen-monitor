// 全局共享可变状态。
// 所有 feature 模块统一通过 state.xxx 读写，消除模块间的隐式全局耦合。
//
// 单位约定（务必遵守）：
//   - d.value / state.currentDevices[].value  单位为 kV
//   - 阈值 level1/2/3 与所有展示数值           单位为 V
//   - 判级：gradeByVoltage(v * 1000, lv)
export const state = {
  // ---- 采集 ----
  isCollecting: false,

  // ---- 主数据 ----
  currentDevices: [],
  lastLinks: [],          // 链路状态缓存（勿挂 api：contextBridge 对象只读）
  trendData: {},          // deviceId -> [{ t, v, grade }]
  historyData: [],        // 正序（最早→最新），供趋势图与播放
  historySorted: [],      // [{ r, idx }] 倒序（最新→最早），供分页与序号
  historyPage: 1,
  historyPageSize: 20,    // 可选 20 / 30 / 50 / 100
  historyPlayIdx: -1,
  historyPlayTimer: null,

  // ---- 详情弹窗 ----
  activeDeviceId: null,

  // ---- 厂区卡片墙 / 厂区详情弹窗 ----
  wallMode: 'area',       // area | link
  areaDetail: null,       // { mode, key } 当前打开的厂区/链路详情
  rankCounts: {},         // 近 1 小时各厂区累计异常次数（主进程事件表统计）

  // ---- 图表实例与尺寸 ----
  rtChart: null,
  rtChartW: 0,
  rtChartH: 0,
  histChart: null,
  histChartW: 0,
  histChartH: 0,

  // ---- 蜂鸣 ----
  buzzCfg: { enabled: true, lv1: true, lv2: true, lv3: true },
  audioCtx: null,
  lastBuzzTs: 0,

  // ---- 配置弹窗 ----
  cfgCurrent: null,
  cfgHintTimer: null,
};
