'use strict';

function finiteNumber(value) {
  const valid = typeof value === 'number' || (typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value));
  return valid && Number.isFinite(Number(value)) ? Number(value) : null;
}

function dayFromDigits(value) {
  const text = String(value || '');
  if (!/^\d{8}$/.test(text)) return null;
  const date = text.slice(0, 4) + '-' + text.slice(4, 6) + '-' + text.slice(6);
  const time = Date.parse(date);
  return Number.isFinite(time) && new Date(time).toISOString().startsWith(date) ? date : null;
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function round1(n) {
  return Math.round(n * 10) / 10;
}

function toClockMinutes(hhmm) {
  return Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(2, 4));
}

function fromClockMinutes(totalMinutes) {
  const h = String(Math.floor(totalMinutes / 60)).padStart(2, '0');
  const m = String(totalMinutes % 60).padStart(2, '0');
  return h + m;
}

function formatHHMM(hhmm) {
  return hhmm.slice(0, 2) + ':' + hhmm.slice(2, 4);
}

/**
 * 将任意北京时间 HHMM 映射到 A 股有效交易分钟与已开盘交易时长（0..240 分钟）
 * - 09:30..11:30 => 上午 0..120 分钟
 * - 11:31..12:59 => 午间休市，对齐 11:30（120 分钟）
 * - 13:00..14:59 => 下午 120..239 分钟
 * - >= 15:00     => 已收盘，对齐 15:00（240 分钟）
 */
function normalizeTradingMinute(hhmm) {
  if (typeof hhmm !== 'string' || !/^\d{4}$/.test(hhmm)) return null;
  const mins = toClockMinutes(hhmm);
  const openAm = 9 * 60 + 30;
  const closeAm = 11 * 60 + 30;
  const openPm = 13 * 60;
  const closePm = 15 * 60;

  if (mins < openAm) return null;
  if (mins <= closeAm) {
    return { minute: hhmm, elapsed: mins - openAm, phase: 'morning', label: formatHHMM(hhmm) };
  }
  if (mins < openPm) {
    return { minute: '1130', elapsed: 120, phase: 'midday', label: '11:30（午休）' };
  }
  if (mins < closePm) {
    return { minute: hhmm, elapsed: 120 + (mins - openPm), phase: 'afternoon', label: formatHHMM(hhmm) };
  }
  return { minute: '1500', elapsed: 240, phase: 'closed', label: '15:00（收盘）' };
}

/**
 * 在 A 股交易时间轴上向前偏移 deltaTradingMinutes 分钟（自动跨越 11:30-13:00 午休）
 */
function shiftTradingMinuteBack(tradingMinute, deltaTradingMinutes) {
  const info = normalizeTradingMinute(tradingMinute);
  if (!info || info.elapsed < deltaTradingMinutes) return null;
  const targetElapsed = info.elapsed - deltaTradingMinutes;
  if (targetElapsed <= 120) {
    return fromClockMinutes(9 * 60 + 30 + targetElapsed);
  }
  return fromClockMinutes(13 * 60 + (targetElapsed - 120));
}

/**
 * 解析腾讯分时多日接口（web.ifzq.gtimg.cn/appstock/app/day/query）返回的分钟级累计成交额
 * 返回 Map<YYYY-MM-DD, Map<HHMM, cumulativeYuan>>
 */
function parseTencentIntradaySessions(text, code) {
  const sessions = JSON.parse(text).data?.[code]?.data;
  const result = new Map();
  if (!Array.isArray(sessions)) return result;

  for (const session of sessions) {
    const date = dayFromDigits(session?.date);
    if (!date || !Array.isArray(session.data)) continue;
    const minuteMap = new Map();
    for (const point of session.data) {
      if (typeof point !== 'string') continue;
      const parts = point.trim().split(/\s+/);
      const hhmm = parts[0];
      const amount = finiteNumber(parts[3]);
      if (/^\d{4}$/.test(hhmm) && amount !== null && amount > 0) {
        minuteMap.set(hhmm, amount);
      }
    }
    if (minuteMap.size > 0) result.set(date, minuteMap);
  }
  return result;
}

/**
 * 从某日分钟级 Map 中查找 <= targetMinute 的最近累计成交额
 */
function lookupCumulativeAt(minuteMap, targetMinute) {
  if (!minuteMap || !targetMinute) return null;
  if (minuteMap.has(targetMinute)) return minuteMap.get(targetMinute);
  let bestMinute = null;
  for (const m of minuteMap.keys()) {
    if (m <= targetMinute && (bestMinute === null || m > bestMinute)) {
      bestMinute = m;
    }
  }
  return bestMinute ? minuteMap.get(bestMinute) : null;
}

/**
 * 计算：
 * 1. sameTime：与上个交易日同一交易时刻累计成交额的精确对比（差额、百分比、量比）
 * 2. forecast：基于近期完整交易日分钟级 U 型成交占比曲线 + 近 30 分钟增量斜率校准的全天成交额预测模型与置信区间
 */
function computeSameTimeAndForecast({ date, quoteMinute, currentAmount, shSessions, szSessions }) {
  if (!date || !(currentAmount > 0) || !(shSessions instanceof Map) || !(szSessions instanceof Map)) {
    return { sameTime: null, forecast: null };
  }

  const slot = normalizeTradingMinute(quoteMinute);
  if (!slot) {
    return { sameTime: null, forecast: null };
  }

  // 收集历史完整交易日（< date 且沪深双方都有 15:00 收盘累计成交额）
  const completedDays = [];
  for (const day of shSessions.keys()) {
    if (day >= date || !szSessions.has(day)) continue;
    const shClose = lookupCumulativeAt(shSessions.get(day), '1500');
    const szClose = lookupCumulativeAt(szSessions.get(day), '1500');
    if (shClose > 0 && szClose > 0) {
      completedDays.push({
        date: day,
        shMap: shSessions.get(day),
        szMap: szSessions.get(day),
        fullAmount: shClose + szClose
      });
    }
  }
  completedDays.sort((a, b) => a.date.localeCompare(b.date));
  if (completedDays.length === 0) {
    return { sameTime: null, forecast: null };
  }

  // 1) 跟上个交易日同期对比
  const prevDay = completedDays[completedDays.length - 1];
  const prevShAt = lookupCumulativeAt(prevDay.shMap, slot.minute);
  const prevSzAt = lookupCumulativeAt(prevDay.szMap, slot.minute);
  let sameTime = null;

  if (prevShAt > 0 && prevSzAt > 0) {
    const previousAmount = round2(prevShAt + prevSzAt);
    const change = round2(currentAmount - previousAmount);
    const changePct = round2((change / previousAmount) * 100);
    const ratio = Math.round((currentAmount / previousAmount) * 1000) / 1000;
    sameTime = {
      previousDate: prevDay.date,
      minute: slot.minute,
      timeLabel: slot.label,
      phase: slot.phase,
      previousAmount,
      change,
      changePct,
      ratio
    };
  }

  // 2) 预测全天成交额模型
  if (slot.phase === 'closed') {
    const vsPrevChange = round2(currentAmount - prevDay.fullAmount);
    const vsPrevPct = round2((vsPrevChange / prevDay.fullAmount) * 100);
    return {
      sameTime,
      forecast: {
        status: 'closed',
        minute: '1500',
        timeLabel: slot.label,
        predictedAmount: round2(currentAmount),
        low: round2(currentAmount),
        high: round2(currentAmount),
        progressPct: 100,
        vsPreviousFullDayChange: vsPrevChange,
        vsPreviousFullDayPct: vsPrevPct,
        previousDate: prevDay.date,
        previousFullAmount: round2(prevDay.fullAmount),
        sampleDays: completedDays.length,
        paceSignal: 'settled',
        paceLabel: '已收盘',
        earlyWarning: false,
        method: '已收盘（实际全天成交额）'
      }
    };
  }

  // 盘中：提取近期最多 5 个历史完整交易日在同一时刻的分时累计占比 f_d(t)
  const recentDays = completedDays.slice(-5);
  const decay = 0.78;
  const samples = [];
  for (let i = 0; i < recentDays.length; i++) {
    const d = recentDays[i];
    const shAt = lookupCumulativeAt(d.shMap, slot.minute);
    const szAt = lookupCumulativeAt(d.szMap, slot.minute);
    if (!(shAt > 0 && szAt > 0)) continue;
    const share = (shAt + szAt) / d.fullAmount;
    if (share > 0.002 && share <= 1.001) {
      // 越近的交易日权重越高
      const age = recentDays.length - 1 - i;
      samples.push({ day: d, share: Math.min(1, share), weight: Math.pow(decay, age) });
    }
  }

  if (samples.length === 0) {
    return { sameTime, forecast: null };
  }

  const totalWeight = samples.reduce((s, x) => s + x.weight, 0);
  const weightedShare = samples.reduce((s, x) => s + x.share * x.weight, 0) / totalWeight;
  const baseEstimate = currentAmount / weightedShare;

  // 近 30 分钟增量斜率校准（仅在已交易 >= 30 分钟且当日分时序列可用时启用）
  let paceEstimate = null;
  let paceWeight = 0;
  let paceSignal = 'steady';
  let paceLabel = '节奏平稳';

  const lookbackMinute = shiftTradingMinuteBack(slot.minute, 30);
  const todaySh = shSessions.get(date);
  const todaySz = szSessions.get(date);
  if (lookbackMinute && todaySh && todaySz) {
    const todayPrevSh = lookupCumulativeAt(todaySh, lookbackMinute);
    const todayPrevSz = lookupCumulativeAt(todaySz, lookbackMinute);
    const todayDelta = todayPrevSh > 0 && todayPrevSz > 0 ? currentAmount - (todayPrevSh + todayPrevSz) : null;

    if (todayDelta > 0) {
      let histDeltaShareSum = 0;
      let histDeltaWeightSum = 0;
      for (const sample of samples) {
        const shPrev = lookupCumulativeAt(sample.day.shMap, lookbackMinute);
        const szPrev = lookupCumulativeAt(sample.day.szMap, lookbackMinute);
        if (shPrev > 0 && szPrev > 0) {
          const prevShare = (shPrev + szPrev) / sample.day.fullAmount;
          const deltaShare = sample.share - prevShare;
          if (deltaShare > 0.005) {
            histDeltaShareSum += deltaShare * sample.weight;
            histDeltaWeightSum += sample.weight;
          }
        }
      }

      if (histDeltaWeightSum > 0) {
        const expectedDeltaShare = histDeltaShareSum / histDeltaWeightSum;
        const remainingShare = Math.max(0, 1 - weightedShare);
        if (expectedDeltaShare > 0.01 && remainingShare > 0.01) {
          const rawPaceEst = currentAmount + (todayDelta / expectedDeltaShare) * remainingShare;
          // 约束单窗口极端尖峰对全天预测的过度扰动
          paceEstimate = Math.min(baseEstimate * 1.35, Math.max(baseEstimate * 0.7, rawPaceEst));
          paceWeight = Math.min(0.28, 0.35 * remainingShare);

          const paceRatio = rawPaceEst / baseEstimate;
          if (paceRatio >= 1.06) {
            paceSignal = 'accelerating';
            paceLabel = '近30分钟放量加速';
          } else if (paceRatio <= 0.94) {
            paceSignal = 'decelerating';
            paceLabel = '近30分钟缩量减速';
          }
        }
      }
    }
  }

  const predictedAmount = round2(
    paceEstimate !== null ? (1 - paceWeight) * baseEstimate + paceWeight * paceEstimate : baseEstimate
  );

  // 经验置信区间：基于历史分时占比离散度 + 剩余交易占比不确定性，随收盘临近自然收敛
  const variance = samples.reduce((s, x) => s + x.weight * Math.pow(x.share - weightedShare, 2), 0) / totalWeight;
  const relStd = Math.sqrt(variance) / weightedShare;
  const remainingShare = Math.max(0, 1 - weightedShare);
  const halfSpread = Math.min(0.25, Math.max(0.015, relStd * 1.35 + remainingShare * 0.07));

  const low = round2(Math.max(currentAmount, predictedAmount * (1 - halfSpread)));
  const high = round2(predictedAmount * (1 + halfSpread));
  const vsPrevChange = round2(predictedAmount - prevDay.fullAmount);
  const vsPrevPct = round2((vsPrevChange / prevDay.fullAmount) * 100);

  return {
    sameTime,
    forecast: {
      status: 'intraday',
      minute: slot.minute,
      timeLabel: slot.label,
      phase: slot.phase,
      elapsedMinutes: slot.elapsed,
      predictedAmount,
      low,
      high,
      progressPct: round1(weightedShare * 100),
      baseEstimate: round2(baseEstimate),
      paceEstimate: paceEstimate !== null ? round2(paceEstimate) : null,
      paceWeight: round2(paceWeight),
      paceSignal,
      paceLabel,
      vsPreviousFullDayChange: vsPrevChange,
      vsPreviousFullDayPct: vsPrevPct,
      previousDate: prevDay.date,
      previousFullAmount: round2(prevDay.fullAmount),
      sampleDays: samples.length,
      earlyWarning: slot.elapsed < 10,
      method:
        paceEstimate !== null
          ? `近 ${samples.length} 日分时 U 型占比 + 近 30 分钟增量斜率校准`
          : `近 ${samples.length} 日分时 U 型占比加权模型`
    }
  };
}

module.exports = {
  normalizeTradingMinute,
  shiftTradingMinuteBack,
  parseTencentIntradaySessions,
  lookupCumulativeAt,
  computeSameTimeAndForecast
};
