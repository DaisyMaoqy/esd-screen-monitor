/**
 * 静电判级规则
 * 按静电压绝对值判级：|V| > t3 红 / > t2 橙 / > t1 黄 / else 正常
 */
'use strict';

// 默认阈值（量程 ±3000V）
const THRESHOLDS = { level1: 500, level2: 1000, level3: 1500 };
const LEVEL_NAMES = ['正常', '一级', '二级', '三级'];
const LEVEL_COLORS = ['#00d9ff', '#ffd23f', '#ff9f40', '#ff6273'];
const LEVEL_CLASSES = ['lv-blue', 'lv-yellow', 'lv-orange', 'lv-red'];

function gradeByVoltage(voltage, levels) {
  const lv = levels || THRESHOLDS;
  const a = Math.abs(voltage);
  let level = 0;
  if (a > lv.level3) level = 3;
  else if (a > lv.level2) level = 2;
  else if (a > lv.level1) level = 1;
  
  return {
    level,
    levelName: LEVEL_NAMES[level],
    color: LEVEL_COLORS[level]
  };
}

function normalizeLevels(raw, fallback) {
  const fb = fallback || THRESHOLDS;
  const src = raw || {};
  const level1 = Math.max(1, parseInt(src.level1, 10) || fb.level1);
  const level2 = Math.max(level1 + 1, parseInt(src.level2, 10) || fb.level2);
  const level3 = Math.max(level2 + 1, parseInt(src.level3, 10) || fb.level3);
  return { level1, level2, level3 };
}

module.exports = {
  THRESHOLDS,
  LEVEL_NAMES,
  LEVEL_COLORS,
  LEVEL_CLASSES,
  gradeByVoltage,
  normalizeLevels
};
