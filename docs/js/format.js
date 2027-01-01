/* Pure formatting, label, timestamp, and fallback calculation helpers */

import { state } from "./state.js";

export function isUsd(acc) {
  return (acc?.meta?.quote || "KRW") === "USD";
}

export function fmtMoney(val, acc, signed = false) {
  if (val === null || val === undefined || Number.isNaN(Number(val))) return "-";
  const n = Number(val);
  if (isUsd(acc)) {
    const sign = n < 0 ? "-" : signed && n > 0 ? "+" : "";
    return `${sign}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  const r = Math.round(n);
  const prefix = signed && r > 0 ? "+" : "";
  return `${prefix}${r.toLocaleString("ko-KR")}원`;
}

export function fmtAxisMoney(val, acc, compact = false) {
  if (val === null || val === undefined || Number.isNaN(Number(val))) return "-";
  const n = Number(val);
  if (isUsd(acc)) {
    if (compact && Math.abs(n) >= 1000) return `$${(n / 1000).toFixed(2)}k`;
    return `$${n.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}`;
  }
  if (compact && Math.abs(n) >= 1_000_000_000) return `${(n / 100_000_000).toFixed(2)}억`;
  if (compact && Math.abs(n) >= 1_000_000) return `${Math.round(n / 10_000).toLocaleString("ko-KR")}만`;
  return Math.round(n).toLocaleString("ko-KR");
}

export function fmtQty(val, acc) {
  if (val === null || val === undefined || Number.isNaN(Number(val))) return "-";
  const meta = acc?.meta || {};
  const dec = meta.qty_decimals !== undefined ? Number(meta.qty_decimals) : 4;
  const n = Number(val);
  const unit = meta.market_type === "crypto" ? (meta.short_name || "SOL") : meta.market_type === "futures" ? "계약" : "주";
  return `${n.toLocaleString("ko-KR", { minimumFractionDigits: dec, maximumFractionDigits: dec })} ${unit}`;
}

export function fmtCompactQty(val, acc) {
  if (val === null || val === undefined || Number.isNaN(Number(val))) return "-";
  const meta = acc?.meta || {};
  const dec = meta.qty_decimals !== undefined ? Number(meta.qty_decimals) : 4;
  const maxDec = Math.max(0, Math.min(dec, 4));
  const n = Number(val);
  const unit = meta.market_type === "crypto" ? (meta.short_name || "SOL") : meta.market_type === "futures" ? "계약" : "주";
  const numStr = maxDec === 0
    ? Math.round(n).toLocaleString("ko-KR")
    : n.toLocaleString("ko-KR", { maximumFractionDigits: maxDec });
  return `${numStr} ${unit}`;
}

export function fmtPct(val, signed = true, suffix = "%") {
  if (val === null || val === undefined || Number.isNaN(Number(val))) return "-";
  const n = Number(val);
  const prefix = signed && n > 0 ? "+" : "";
  return `${prefix}${n.toFixed(2)}${suffix}`;
}

export function fmtKrwOnly(val, signed = false) {
  if (val === null || val === undefined || Number.isNaN(Number(val))) return "-";
  const r = Math.round(Number(val));
  const prefix = signed && r > 0 ? "+" : "";
  return `${prefix}${r.toLocaleString("ko-KR")}원`;
}

export function fmtUsdOnly(val, signed = false) {
  if (val === null || val === undefined || Number.isNaN(Number(val))) return "-";
  const n = Number(val);
  const sign = n < 0 ? "-" : signed && n > 0 ? "+" : "";
  return `${sign}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function signClass(val) {
  if (val === null || val === undefined) return "is-neutral";
  const n = Number(val);
  if (n > 0.0001) return "is-pos";
  if (n < -0.0001) return "is-neg";
  return "is-neutral";
}

export function shortKst(kstStr) {
  if (!kstStr) return "-";
  return kstStr.slice(5, 16);
}

export function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function triggerLabel(trigger) {
  const map = {
    quant_adaptive_v4: "자가적응 v4",
    quant_adaptive: "적응형 v3",
    quant_shortterm: "퀀트 단타 v2",
    quant_fallback: "퀀트 v1",
    stop_loss: "장중 손절",
    trailing_stop: "트레일링 익절",
    take_profit: "장중 익절",
  };
  return map[trigger] || trigger;
}

export function alignLabel(align) {
  const map = { bullish: "강세", bearish: "약세", mixed: "혼조" };
  return map[align] || align;
}

export function htfLabel(trend) {
  const map = { uptrend: "상승", downtrend: "하락", sideways: "횡보" };
  return map[trend] || trend;
}

export function parsePointTimeMs(p) {
  if (!p) return NaN;
  if (p.ts !== undefined && p.ts !== null && !Number.isNaN(Number(p.ts))) return Number(p.ts);
  if (p.time_utc) {
    const t = Date.parse(p.time_utc);
    if (!Number.isNaN(t)) return t;
  }
  if (p.time_kst && /^\d{4}-\d{2}-\d{2}/.test(p.time_kst)) {
    const iso = `${p.time_kst.slice(0, 10)}T${p.time_kst.slice(11, 19) || "00:00:00"}+09:00`;
    const t = Date.parse(iso);
    if (!Number.isNaN(t)) return t;
  }
  return NaN;
}

function isUsEdtNow() {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York",
      timeZoneName: "short",
    }).formatToParts(new Date());
    const tz = parts.find((p) => p.type === "timeZoneName")?.value || "";
    return tz === "EDT";
  } catch (_) {
    return false;
  }
}

export function getMarketHoursInfo(acc) {
  const meta = acc?.meta || {};
  const mtype = meta.market_type || "crypto";
  if (mtype === "crypto") {
    return {
      hoursText: "장 운영시간: 연중무휴 24시간 (00:00 ~ 24:00 KST)",
      tooltip: "Upbit KRW 마켓 365일 24시간 상시 거래",
    };
  }
  if (mtype === "futures") {
    if (isUsEdtNow()) {
      return {
        hoursText: "평일 23시간 (월 07:00 ~ 토 06:00 KST · 매일 06~07시 점검)",
        tooltip: "CME / COMEX Globex 전자거래 기준 (서머타임 EDT 자동 반영, 주말 휴장)",
      };
    }
    return {
      hoursText: "평일 23시간 (월 08:00 ~ 토 07:00 KST · 매일 07~08시 점검)",
      tooltip: "CME / COMEX Globex 전자거래 기준 (동절기 표준시 EST 자동 반영, 주말 휴장)",
    };
  }
  if (mtype === "kr_stock") {
    return {
      hoursText: "정규장 평일 09:00 ~ 15:30 KST",
      tooltip: "한국거래소(KRX) 정규장 기준 (주말·공휴일 휴장, 시뮬레이터 60분봉 매매 시간)",
    };
  }
  if (mtype === "us_stock") {
    if (isUsEdtNow()) {
      return {
        hoursText: "정규장 평일 22:30 ~ 익일 05:00 KST (09:30~16:00 EDT · 서머타임)",
        tooltip: "미국 정규장 기준 (서머타임 EDT 자동 반영, 주말·미국 휴장일 제외)",
      };
    }
    return {
      hoursText: "정규장 평일 23:30 ~ 익일 06:00 KST (09:30~16:00 EST · 표준시)",
      tooltip: "미국 정규장 기준 (동절기 표준시 EST 자동 반영, 주말·미국 휴장일 제외)",
    };
  }
  return { hoursText: "정규장 운영시간 정보 없음", tooltip: "" };
}

export function getAssetEmaMeta(acc) {
  const dna = acc?.indicators?.chart_dna || {};
  const meta = acc?.meta || {};
  return {
    fastBars: dna.ema_fast_bars || meta.ema_fast_bars || 5,
    midBars: dna.ema_mid_bars || meta.ema_mid_bars || 13,
    macroBars: dna.ema_macro_bars || meta.ema_macro_bars || null,
  };
}

export function getVersionChanges(acc) {
  if (Array.isArray(acc.version_changes) && acc.version_changes.length) {
    return acc.version_changes;
  }
  const raw = [...(acc.briefings || [])].reverse();
  const out = [];
  let prev = null;
  raw.forEach((h) => {
    const m = h.decision?.model_name;
    if (m && prev && m !== prev) {
      const match = m.match(/v\d+(?:\.\d+)?/i);
      out.push({
        run_id: h.run_id,
        time_kst: h.time_kst,
        from_model: prev,
        to_model: m,
        label: match ? `${match[0].toLowerCase()} 전환` : `${m} 전환`,
      });
    }
    if (m) prev = m;
  });
  return out;
}

export function getStrategyMilestones(acc) {
  const s = acc?.summary || {};
  const dec = acc?.latest_briefing?.decision || {};
  const firstSeries = (acc?.series || [])[0] || {};
  const resetKst = acc?.reset_info?.time_kst || s.reset_at_kst || s.started_at_kst || firstSeries.time_kst || "";
  const resetUtc = acc?.reset_info?.time_utc || s.reset_at_utc || firstSeries.time_utc || "";
  const initModel = acc?.reset_info?.model_name || firstSeries.model_name || acc?.current_model || dec.model_name || "quant-adaptive-v4";
  const initVerMatch = String(initModel).match(/v\d+(?:\.\d+)?/i);
  const initShortVer = acc?.reset_info?.short_version || (initVerMatch ? initVerMatch[0].toLowerCase() : initModel);

  const milestones = [];
  if (resetKst) {
    milestones.push({
      eventType: "reset",
      time_kst: resetKst,
      time_utc: resetUtc,
      model_name: initModel,
      short_version: initShortVer,
      desktopLabel: `리셋 ${shortKst(resetKst)} · ${initModel}`,
      mobileLabel: `리셋 ${shortKst(resetKst)} · ${initShortVer}`,
    });
  }

  getVersionChanges(acc).forEach((vc) => {
    const toModel = vc.to_model || vc.model_name || "";
    const vm = String(toModel).match(/v\d+(?:\.\d+)?/i);
    const sv = vc.short_version || (vm ? vm[0].toLowerCase() : toModel);
    milestones.push({
      eventType: "transition",
      time_kst: vc.time_kst,
      time_utc: vc.time_utc,
      from_model: vc.from_model || "",
      to_model: toModel,
      model_name: toModel,
      short_version: sv,
      desktopLabel: `${vc.label || `${sv} 전환`} · ${toModel} (${shortKst(vc.time_kst)})`,
      mobileLabel: `${vc.label || `${sv} 전환`} · ${shortKst(vc.time_kst)}`,
    });
  });

  return milestones;
}

export function compute24hVsHold(acc) {
  const s = acc?.summary || {};
  if (s.alpha_24h_pp !== undefined && s.alpha_24h_pp !== null) {
    return {
      stratRet: Number(s.return_24h_pct || 0),
      bmRet: Number(s.benchmark_24h_return_pct || 0),
      alphaPp: Number(s.alpha_24h_pp || 0),
      pnlDiff: Number(s.vs_hold_24h_pnl_krw || 0),
      refTimeKst: s.ref_24h_time_kst || "",
    };
  }
  const pts = acc?.series || [];
  const initCap = Number(acc?.meta?.initial_capital_krw || (isUsd(acc) ? 100_000 : 100_000_000));
  const eqNow = Number(s.total_equity_krw ?? initCap);
  const bmNow = Number(s.benchmark_equity_krw ?? initCap);
  if (!pts.length) {
    return { stratRet: 0, bmRet: 0, alphaPp: 0, pnlDiff: 0, refTimeKst: "" };
  }
  const anchorMs = parsePointTimeMs(pts[pts.length - 1]);
  let ref = pts[0];
  if (!Number.isNaN(anchorMs)) {
    const cutoffMs = anchorMs - 24 * 3600 * 1000;
    for (let i = 0; i < pts.length; i++) {
      const ms = parsePointTimeMs(pts[i]);
      if (!Number.isNaN(ms) && ms <= cutoffMs) {
        ref = pts[i];
      }
    }
  }
  const eqRef = Number(ref?.equity_krw ?? initCap);
  const bmRef = Number(ref?.benchmark_krw ?? initCap);
  const stratRet = eqRef > 0 ? ((eqNow / eqRef) - 1) * 100 : 0;
  const bmRet = bmRef > 0 ? ((bmNow / bmRef) - 1) * 100 : 0;
  const alphaPp = stratRet - bmRet;
  const pnlDiff = eqRef * (alphaPp / 100);
  return { stratRet, bmRet, alphaPp, pnlDiff, refTimeKst: ref?.time_kst || "" };
}

export function computePortfolioSplitClient() {
  const out = {};
  ["KRW", "USD"].forEach((quote) => {
    let accountCount = 0;
    let totInit = 0;
    let totEq = 0;
    let totBm = 0;
    let totInv = 0;
    let totCost = 0;
    let totEqRef24 = 0;
    let totEqNow24 = 0;
    let totBmProj24 = 0;

    state.assetOrder.forEach((aid) => {
      const acc = state.accounts[aid];
      if (!acc) return;
      const meta = acc.meta || {};
      if (String(meta.quote || "KRW").toUpperCase() !== quote) return;
      const s = acc.summary || {};
      const initV = Number(meta.initial_capital_krw || 0);
      const eqNow = s.total_equity_krw !== undefined && s.total_equity_krw !== null ? Number(s.total_equity_krw) : initV;
      const bmNow = s.benchmark_equity_krw !== undefined && s.benchmark_equity_krw !== null ? Number(s.benchmark_equity_krw) : initV;
      const invNow = Number(s.sol_value_krw || 0);
      const costVal = s.total_trading_cost_krw !== undefined && s.total_trading_cost_krw !== null
        ? Number(s.total_trading_cost_krw)
        : Number(s.cumulative_fees_krw || 0) + Number(s.cumulative_slippage_krw || 0);

      accountCount += 1;
      totInit += initV;
      totEq += eqNow;
      totBm += bmNow;
      totInv += invNow;
      totCost += costVal;

      const h24 = compute24hVsHold(acc);
      const eqRef = (1 + h24.stratRet / 100) > 1e-6 ? eqNow / (1 + h24.stratRet / 100) : eqNow;
      const bmProj = eqRef * (1 + h24.bmRet / 100);
      totEqRef24 += eqRef;
      totEqNow24 += eqNow;
      totBmProj24 += bmProj;
    });

    if (accountCount > 0) {
      const totRet = totInit > 0 ? ((totEq / totInit) - 1) * 100 : 0;
      const bmRet = totInit > 0 ? ((totBm / totInit) - 1) * 100 : 0;
      const r24 = totEqRef24 > 0 ? ((totEqNow24 / totEqRef24) - 1) * 100 : 0;
      const bm24 = totEqRef24 > 0 ? ((totBmProj24 / totEqRef24) - 1) * 100 : 0;
      out[quote] = {
        quote,
        account_count: accountCount,
        total_equity: totEq,
        total_return_pct: totRet,
        alpha_pp: totRet - bmRet,
        vs_hold_pnl: totEq - totBm,
        alpha_24h_pp: r24 - bm24,
        vs_hold_24h_pnl: totEqNow24 - totBmProj24,
        exposure_pct: totEq > 0 ? (totInv / totEq) * 100 : 0,
        cash_pct: totEq > 0 ? Math.max(0, 100 - (totInv / totEq) * 100) : 100,
        total_trading_cost: totCost,
      };
    }
  });
  return out;
}

export function resolveTradePost24h(trade, acc) {
  if (trade.post_24h && trade.post_24h.status) {
    return trade.post_24h;
  }
  const execP = Number(trade.exec_price || 0);
  const tMs = parsePointTimeMs({ time_utc: trade.time_utc, time_kst: trade.time_kst });
  const candles = acc?.candles_recent || [];
  if (Number.isNaN(tMs) || execP <= 0 || !candles.length) {
    return { status: "pending", label: "24H 대기" };
  }
  const targetMs = tMs + 24 * 3600 * 1000;
  const after = candles.find((c) => {
    const cMs = parsePointTimeMs(c);
    return !Number.isNaN(cMs) && cMs >= targetMs;
  });
  if (!after) {
    return { status: "pending", label: "24H 대기" };
  }
  const movePct = ((Number(after.close) / execP) - 1) * 100;
  const side = String(trade.side || "").toUpperCase();
  const edgePct = side === "SELL" ? -movePct : movePct;
  let verdict = "neutral";
  let label = side === "SELL" ? "적정 청산" : "보합 진입";
  if (edgePct >= 0.5) {
    verdict = "good";
    label = side === "SELL" ? "방어 성공" : "진입 적중";
  } else if (edgePct <= -0.5) {
    verdict = "miss";
    label = side === "SELL" ? "기회손실" : "역행 진입";
  }
  return {
    status: "evaluated",
    price_24h: Number(after.close),
    time_kst: after.time_kst,
    move_pct: movePct,
    edge_pct: edgePct,
    verdict,
    label,
  };
}

export function computeVersionPerformanceClient(acc) {
  const series = acc?.series || [];
  if (!series.length) return [];
  const trades = acc?.trades || [];
  const initCap = Number(acc?.meta?.initial_capital_krw || (isUsd(acc) ? 100_000 : 100_000_000));

  const segments = [];
  let curM = null;
  let curSeg = [];
  series.forEach((h) => {
    const m = String(h.model_name || "unknown").trim() || "unknown";
    if (curM === null || m === curM) {
      curM = m;
      curSeg.push(h);
    } else {
      segments.push([curM, curSeg]);
      curM = m;
      curSeg = [h];
    }
  });
  if (curM !== null && curSeg.length) segments.push([curM, curSeg]);

  const out = [];
  let baseEq = initCap > 0 ? initCap : Number(series[0].equity_krw || 1);
  let baseBm = initCap > 0 ? initCap : Number(series[0].benchmark_krw || 1);
  let prevEndMs = null;

  segments.forEach(([modelName, seg], idx) => {
    const endEq = Number(seg[seg.length - 1].equity_krw || baseEq);
    const endBm = Number(seg[seg.length - 1].benchmark_krw || baseBm);
    const retPct = baseEq > 0 ? ((endEq / baseEq) - 1) * 100 : 0;
    const bmRetPct = baseBm > 0 ? ((endBm / baseBm) - 1) * 100 : 0;
    let peakEq = baseEq;
    let mdd = 0;
    let peakBm = baseBm;
    let bhMdd = 0;
    let expSum = 0;
    seg.forEach((h) => {
      const eqI = Number(h.equity_krw || peakEq);
      const bmI = Number(h.benchmark_krw || peakBm);
      if (eqI > peakEq) peakEq = eqI;
      const dd = peakEq > 0 ? ((eqI / peakEq) - 1) * 100 : 0;
      if (dd < mdd) mdd = dd;
      if (bmI > peakBm) peakBm = bmI;
      const bdd = peakBm > 0 ? ((bmI / peakBm) - 1) * 100 : 0;
      if (bdd < bhMdd) bhMdd = bdd;
      expSum += Number(h.exposure_pct || 0);
    });
    const segEndMs = parsePointTimeMs(seg[seg.length - 1]);
    const isLast = idx === segments.length - 1;
    const segTrades = trades.filter((t) => {
      const tMs = parsePointTimeMs({ time_utc: t.time_utc, time_kst: t.time_kst });
      if (Number.isNaN(tMs)) return false;
      const afterPrev = prevEndMs === null || tMs > prevEndMs;
      const beforeEnd = isLast || Number.isNaN(segEndMs) || tMs <= segEndMs;
      return afterPrev && beforeEnd;
    });
    const closed = segTrades.filter((t) => t.realized_pnl_krw !== null && t.realized_pnl_krw !== undefined);
    const wins = closed.filter((t) => Number(t.realized_pnl_krw) > 0).length;
    const cost = segTrades.reduce((a, t) => a + Number(t.fee_krw || 0) + Number(t.slippage_krw || 0), 0);
    const match = modelName.match(/v\d+(?:\.\d+)?/i);
    out.push({
      version: match ? match[0].toLowerCase() : modelName,
      model_name: modelName,
      is_current: isLast,
      runs: seg.length,
      start_kst: seg[0].time_kst,
      end_kst: seg[seg.length - 1].time_kst,
      return_pct: retPct,
      benchmark_return_pct: bmRetPct,
      alpha_pp: retPct - bmRetPct,
      mdd_pct: mdd,
      bh_mdd_pct: bhMdd,
      avg_exposure_pct: expSum / Math.max(1, seg.length),
      trades_count: segTrades.length,
      closed_trades: closed.length,
      winning_trades: wins,
      win_rate_pct: closed.length ? (wins / closed.length) * 100 : null,
      total_cost_krw: cost,
      cost_pct: initCap > 0 ? (cost / initCap) * 100 : 0,
    });
    baseEq = endEq;
    baseBm = endBm;
    if (!Number.isNaN(segEndMs)) prevEndMs = segEndMs;
  });
  return out;
}

export function normalizePayload(raw) {
  if (raw && raw.schema_version === 2 && raw.accounts) {
    const rawOrder = raw.asset_order || Object.keys(raw.accounts);
    const krwIds = [];
    const usdIds = [];
    rawOrder.forEach((aid) => {
      const q = String(raw.accounts[aid]?.meta?.quote || "KRW").toUpperCase();
      if (q === "USD") usdIds.push(aid);
      else krwIds.push(aid);
    });
    const accounts = {};
    Object.entries(raw.accounts).forEach(([aid, acc]) => {
      const hasDetail = Boolean(acc && (Array.isArray(acc.series) || Array.isArray(acc.candles_recent) || Array.isArray(acc.briefings) || Array.isArray(acc.trades)));
      accounts[aid] = {
        ...acc,
        _detailLoaded: hasDetail,
        _detailVersion: hasDetail ? (raw.generated_at_utc || raw.generated_at_kst || "") : "",
      };
    });
    return {
      generated_at_kst: raw.generated_at_kst,
      generated_at_utc: raw.generated_at_utc || raw.generated_at_kst || "",
      detailPathTemplate: raw.detail_path_template || "data/accounts/{asset_id}.json",
      assetOrder: [...krwIds, ...usdIds],
      defaultAsset: raw.default_asset || "sol",
      accounts,
    };
  }
  const solMeta = {
    ...(raw.meta || {}),
    asset_id: "sol",
    name: "솔라나",
    short_name: "SOL",
    market_type: "crypto",
    market_label: "가상화폐 · Upbit",
    quote: "KRW",
    currency_symbol: "원",
    price_decimals: 0,
    qty_decimals: 4,
    market_open: true,
    market_status_label: "24시간 운영 중",
  };
  return {
    generated_at_kst: raw.generated_at_kst,
    generated_at_utc: raw.generated_at_utc || raw.generated_at_kst || "",
    detailPathTemplate: "data/accounts/{asset_id}.json",
    assetOrder: ["sol"],
    defaultAsset: "sol",
    accounts: {
      sol: {
        ...raw,
        meta: solMeta,
        _detailLoaded: true,
        _detailVersion: raw.generated_at_utc || raw.generated_at_kst || "",
      },
    },
  };
}
