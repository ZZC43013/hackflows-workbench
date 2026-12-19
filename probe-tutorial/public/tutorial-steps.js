export const DEFAULT_GND_REF = 'TP11';

export const CORE_TUTORIAL_STEPS = [
  {
    id: 'step-gnd',
    title: '准备与地参考确认',
    badge: '第 1 步 · 准备',
    targetId: 'TP11',
    gndId: 'TP12',
    meterMode: 'DC V 直流电压档（建议 20V 量程）',
    action: '先确认 USB 已供电、万用表拨到直流电压档。黑表笔稳定点住地参考 TP12（GND），红表笔轻触 TP11（GND）校零。',
    tip: '黑表笔一旦放到 GND 参考点，后续测量 TP1–TP4 时可保持不动，仅移动红表笔。',
    safety: '避免表笔针尖同时桥接相邻金属焊盘或器件引脚。',
  },
  {
    id: 'step-tp1',
    title: '测量 USB 输入电压 VIN',
    badge: '第 2 步 · 输入电源',
    targetId: 'TP1',
    gndId: 'TP11',
    meterMode: 'DC V 直流电压档',
    action: '黑表笔接 TP11（GND），红表笔垂直或微斜轻触 TP1（VIN），观察读数是否稳定在约 5V。',
    tip: '若 TP1 明显偏低或接近 0V，优先检查 Type-C 供电线、J1 接口与自恢复保险丝 PF1。',
    safety: '测量时保持手腕支撑，防止红表笔打滑短接旁边元器件。',
  },
  {
    id: 'step-tp2',
    title: '测量主 3.3V 稳压输出',
    badge: '第 3 步 · 稳压输出',
    targetId: 'TP2',
    gndId: 'TP11',
    meterMode: 'DC V 直流电压档',
    action: '黑表笔保持在 TP11（GND），红表笔移至 TP2（V / 3.3V），确认 LDO U5 输出是否稳定在约 3.3V。',
    tip: '若 TP1 有 5V 而 TP2 无 3.3V，接下来立刻测量使能脚 TP3（EN）判断是否为使能拉低。',
    safety: '不要用表笔大力按压测试点，轻触即可导通。',
  },
  {
    id: 'step-tp3',
    title: '测量稳压器使能脚 EN',
    badge: '第 4 步 · 使能信号',
    targetId: 'TP3',
    gndId: 'TP11',
    meterMode: 'DC V 直流电压档',
    action: '黑表笔保持在 TP11（GND），红表笔移至 TP3（EN）。正常情况下应为约 5V 高电平。',
    tip: 'EN 拉低会导致 AP2112K-3.3（U5）关闭 3.3V 输出，整板无法启动。',
    safety: '确认表笔未误触相邻的 TP2 或 TP4 焊盘。',
  },
  {
    id: 'step-tp4',
    title: '测量 MCU 复位脚 RST',
    badge: '第 5 步 · 复位信号',
    targetId: 'TP4',
    gndId: 'TP11',
    meterMode: 'DC V 直流电压档',
    action: '黑表笔保持在 TP11（GND），红表笔移至 TP4（RST）。正常运行态下应为约 3.3V。',
    tip: '若供电正常但板子无心跳，且 TP4 持续接近 0V，则重点排查复位按键 SW1 与复位电路。',
    safety: '此教程数值均为设计预期参考，不替代真机实测与故障判定。',
  },
];

export function buildTutorialSteps(testPoints = []) {
  const map = new Map(testPoints.map((tp) => [tp.id, tp]));
  return CORE_TUTORIAL_STEPS
    .filter((step) => map.has(step.targetId) && map.has(step.gndId))
    .map((step, index) => ({
      ...step,
      index,
      target: map.get(step.targetId),
      gnd: map.get(step.gndId),
    }));
}

export function buildCustomStep(tpId, testPoints = [], gndId = DEFAULT_GND_REF) {
  const map = new Map(testPoints.map((tp) => [tp.id, tp]));
  const target = map.get(tpId);
  if (!target) return null;
  const resolvedGndId = tpId === gndId
    ? (map.has('TP12') ? 'TP12' : (map.has('TP13') ? 'TP13' : gndId))
    : gndId;
  const gnd = map.get(resolvedGndId) || target;
  return {
    id: `custom-${tpId}`,
    title: `自由点测 · ${tpId} (${target.net})`,
    badge: `自由查看 · ${tpId}`,
    targetId: target.id,
    gndId: gnd.id,
    meterMode: 'DC V 直流电压档 / 逻辑观察',
    action: `黑表笔接 ${gnd.id}（${gnd.net}），红表笔轻触 ${target.id}（${target.net}）进行测量。`,
    tip: `当前测点位于 (${target.x_mm}, ${target.y_mm}) mm，网络名称 ${target.net}。`,
    safety: '设计预期仅供参考，实际结果以万用表/示波器实测为准。',
    target,
    gnd,
    custom: true,
  };
}

export function easeInOutCubic(t) {
  const x = Math.max(0, Math.min(1, t));
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

export function easeOutCubic(t) {
  const x = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - x, 3);
}

/**
 * Compute normalized probe trajectory state for animation progress p in [0, 1].
 * Phases:
 * - 0.00..0.48: arc move from start to hover point above target
 * - 0.48..0.66: brief hover pause so user clearly sees alignment
 * - 0.66..0.90: vertical drop onto pad surface
 * - 0.90..1.00: subtle contact settle & pulse
 */
export function evaluateProbePhase(progress) {
  const p = Math.max(0, Math.min(1, progress));
  if (p < 0.48) {
    const t = easeInOutCubic(p / 0.48);
    return { phase: 'approach', moveT: t, liftFactor: 1, contact: 0, arcLift: Math.sin(t * Math.PI) * 1.0 };
  }
  if (p < 0.66) {
    return { phase: 'hover', moveT: 1, liftFactor: 1, contact: 0, arcLift: 0 };
  }
  if (p < 0.90) {
    const t = easeInOutCubic((p - 0.66) / 0.24);
    return { phase: 'descend', moveT: 1, liftFactor: 1 - t, contact: t * 0.7, arcLift: 0 };
  }
  const t = easeOutCubic((p - 0.90) / 0.10);
  return { phase: 'contact', moveT: 1, liftFactor: 0, contact: 0.7 + 0.3 * t, arcLift: 0 };
}

export function clampStepIndex(index, total) {
  if (total <= 0) return 0;
  return Math.max(0, Math.min(total - 1, index));
}
