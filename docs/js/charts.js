/* 1:1 Pixel-Accurate Responsive SVG Chart Engine (4 Modes + Optimized Hover) */

import {
  escapeHtml,
  fmtAxisMoney,
  fmtMoney,
  fmtPct,
  getAssetEmaMeta,
  getStrategyMilestones,
  getVersionChanges,
  isUsd,
  parsePointTimeMs,
  shortKst,
} from "./format.js";
import { $, currentAccount, state } from "./state.js";

function sliceByRange(arr) {
  if (state.range === "all" || !arr || arr.length <= 2) return arr;
  const hours = Number(state.range);
  if (Number.isNaN(hours) || hours <= 0) return arr;
  const lastMs = parsePointTimeMs(arr[arr.length - 1]);
  if (Number.isNaN(lastMs)) {
    return arr.length > hours ? arr.slice(-hours) : arr;
  }
  const cutoff = lastMs - hours * 3600 * 1000;
  const filtered = arr.filter((p) => {
    const ms = parsePointTimeMs(p);
    return Number.isNaN(ms) || ms >= cutoff;
  });
  const minPts = Math.min(arr.length, 6);
  return filtered.length >= minPts ? filtered : arr.slice(-minPts);
}

function buildVersionMarkersSvg(points, milestones, xFor, topY, bottomY, colorVersion, colorReset, fontStack, plotLeft = 16, plotRight = 680, isNarrow = false) {
  if (!milestones.length || !points.length) return "";
  let svg = "";
  const placed = [];

  milestones.forEach((m) => {
    const targetHour = String(m.time_kst || "").slice(0, 13);
    let idx = points.findIndex((p) => p.time_kst === m.time_kst);
    if (idx < 0 && targetHour) {
      idx = points.findIndex((p) => String(p.time_kst || "").slice(0, 13) === targetHour);
    }
    if (idx < 0) {
      const mMs = parsePointTimeMs(m);
      if (!Number.isNaN(mMs)) {
        const firstMs = parsePointTimeMs(points.find((p) => !String(p.time_kst || "").includes("시작") && !String(p.time_kst || "").includes("기준")));
        if (!Number.isNaN(firstMs) && mMs >= firstMs - 3600 * 1000) {
          idx = points.findIndex((p) => {
            const pMs = parsePointTimeMs(p);
            return !Number.isNaN(pMs) && pMs >= mMs;
          });
        }
      }
    }
    if (idx < 0) return;

    const cx = xFor(idx);
    let tier = 0;
    if (placed.some((prev) => prev.tier === 0 && Math.abs(prev.cx - cx) < 110)) {
      tier = 1;
    }
    if (placed.some((prev) => prev.tier === tier && Math.abs(prev.cx - cx) < 28)) return;
    placed.push({ cx, tier });

    const color = m.eventType === "reset" ? colorReset : colorVersion;
    const label = (isNarrow ? m.mobileLabel : m.desktopLabel) || m.label || "전략";
    const badgeW = Math.min(Math.max(66, label.length * 6.3 + 14), Math.max(120, plotRight - plotLeft));
    const bx = Math.max(plotLeft, Math.min(plotRight - badgeW, cx - badgeW / 2));
    const by = topY - 2 + tier * 21;

    svg += `
      <g class="version-marker">
        <line x1="${cx.toFixed(1)}" y1="${(by + 19).toFixed(1)}" x2="${cx.toFixed(1)}" y2="${bottomY.toFixed(1)}" stroke="${color}" stroke-width="1.6" stroke-dasharray="${m.eventType === "reset" ? "3 3" : "4 3"}" stroke-opacity="0.82" />
        <rect x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${badgeW.toFixed(1)}" height="18" rx="5" fill="${color}" />
        <text x="${(bx + badgeW / 2).toFixed(1)}" y="${(by + 12).toFixed(1)}" text-anchor="middle" fill="#ffffff" font-family="${fontStack}" font-weight="700" font-size="9.8">${escapeHtml(label)}</text>
      </g>
    `;
  });
  return svg;
}

function buildMarkerSvg(cx, cy, side, colorPos, colorNeg) {
  if (side === "BUY") {
    const pts = `${cx.toFixed(1)},${(cy - 7).toFixed(1)} ${(cx - 6).toFixed(1)},${(cy + 4).toFixed(1)} ${(cx + 6).toFixed(1)},${(cy + 4).toFixed(1)}`;
    return `<polygon points="${pts}" fill="${colorPos}" stroke="#ffffff" stroke-width="1.5" stroke-linejoin="round" />`;
  }
  const pts = `${cx.toFixed(1)},${(cy + 7).toFixed(1)} ${(cx - 6).toFixed(1)},${(cy - 4).toFixed(1)} ${(cx + 6).toFixed(1)},${(cy - 4).toFixed(1)}`;
  return `<polygon points="${pts}" fill="${colorNeg}" stroke="#ffffff" stroke-width="1.5" stroke-linejoin="round" />`;
}

function buildAxisPill(x, y, text, bgColor, svgW, minY, maxY, textColor = "#ffffff") {
  const w = Math.max(56, text.length * 6.6 + 12);
  const px = Math.min(svgW - w - 2, x);
  const py = Math.max(minY, Math.min(maxY, y));
  return `
    <g>
      <rect x="${px.toFixed(1)}" y="${(py - 10).toFixed(1)}" width="${w.toFixed(1)}" height="20" rx="5" fill="${bgColor}" />
      <text x="${(px + w / 2).toFixed(1)}" y="${(py + 3.5).toFixed(1)}" text-anchor="middle" fill="${textColor}" font-family="Paperlogy, sans-serif" font-weight="700" font-size="10.5">${escapeHtml(text)}</text>
    </g>
  `;
}

function bindChartHover(svgW, points, xFor, yForPoint, tooltipHtmlFn) {
  const capture = $("hover-capture");
  const vline = $("hover-vline");
  const hline = $("hover-hline");
  const dot = $("hover-dot");
  const tooltip = $("chart-tooltip");
  const stage = $("chart-stage");
  const svg = $("main-chart-svg");
  if (!capture || !points.length || !svg || !stage || !tooltip) return;

  let svgRect = null;
  let stageRect = null;
  let lastIdx = -1;
  let rafId = 0;
  let pendingClientX = 0;

  const refreshRects = () => {
    svgRect = svg.getBoundingClientRect();
    stageRect = stage.getBoundingClientRect();
  };

  const renderAtClientX = (clientX) => {
    if (!svgRect || !svgRect.width || !stageRect) refreshRects();
    const relX = ((clientX - svgRect.left) / svgRect.width) * svgW;
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < points.length; i++) {
      const d = Math.abs(xFor(i) - relX);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    if (bestIdx === lastIdx) return;
    lastIdx = bestIdx;

    const p = points[bestIdx];
    const cx = xFor(bestIdx);
    const cy = yForPoint(p);

    vline.setAttribute("x1", cx.toFixed(1));
    vline.setAttribute("x2", cx.toFixed(1));
    vline.setAttribute("visibility", "visible");
    if (hline) {
      hline.setAttribute("y1", cy.toFixed(1));
      hline.setAttribute("y2", cy.toFixed(1));
      hline.setAttribute("visibility", "visible");
    }
    dot.setAttribute("cx", cx.toFixed(1));
    dot.setAttribute("cy", cy.toFixed(1));
    dot.setAttribute("visibility", "visible");

    tooltip.innerHTML = tooltipHtmlFn(p);
    tooltip.classList.remove("hidden");

    const px = (cx / svgW) * stageRect.width;
    const tipW = tooltip.offsetWidth || 215;
    const leftPos = px + 16 + tipW > stageRect.width - 80 ? Math.max(10, px - tipW - 16) : px + 16;
    tooltip.style.left = `${leftPos}px`;
    tooltip.style.top = "12px";
  };

  const onEnter = () => {
    refreshRects();
    lastIdx = -1;
  };

  const onMove = (evt) => {
    pendingClientX = evt.clientX;
    if (rafId) return;
    rafId = requestAnimationFrame(() => {
      rafId = 0;
      renderAtClientX(pendingClientX);
    });
  };

  const onLeave = () => {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    lastIdx = -1;
    svgRect = null;
    stageRect = null;
    vline.setAttribute("visibility", "hidden");
    if (hline) hline.setAttribute("visibility", "hidden");
    dot.setAttribute("visibility", "hidden");
    tooltip.classList.add("hidden");
  };

  capture.addEventListener("pointerenter", onEnter);
  capture.addEventListener("pointermove", onMove);
  capture.addEventListener("pointerleave", onLeave);
}

function renderPriceChart(ctx) {
  const {
    acc, svg, legendEl, W, H, isNarrow, pad, plotW, fontStack, xTickCount,
    colorStrategy, colorMint, colorBenchmark, colorVwap, colorReset, colorVersion,
    colorPos, colorNeg, colorGrid, colorMuted, colorInk,
    milestones, resetMilestone, currentModel, milestoneLegendHtml,
  } = ctx;

  const candlesAll = acc.candles_recent || [];
  const candles = sliceByRange(candlesAll);
  const hasV4Ema = candles.some((c) => c.ema_fast !== undefined && c.ema_mid !== undefined);
  const emaMeta = getAssetEmaMeta(acc);
  const fastLbl = hasV4Ema ? `EMA ${emaMeta.fastBars}` : "EMA 5";
  const midLbl = hasV4Ema ? `EMA ${emaMeta.midBars}` : "EMA 13";
  const macroLbl = hasV4Ema && emaMeta.macroBars ? `EMA ${emaMeta.macroBars}` : null;

  legendEl.innerHTML = `
    <span class="legend-item"><span class="legend-swatch" style="background:${colorStrategy}"></span>${fastLbl}</span>
    <span class="legend-item"><span class="legend-swatch" style="background:${colorBenchmark}"></span>${midLbl}</span>
    ${macroLbl ? `<span class="legend-item"><span class="legend-swatch ema-macro"></span>${macroLbl}</span>` : ""}
    <span class="legend-item"><span class="legend-swatch" style="background:${colorVwap}"></span>12h VWAP</span>
    ${state.overlays.regime ? `<span class="legend-item"><span class="legend-swatch regime-trend"></span>추세</span><span class="legend-item"><span class="legend-swatch regime-defense"></span>방어</span>` : ""}
    <span class="legend-item"><span class="legend-tri up"></span>매수</span>
    <span class="legend-item"><span class="legend-tri down"></span>매도</span>
    ${milestoneLegendHtml}
  `;

  if (candles.length < 2) {
    svg.innerHTML = `<text x="${W / 2}" y="${H / 2}" text-anchor="middle" fill="${colorMuted}" font-family="${fontStack}" font-size="13">누적 시세 캔들을 수집하는 중입니다.</text>`;
    return;
  }

  const sidesByHour = new Map();
  const modelByHour = new Map();
  (acc.series || []).forEach((p) => {
    const key = String(p.time_kst || "").slice(0, 13);
    if (p.model_name && key) modelByHour.set(key, p.model_name);
    if ((p.executed_sides || []).length) {
      const cur = sidesByHour.get(key) || [];
      sidesByHour.set(key, Array.from(new Set([...cur, ...p.executed_sides])));
    }
  });

  const resetMs = resetMilestone ? parsePointTimeMs(resetMilestone) : NaN;
  const pts = candles.map((c) => {
    const key = String(c.time_kst || "").slice(0, 13);
    const cMs = parsePointTimeMs(c);
    const fallbackModel = !Number.isNaN(resetMs) && !Number.isNaN(cMs) && cMs >= resetMs - 3600 * 1000 ? currentModel : "";
    return {
      ...c,
      open: Number(c.open),
      high: Number(c.high),
      low: Number(c.low),
      close: Number(c.close),
      efast: c.ema_fast !== undefined ? Number(c.ema_fast) : (c.ema5 !== undefined ? Number(c.ema5) : null),
      emid: c.ema_mid !== undefined ? Number(c.ema_mid) : (c.ema13 !== undefined ? Number(c.ema13) : null),
      emacro: c.ema_macro !== undefined ? Number(c.ema_macro) : null,
      model_name: modelByHour.get(key) || fallbackModel,
      executed_sides: sidesByHour.get(key) || [],
    };
  });

  const totalH = H - pad.top - pad.bottom;
  const subGap = 16;
  const subH = Math.max(66, Math.round(totalH * 0.25));
  const mainH = Math.max(130, totalH - subH - subGap);
  const mainBottom = pad.top + mainH;
  const subTop = mainBottom + subGap;
  const subBottom = subTop + subH;

  const s = acc.summary || {};
  const vals = [];
  pts.forEach((p) => {
    vals.push(p.high, p.low);
    if (state.overlays.ema && p.efast) vals.push(p.efast);
    if (state.overlays.ema && p.emid) vals.push(p.emid);
    if (state.overlays.ema && p.emacro) vals.push(p.emacro);
    if (state.overlays.vwap && p.vwap12) vals.push(Number(p.vwap12));
    if (state.overlays.bb && p.bb_upper) vals.push(Number(p.bb_upper));
    if (state.overlays.bb && p.bb_lower) vals.push(Number(p.bb_lower));
  });
  if (state.overlays.sltp && s.stop_loss_price_krw) vals.push(Number(s.stop_loss_price_krw));
  if (state.overlays.sltp && s.take_profit_price_krw) vals.push(Number(s.take_profit_price_krw));

  let minV = Math.min(...vals);
  let maxV = Math.max(...vals);
  const span = Math.max((maxV - minV) * 0.10, minV * 0.006);
  minV -= span;
  maxV += span;

  const step = plotW / Math.max(1, pts.length);
  const xFor = (i) => pad.left + (i + 0.5) * step;
  const yFor = (v) => pad.top + (1 - (v - minV) / (maxV - minV)) * mainH;
  const candleW = step < 2.4 ? Math.max(0.9, step * 0.76) : Math.max(1.8, Math.min(10, step * 0.64));
  const wickW = step < 2.2 ? 0.85 : 1.2;

  let regimeSvg = "";
  if (state.overlays.regime && pts.some((p) => p.regime)) {
    let runStart = 0;
    for (let i = 1; i <= pts.length; i++) {
      const prevReg = pts[runStart].regime || "meanrev";
      const curReg = i < pts.length ? pts[i].regime || "meanrev" : null;
      if (curReg !== prevReg) {
        if (prevReg === "trend" || prevReg === "defense") {
          const x0 = pad.left + runStart * step;
          const bw = (i - runStart) * step;
          const fill = prevReg === "trend" ? "hsla(163, 82%, 40%, 0.085)" : "hsla(215, 38%, 28%, 0.095)";
          regimeSvg += `<rect x="${x0.toFixed(1)}" y="${pad.top}" width="${bw.toFixed(1)}" height="${mainH.toFixed(1)}" fill="${fill}" />`;
        }
        runStart = i;
      }
    }
  }

  let gridSvg = "";
  for (let t = 0; t <= 4; t++) {
    const v = minV + ((maxV - minV) * t) / 4;
    const y = yFor(v);
    gridSvg += `<line x1="${pad.left}" y1="${y.toFixed(1)}" x2="${W - pad.right}" y2="${y.toFixed(1)}" stroke="${colorGrid}" stroke-width="1" />`;
    gridSvg += `<text x="${(W - pad.right + 8).toFixed(1)}" y="${(y + 3.5).toFixed(1)}" text-anchor="start" fill="${colorMuted}" font-family="${fontStack}" font-weight="500" font-size="10.5">${fmtAxisMoney(v, acc)}</text>`;
  }

  let bbSvg = "";
  if (state.overlays.bb && pts.some((p) => p.bb_upper && p.bb_lower)) {
    const valid = pts.map((p, i) => (p.bb_upper && p.bb_lower ? { i, u: Number(p.bb_upper), l: Number(p.bb_lower) } : null)).filter(Boolean);
    if (valid.length >= 2) {
      const upperPath = valid.map((v, k) => `${k === 0 ? "M" : "L"}${xFor(v.i).toFixed(1)},${yFor(v.u).toFixed(1)}`).join(" ");
      const lowerRev = [...valid].reverse().map((v) => `L${xFor(v.i).toFixed(1)},${yFor(v.l).toFixed(1)}`).join(" ");
      const lowerLine = valid.map((v, k) => `${k === 0 ? "M" : "L"}${xFor(v.i).toFixed(1)},${yFor(v.l).toFixed(1)}`).join(" ");
      bbSvg = `
        <path d="${upperPath} ${lowerRev} Z" fill="${colorStrategy}" fill-opacity="0.06" />
        <path d="${upperPath}" fill="none" stroke="${colorStrategy}" stroke-opacity="0.28" stroke-width="1" stroke-dasharray="3 3" />
        <path d="${lowerLine}" fill="none" stroke="${colorStrategy}" stroke-opacity="0.28" stroke-width="1" stroke-dasharray="3 3" />
      `;
    }
  }

  let candlesSvg = "";
  pts.forEach((p, i) => {
    const cx = xFor(i);
    const isUp = p.close >= p.open;
    const cColor = isUp ? colorPos : colorNeg;
    const yHigh = yFor(p.high);
    const yLow = yFor(p.low);
    const yOpen = yFor(p.open);
    const yClose = yFor(p.close);
    const bodyTop = Math.min(yOpen, yClose);
    const bodyH = Math.max(1.5, Math.abs(yClose - yOpen));
    candlesSvg += `<line x1="${cx.toFixed(1)}" y1="${yHigh.toFixed(1)}" x2="${cx.toFixed(1)}" y2="${yLow.toFixed(1)}" stroke="${cColor}" stroke-width="${wickW}" />`;
    candlesSvg += `<rect x="${(cx - candleW / 2).toFixed(1)}" y="${bodyTop.toFixed(1)}" width="${candleW.toFixed(1)}" height="${bodyH.toFixed(1)}" rx="0.8" fill="${cColor}" fill-opacity="${isUp ? "0.9" : "0.85"}" />`;
  });

  let overlaysSvg = "";
  if (state.overlays.ema) {
    const eMacro = pts.map((p, i) => (p.emacro ? `${xFor(i).toFixed(1)},${yFor(p.emacro).toFixed(1)}` : null)).filter(Boolean);
    const eMid = pts.map((p, i) => (p.emid ? `${xFor(i).toFixed(1)},${yFor(p.emid).toFixed(1)}` : null)).filter(Boolean);
    const eFast = pts.map((p, i) => (p.efast ? `${xFor(i).toFixed(1)},${yFor(p.efast).toFixed(1)}` : null)).filter(Boolean);
    if (eMacro.length >= 2) overlaysSvg += `<path d="M${eMacro.join(" L")}" fill="none" stroke="${colorMuted}" stroke-opacity="0.78" stroke-width="1.4" stroke-dasharray="4 3" stroke-linejoin="round" />`;
    if (eMid.length >= 2) overlaysSvg += `<path d="M${eMid.join(" L")}" fill="none" stroke="${colorBenchmark}" stroke-width="1.7" stroke-linejoin="round" />`;
    if (eFast.length >= 2) overlaysSvg += `<path d="M${eFast.join(" L")}" fill="none" stroke="${colorStrategy}" stroke-width="1.6" stroke-linejoin="round" />`;
  }
  if (state.overlays.vwap) {
    const vw = pts.map((p, i) => (p.vwap12 ? `${xFor(i).toFixed(1)},${yFor(Number(p.vwap12)).toFixed(1)}` : null)).filter(Boolean);
    if (vw.length >= 2) overlaysSvg += `<path d="M${vw.join(" L")}" fill="none" stroke="${colorVwap}" stroke-width="1.5" stroke-dasharray="4 2.5" />`;
  }

  let guidesSvg = "";
  const axisPills = [];
  if (state.overlays.sltp && s.take_profit_price_krw) {
    const yTp = yFor(Number(s.take_profit_price_krw));
    guidesSvg += `<line x1="${pad.left}" y1="${yTp.toFixed(1)}" x2="${W - pad.right}" y2="${yTp.toFixed(1)}" stroke="${colorPos}" stroke-width="1.3" stroke-dasharray="4 3" />`;
    axisPills.push({ y: yTp, text: `TP ${fmtAxisMoney(s.take_profit_price_krw, acc)}`, color: colorPos });
  }
  const spotVal = Number(acc.market.spot_price || pts[pts.length - 1].close);
  axisPills.push({ y: yFor(spotVal), text: fmtAxisMoney(spotVal, acc), color: colorStrategy });
  if (state.overlays.sltp && s.stop_loss_price_krw) {
    const ySl = yFor(Number(s.stop_loss_price_krw));
    guidesSvg += `<line x1="${pad.left}" y1="${ySl.toFixed(1)}" x2="${W - pad.right}" y2="${ySl.toFixed(1)}" stroke="${colorNeg}" stroke-width="1.3" stroke-dasharray="4 3" />`;
    axisPills.push({ y: ySl, text: `SL ${fmtAxisMoney(s.stop_loss_price_krw, acc)}`, color: colorNeg });
  }
  axisPills.sort((a, b) => a.y - b.y);
  for (let i = 1; i < axisPills.length; i++) {
    if (axisPills[i].y - axisPills[i - 1].y < 21) axisPills[i].y = axisPills[i - 1].y + 21;
  }
  const pillsSvg = axisPills
    .map((p) => buildAxisPill(W - pad.right + 4, p.y, p.text, p.color, W, pad.top + 10, mainBottom - 10))
    .join("");

  let markersSvg = "";
  pts.forEach((p, i) => {
    if (p.executed_sides.includes("BUY")) markersSvg += buildMarkerSvg(xFor(i), yFor(p.low) + 9, "BUY", colorPos, colorNeg);
    if (p.executed_sides.includes("SELL")) markersSvg += buildMarkerSvg(xFor(i), yFor(p.high) - 9, "SELL", colorPos, colorNeg);
  });

  let subSvg = `<line x1="${pad.left}" y1="${subTop.toFixed(1)}" x2="${W - pad.right}" y2="${subTop.toFixed(1)}" stroke="${colorGrid}" stroke-width="1" />`;
  subSvg += `<text x="${pad.left + 4}" y="${(subTop + 11).toFixed(1)}" fill="${colorMuted}" font-family="${fontStack}" font-weight="700" font-size="9.5">RSI(14) · Fast MACD</text>`;
  const yRsi = (r) => subTop + (1 - Math.max(0, Math.min(100, r)) / 100) * subH;
  const y70 = yRsi(70);
  const y30 = yRsi(30);
  subSvg += `<rect x="${pad.left}" y="${y70.toFixed(1)}" width="${plotW}" height="${(y30 - y70).toFixed(1)}" fill="${colorStrategy}" fill-opacity="0.045" />`;
  subSvg += `<line x1="${pad.left}" y1="${y70.toFixed(1)}" x2="${W - pad.right}" y2="${y70.toFixed(1)}" stroke="${colorGrid}" stroke-dasharray="2 3" />`;
  subSvg += `<line x1="${pad.left}" y1="${y30.toFixed(1)}" x2="${W - pad.right}" y2="${y30.toFixed(1)}" stroke="${colorGrid}" stroke-dasharray="2 3" />`;
  subSvg += `<text x="${(W - pad.right + 8).toFixed(1)}" y="${(y70 + 3).toFixed(1)}" fill="${colorMuted}" font-family="${fontStack}" font-size="9.5">70</text>`;
  subSvg += `<text x="${(W - pad.right + 8).toFixed(1)}" y="${(y30 + 3).toFixed(1)}" fill="${colorMuted}" font-family="${fontStack}" font-size="9.5">30</text>`;

  const macdVals = pts.map((p) => Number(p.macd_hist || 0));
  const maxMacd = Math.max(1e-6, ...macdVals.map((v) => Math.abs(v)));
  const subMidY = subTop + subH / 2;
  pts.forEach((p, i) => {
    if (p.macd_hist === undefined) return;
    const m = Number(p.macd_hist);
    const hBar = (Math.abs(m) / maxMacd) * (subH * 0.42);
    const yBar = m >= 0 ? subMidY - hBar : subMidY;
    const barColor = m >= 0 ? colorPos : colorNeg;
    subSvg += `<rect x="${(xFor(i) - candleW / 2).toFixed(1)}" y="${yBar.toFixed(1)}" width="${candleW.toFixed(1)}" height="${Math.max(1, hBar).toFixed(1)}" fill="${barColor}" fill-opacity="0.32" />`;
  });

  const rsiPts = pts.map((p, i) => (p.rsi14 !== undefined ? `${xFor(i).toFixed(1)},${yRsi(Number(p.rsi14)).toFixed(1)}` : null)).filter(Boolean);
  if (rsiPts.length >= 2) {
    subSvg += `<path d="M${rsiPts.join(" L")}" fill="none" stroke="${colorMint}" stroke-width="1.6" stroke-linejoin="round" />`;
  }

  const versionSvg = buildVersionMarkersSvg(pts, milestones, xFor, pad.top, subBottom, colorVersion, colorReset, fontStack, pad.left, W - pad.right, isNarrow);

  let xAxisSvg = "";
  const ticks = Math.min(xTickCount, pts.length);
  for (let k = 0; k < ticks; k++) {
    const idx = Math.round((k * (pts.length - 1)) / Math.max(1, ticks - 1));
    const anchor = k === 0 ? "start" : k === ticks - 1 ? "end" : "middle";
    xAxisSvg += `<text x="${xFor(idx).toFixed(1)}" y="${H - 8}" text-anchor="${anchor}" fill="${colorMuted}" font-family="${fontStack}" font-weight="500" font-size="10.5">${shortKst(pts[idx].time_kst)}</text>`;
  }

  svg.innerHTML = `
    ${regimeSvg}
    ${gridSvg}
    ${bbSvg}
    ${candlesSvg}
    ${overlaysSvg}
    ${guidesSvg}
    ${subSvg}
    ${versionSvg}
    ${markersSvg}
    ${pillsSvg}
    ${xAxisSvg}
    <line id="hover-vline" x1="0" y1="${pad.top}" x2="0" y2="${subBottom}" stroke="${colorInk}" stroke-opacity="0.28" stroke-width="1" stroke-dasharray="3 3" visibility="hidden" />
    <line id="hover-hline" x1="${pad.left}" y1="0" x2="${W - pad.right}" y2="0" stroke="${colorInk}" stroke-opacity="0.18" stroke-width="1" stroke-dasharray="3 3" visibility="hidden" />
    <circle id="hover-dot" cx="0" cy="0" r="4.5" fill="${colorStrategy}" stroke="#ffffff" stroke-width="2" visibility="hidden" />
    <rect id="hover-capture" x="${pad.left}" y="${pad.top}" width="${plotW}" height="${subBottom - pad.top}" fill="transparent" />
  `;

  const regimeKrMap = { trend: "추세 추종", meanrev: "평균회귀", defense: "하락 방어" };
  bindChartHover(W, pts, xFor, (p) => yFor(p.close), (p) => `
    <div class="tt-time">${escapeHtml(p.time_kst)}</div>
    <div class="tt-row"><span>시 / 고 / 저</span><span class="num-display">${fmtAxisMoney(p.open, acc)} / ${fmtAxisMoney(p.high, acc)} / ${fmtAxisMoney(p.low, acc)}</span></div>
    <div class="tt-row"><span>종가</span><strong class="num-display">${fmtMoney(p.close, acc)}</strong></div>
    ${p.regime ? `<div class="tt-row"><span>차트 국면</span><strong>${regimeKrMap[p.regime] || p.regime}</strong></div>` : ""}
    ${p.efast && p.emid ? `<div class="tt-row"><span>${fastLbl} / ${midLbl}</span><span class="num-display">${fmtAxisMoney(p.efast, acc)} / ${fmtAxisMoney(p.emid, acc)}</span></div>` : ""}
    ${p.emacro && macroLbl ? `<div class="tt-row"><span>${macroLbl}</span><span class="num-display">${fmtMoney(p.emacro, acc)}</span></div>` : ""}
    ${p.vwap12 ? `<div class="tt-row"><span>12h VWAP</span><span class="num-display">${fmtMoney(p.vwap12, acc)}</span></div>` : ""}
    ${p.rsi14 !== undefined ? `<div class="tt-row"><span>RSI / MACD</span><span class="num-display">${Number(p.rsi14).toFixed(1)} / ${Number(p.macd_hist || 0).toFixed(1)}</span></div>` : ""}
    ${p.model_name ? `<div class="tt-row"><span>전략 엔진</span><span class="num-display">${escapeHtml(p.model_name)}</span></div>` : ""}
    ${p.executed_sides.length ? `<div class="tt-row"><span>체결</span><strong class="num-display">${p.executed_sides.join(", ")}</strong></div>` : ""}
  `);
}

function renderEquityChart(ctx) {
  const {
    acc, svg, legendEl, W, H, isNarrow, pad, plotW, plotH, pillMinY, pillMaxY,
    fontStack, xTickCount, colorStrategy, colorBenchmark, colorReset, colorVersion,
    colorPos, colorNeg, colorGrid, colorMuted, colorInk, milestones, milestoneLegendHtml,
  } = ctx;

  legendEl.innerHTML = `
    <span class="legend-item"><span class="legend-swatch" style="background:${colorStrategy}"></span>퀀트 단타 평가자산</span>
    <span class="legend-item"><span class="legend-swatch dashed"></span>단순 보유 (B&amp;H)</span>
    <span class="legend-item"><span class="legend-tri up"></span>매수</span>
    <span class="legend-item"><span class="legend-tri down"></span>매도</span>
    ${milestoneLegendHtml}
  `;

  const pts = sliceByRange(acc.series || []);
  if (!pts.length) {
    svg.innerHTML = `<text x="${W / 2}" y="${H / 2}" text-anchor="middle" fill="${colorMuted}" font-family="${fontStack}" font-size="13">누적 데이터가 아직 없습니다.</text>`;
    return;
  }

  const initCap = Number(acc.meta?.initial_capital_krw || (isUsd(acc) ? 100_000 : 100_000_000));
  const chartPts =
    pts.length === 1
      ? [
          {
            time_kst: "시뮬레이션 시작",
            equity_krw: initCap,
            benchmark_krw: initCap,
            return_pct: 0,
            benchmark_return_pct: 0,
            spot_price: pts[0].spot_price,
            model_name: pts[0].model_name,
            executed_sides: [],
          },
          pts[0],
        ]
      : pts;

  const vals = chartPts.flatMap((p) => [Number(p.equity_krw), Number(p.benchmark_krw), initCap]);
  let minV = Math.min(...vals);
  let maxV = Math.max(...vals);
  const rawSpan = maxV - minV;
  const minPad = Math.max(isUsd(acc) ? 500 : 500_000, initCap * 0.005);
  const margin = rawSpan < minPad / 2 ? minPad : rawSpan * 0.18;
  minV -= margin;
  maxV += margin;

  const xFor = (i) => pad.left + (i / Math.max(1, chartPts.length - 1)) * plotW;
  const yFor = (v) => pad.top + (1 - (v - minV) / (maxV - minV)) * plotH;

  const eqLine = chartPts.map((p, i) => `${i === 0 ? "M" : "L"}${xFor(i).toFixed(1)},${yFor(p.equity_krw).toFixed(1)}`).join(" ");
  const bmLine = chartPts.map((p, i) => `${i === 0 ? "M" : "L"}${xFor(i).toFixed(1)},${yFor(p.benchmark_krw).toFixed(1)}`).join(" ");
  const areaPath = `${eqLine} L${xFor(chartPts.length - 1).toFixed(1)},${(pad.top + plotH).toFixed(1)} L${pad.left},${(pad.top + plotH).toFixed(1)} Z`;

  let gridSvg = "";
  for (let t = 0; t <= 4; t++) {
    const v = minV + ((maxV - minV) * t) / 4;
    const y = yFor(v);
    gridSvg += `<line x1="${pad.left}" y1="${y.toFixed(1)}" x2="${W - pad.right}" y2="${y.toFixed(1)}" stroke="${colorGrid}" stroke-width="1" />`;
    gridSvg += `<text x="${(W - pad.right + 8).toFixed(1)}" y="${(y + 3.5).toFixed(1)}" text-anchor="start" fill="${colorMuted}" font-family="${fontStack}" font-weight="500" font-size="11">${fmtAxisMoney(v, acc, true)}</text>`;
  }

  const yInit = yFor(initCap);
  gridSvg += `<line x1="${pad.left}" y1="${yInit.toFixed(1)}" x2="${W - pad.right}" y2="${yInit.toFixed(1)}" stroke="${colorMuted}" stroke-opacity="0.45" stroke-width="1" stroke-dasharray="2 3" />`;

  let xAxisSvg = "";
  const ticks = Math.min(xTickCount, chartPts.length);
  for (let k = 0; k < ticks; k++) {
    const idx = Math.round((k * (chartPts.length - 1)) / Math.max(1, ticks - 1));
    const label = chartPts[idx].time_kst.includes("시작") ? "시작" : shortKst(chartPts[idx].time_kst);
    const anchor = k === 0 ? "start" : k === ticks - 1 ? "end" : "middle";
    xAxisSvg += `<text x="${xFor(idx).toFixed(1)}" y="${H - 8}" text-anchor="${anchor}" fill="${colorMuted}" font-family="${fontStack}" font-weight="500" font-size="11">${escapeHtml(label)}</text>`;
  }

  const versionSvg = buildVersionMarkersSvg(chartPts, milestones, xFor, pad.top, pad.top + plotH, colorVersion, colorReset, fontStack, pad.left, W - pad.right, isNarrow);

  let markersSvg = "";
  chartPts.forEach((p, i) => {
    const sides = p.executed_sides || [];
    if (sides.includes("BUY")) markersSvg += buildMarkerSvg(xFor(i), yFor(p.equity_krw), "BUY", colorPos, colorNeg);
    if (sides.includes("SELL")) markersSvg += buildMarkerSvg(xFor(i), yFor(p.equity_krw), "SELL", colorPos, colorNeg);
  });

  const lastPt = chartPts[chartPts.length - 1];
  const endPill = buildAxisPill(W - pad.right + 4, yFor(lastPt.equity_krw), fmtAxisMoney(lastPt.equity_krw, acc, true), colorStrategy, W, pillMinY, pillMaxY);

  svg.innerHTML = `
    <defs>
      <linearGradient id="eqFill" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="${colorStrategy}" stop-opacity="0.18" />
        <stop offset="100%" stop-color="${colorStrategy}" stop-opacity="0.01" />
      </linearGradient>
    </defs>
    ${gridSvg}
    ${xAxisSvg}
    <path d="${areaPath}" fill="url(#eqFill)" />
    <path d="${bmLine}" fill="none" stroke="${colorBenchmark}" stroke-width="2" stroke-dasharray="5 4" stroke-linejoin="round" />
    <path d="${eqLine}" fill="none" stroke="${colorStrategy}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round" />
    ${versionSvg}
    ${markersSvg}
    ${endPill}
    <line id="hover-vline" x1="0" y1="${pad.top}" x2="0" y2="${pad.top + plotH}" stroke="${colorInk}" stroke-opacity="0.28" stroke-width="1" stroke-dasharray="3 3" visibility="hidden" />
    <line id="hover-hline" x1="${pad.left}" y1="0" x2="${W - pad.right}" y2="0" stroke="${colorInk}" stroke-opacity="0.18" stroke-width="1" stroke-dasharray="3 3" visibility="hidden" />
    <circle id="hover-dot" cx="0" cy="0" r="5" fill="${colorStrategy}" stroke="#ffffff" stroke-width="2.2" visibility="hidden" />
    <rect id="hover-capture" x="${pad.left}" y="${pad.top}" width="${plotW}" height="${plotH}" fill="transparent" />
  `;

  bindChartHover(W, chartPts, xFor, (p) => yFor(p.equity_krw), (p) => `
    <div class="tt-time">${escapeHtml(p.time_kst)}</div>
    <div class="tt-row"><span>전략 자산</span><strong class="num-display">${fmtMoney(p.equity_krw, acc)} (${fmtPct(p.return_pct)})</strong></div>
    <div class="tt-row"><span>단순 보유</span><span class="num-display">${fmtMoney(p.benchmark_krw, acc)} (${fmtPct(p.benchmark_return_pct)})</span></div>
    <div class="tt-row"><span>기준 시세</span><span class="num-display">${fmtMoney(p.spot_price, acc)}</span></div>
    ${p.model_name ? `<div class="tt-row"><span>전략 엔진</span><span class="num-display">${escapeHtml(p.model_name)}</span></div>` : ""}
  `);
}

function renderSignalChart(ctx) {
  const {
    acc, svg, legendEl, W, H, isNarrow, pad, plotW, plotH, pillMinY, pillMaxY,
    fontStack, xTickCount, colorStrategy, colorMint, colorReset, colorVersion,
    colorPos, colorNeg, colorGrid, colorMuted, colorInk, milestones, currentModel, milestoneLegendHtml,
  } = ctx;

  legendEl.innerHTML = `
    <span class="legend-item"><span class="legend-swatch" style="background:${colorStrategy}"></span>단기 퀀트 점수</span>
    <span class="legend-item"><span class="legend-swatch" style="background:${colorMint}"></span>RSI (14)</span>
    <span class="legend-item"><span class="legend-tri up"></span>매수 (+24±세션)</span>
    <span class="legend-item"><span class="legend-tri down"></span>매도 (-22±세션)</span>
    ${milestoneLegendHtml}
  `;

  const rawSignalSrc = (acc.series || []).length
    ? acc.series.map((p) => ({
        time_kst: p.time_kst,
        time_utc: p.time_utc,
        score: Number(p.quant_score ?? 0),
        rsi: Number(p.rsi14 ?? 50),
        action: p.action || "HOLD",
        model_name: p.model_name || currentModel,
        executed_sides: p.executed_sides || [],
      }))
    : [...(acc.briefings || [])].reverse().map((b) => ({
        time_kst: b.time_kst,
        time_utc: b.time_utc,
        score: Number(b.indicators?.quant_score ?? 0),
        rsi: Number(b.indicators?.rsi14 ?? 50),
        action: b.decision?.action || "HOLD",
        model_name: b.decision?.model_name || currentModel,
        executed_sides: b.executed_sides || [],
      }));
  const slicedSig = sliceByRange(rawSignalSrc);

  if (!slicedSig.length) {
    svg.innerHTML = `<text x="${W / 2}" y="${H / 2}" text-anchor="middle" fill="${colorMuted}" font-family="${fontStack}" font-size="13">누적 시그널 데이터가 아직 없습니다.</text>`;
    return;
  }

  const sigPts = slicedSig.length === 1
    ? [{ ...slicedSig[0], time_kst: "리셋 기준", executed_sides: [] }, slicedSig[0]]
    : slicedSig;

  const xFor = (i) => pad.left + (i / Math.max(1, sigPts.length - 1)) * plotW;
  const yScore = (v) => pad.top + (1 - (v + 100) / 200) * plotH;
  const yRsi = (r) => yScore((r - 50) * 2);

  const buyZoneY = yScore(24);
  const sellZoneY = yScore(-22);
  const zeroY = yScore(0);

  let gridSvg = `
    <rect x="${pad.left}" y="${pad.top}" width="${plotW}" height="${Math.max(0, buyZoneY - pad.top).toFixed(1)}" fill="${colorPos}" fill-opacity="0.06" />
    <rect x="${pad.left}" y="${sellZoneY.toFixed(1)}" width="${plotW}" height="${Math.max(0, pad.top + plotH - sellZoneY).toFixed(1)}" fill="${colorNeg}" fill-opacity="0.06" />
  `;
  [-100, -50, 0, 50, 100].forEach((val) => {
    const y = yScore(val);
    gridSvg += `<line x1="${pad.left}" y1="${y.toFixed(1)}" x2="${W - pad.right}" y2="${y.toFixed(1)}" stroke="${colorGrid}" stroke-width="${val === 0 ? 1.2 : 1}" />`;
    gridSvg += `<text x="${(W - pad.right + 8).toFixed(1)}" y="${(y + 3.5).toFixed(1)}" text-anchor="start" fill="${colorMuted}" font-family="${fontStack}" font-weight="500" font-size="11">${val > 0 ? `+${val}` : val}</text>`;
  });

  gridSvg += `<line x1="${pad.left}" y1="${buyZoneY.toFixed(1)}" x2="${W - pad.right}" y2="${buyZoneY.toFixed(1)}" stroke="${colorPos}" stroke-opacity="0.55" stroke-width="1.2" stroke-dasharray="4 3" />`;
  gridSvg += `<line x1="${pad.left}" y1="${sellZoneY.toFixed(1)}" x2="${W - pad.right}" y2="${sellZoneY.toFixed(1)}" stroke="${colorNeg}" stroke-opacity="0.55" stroke-width="1.2" stroke-dasharray="4 3" />`;

  let xAxisSvg = "";
  const ticks = Math.min(xTickCount, sigPts.length);
  for (let k = 0; k < ticks; k++) {
    const idx = Math.round((k * (sigPts.length - 1)) / Math.max(1, ticks - 1));
    const lbl = sigPts[idx].time_kst.includes("기준") ? "시작" : shortKst(sigPts[idx].time_kst);
    const anchor = k === 0 ? "start" : k === ticks - 1 ? "end" : "middle";
    xAxisSvg += `<text x="${xFor(idx).toFixed(1)}" y="${H - 8}" text-anchor="${anchor}" fill="${colorMuted}" font-family="${fontStack}" font-weight="500" font-size="11">${escapeHtml(lbl)}</text>`;
  }

  const scorePath = sigPts.map((p, i) => `${i === 0 ? "M" : "L"}${xFor(i).toFixed(1)},${yScore(p.score).toFixed(1)}`).join(" ");
  const rsiPath = sigPts.map((p, i) => `${i === 0 ? "M" : "L"}${xFor(i).toFixed(1)},${yRsi(p.rsi).toFixed(1)}`).join(" ");
  const versionSvg = buildVersionMarkersSvg(sigPts, milestones, xFor, pad.top, pad.top + plotH, colorVersion, colorReset, fontStack, pad.left, W - pad.right, isNarrow);

  let markersSvg = "";
  sigPts.forEach((p, i) => {
    if (p.executed_sides.includes("BUY")) markersSvg += buildMarkerSvg(xFor(i), yScore(p.score), "BUY", colorPos, colorNeg);
    if (p.executed_sides.includes("SELL")) markersSvg += buildMarkerSvg(xFor(i), yScore(p.score), "SELL", colorPos, colorNeg);
  });

  const lastS = sigPts[sigPts.length - 1];
  const scorePill = buildAxisPill(W - pad.right + 4, yScore(lastS.score), `${lastS.score > 0 ? "+" : ""}${lastS.score.toFixed(0)}점`, colorStrategy, W, pillMinY, pillMaxY);

  svg.innerHTML = `
    ${gridSvg}
    ${xAxisSvg}
    <line x1="${pad.left}" y1="${zeroY.toFixed(1)}" x2="${W - pad.right}" y2="${zeroY.toFixed(1)}" stroke="${colorMuted}" stroke-opacity="0.45" stroke-width="1" />
    <path d="${rsiPath}" fill="none" stroke="${colorMint}" stroke-width="1.8" stroke-dasharray="4 3" stroke-linejoin="round" />
    <path d="${scorePath}" fill="none" stroke="${colorStrategy}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round" />
    ${versionSvg}
    ${markersSvg}
    ${scorePill}
    <line id="hover-vline" x1="0" y1="${pad.top}" x2="0" y2="${pad.top + plotH}" stroke="${colorInk}" stroke-opacity="0.28" stroke-width="1" stroke-dasharray="3 3" visibility="hidden" />
    <line id="hover-hline" x1="${pad.left}" y1="0" x2="${W - pad.right}" y2="0" stroke="${colorInk}" stroke-opacity="0.18" stroke-width="1" stroke-dasharray="3 3" visibility="hidden" />
    <circle id="hover-dot" cx="0" cy="0" r="5" fill="${colorStrategy}" stroke="#ffffff" stroke-width="2.2" visibility="hidden" />
    <rect id="hover-capture" x="${pad.left}" y="${pad.top}" width="${plotW}" height="${plotH}" fill="transparent" />
  `;

  bindChartHover(W, sigPts, xFor, (p) => yScore(p.score), (p) => `
    <div class="tt-time">${escapeHtml(p.time_kst)}</div>
    <div class="tt-row"><span>퀀트 점수</span><strong class="num-display">${p.score > 0 ? "+" : ""}${p.score.toFixed(1)}점</strong></div>
    <div class="tt-row"><span>RSI (14)</span><span class="num-display">${p.rsi.toFixed(1)}</span></div>
    <div class="tt-row"><span>결정</span><strong class="num-display">${p.action}${p.executed_sides.length ? ` (${p.executed_sides.join("/")})` : ""}</strong></div>
    ${p.model_name ? `<div class="tt-row"><span>엔진</span><span class="num-display">${escapeHtml(p.model_name)}</span></div>` : ""}
  `);
}

function renderBlendChart(ctx) {
  const {
    acc, svg, legendEl, W, H, isNarrow, pad, plotW, plotH, pillMinY, pillMaxY,
    fontStack, xTickCount, colorStrategy, colorMint, colorReset, colorVersion,
    colorPos, colorNeg, colorGrid, colorMuted, colorInk, milestones, currentModel, milestoneLegendHtml,
  } = ctx;

  const colorDefense = "hsl(215, 34%, 30%)";
  legendEl.innerHTML = `
    <span class="legend-item"><span class="legend-swatch" style="background:${colorMint};height:8px"></span>추세 추종</span>
    <span class="legend-item"><span class="legend-swatch" style="background:${colorStrategy};height:8px"></span>평균회귀</span>
    <span class="legend-item"><span class="legend-swatch" style="background:${colorDefense};height:8px"></span>하락 방어</span>
    <span class="legend-item"><span class="legend-tri up"></span>매수</span>
    <span class="legend-item"><span class="legend-tri down"></span>매도</span>
    ${milestoneLegendHtml}
  `;

  const rawBlendSrc = (acc.series || [])
    .filter((p) => p.w_trend !== undefined && p.w_meanrev !== undefined && p.w_defense !== undefined)
    .map((p) => ({
      time_kst: p.time_kst,
      time_utc: p.time_utc,
      w_trend: Number(p.w_trend),
      w_meanrev: Number(p.w_meanrev),
      w_defense: Number(p.w_defense),
      kaufman_er: p.kaufman_er !== undefined && p.kaufman_er !== null ? Number(p.kaufman_er) : null,
      wf_delta: p.wf_delta !== undefined && p.wf_delta !== null ? Number(p.wf_delta) : null,
      score: Number(p.quant_score ?? 0),
      action: p.action || "HOLD",
      model_name: p.model_name || currentModel,
      executed_sides: p.executed_sides || [],
    }));
  const slicedBlend = sliceByRange(rawBlendSrc);

  if (!slicedBlend.length) {
    svg.innerHTML = `<text x="${W / 2}" y="${H / 2}" text-anchor="middle" fill="${colorMuted}" font-family="${fontStack}" font-size="13">자가적응 배합 데이터가 아직 없습니다.</text>`;
    return;
  }

  const blendPts = slicedBlend.length === 1
    ? [{ ...slicedBlend[0], time_kst: "리셋 기준", executed_sides: [] }, slicedBlend[0]]
    : slicedBlend;

  const xFor = (i) => pad.left + (i / Math.max(1, blendPts.length - 1)) * plotW;
  const yPct = (pct) => pad.top + (1 - Math.max(0, Math.min(100, pct)) / 100) * plotH;
  const baseBottom = pad.top + plotH;

  const defTop = blendPts.map((p, i) => `${xFor(i).toFixed(1)},${yPct(p.w_defense).toFixed(1)}`);
  const mrTop = blendPts.map((p, i) => `${xFor(i).toFixed(1)},${yPct(Math.min(100, p.w_defense + p.w_meanrev)).toFixed(1)}`);
  const trTop = blendPts.map((p, i) => `${xFor(i).toFixed(1)},${yPct(100).toFixed(1)}`);

  const defRev = [...defTop].reverse();
  const mrRev = [...mrTop].reverse();

  const defenseArea = `M${defTop.join(" L")} L${xFor(blendPts.length - 1).toFixed(1)},${baseBottom.toFixed(1)} L${pad.left},${baseBottom.toFixed(1)} Z`;
  const meanrevArea = `M${mrTop.join(" L")} L${defRev.join(" L")} Z`;
  const trendArea = `M${trTop.join(" L")} L${mrRev.join(" L")} Z`;

  let gridSvg = "";
  [0, 25, 50, 75, 100].forEach((val) => {
    const y = yPct(val);
    gridSvg += `<line x1="${pad.left}" y1="${y.toFixed(1)}" x2="${W - pad.right}" y2="${y.toFixed(1)}" stroke="${colorGrid}" stroke-opacity="0.7" stroke-width="1" stroke-dasharray="${val === 50 ? "3 3" : "none"}" />`;
    gridSvg += `<text x="${(W - pad.right + 8).toFixed(1)}" y="${(y + 3.5).toFixed(1)}" text-anchor="start" fill="${colorMuted}" font-family="${fontStack}" font-weight="500" font-size="10.5">${val}%</text>`;
  });

  let xAxisSvg = "";
  const ticks = Math.min(xTickCount, blendPts.length);
  for (let k = 0; k < ticks; k++) {
    const idx = Math.round((k * (blendPts.length - 1)) / Math.max(1, ticks - 1));
    const lbl = blendPts[idx].time_kst.includes("기준") ? "시작" : shortKst(blendPts[idx].time_kst);
    const anchor = k === 0 ? "start" : k === ticks - 1 ? "end" : "middle";
    xAxisSvg += `<text x="${xFor(idx).toFixed(1)}" y="${H - 8}" text-anchor="${anchor}" fill="${colorMuted}" font-family="${fontStack}" font-weight="500" font-size="11">${escapeHtml(lbl)}</text>`;
  }

  const versionSvg = buildVersionMarkersSvg(blendPts, milestones, xFor, pad.top, baseBottom, colorVersion, colorReset, fontStack, pad.left, W - pad.right, isNarrow);

  let markersSvg = "";
  blendPts.forEach((p, i) => {
    const midY = yPct(Math.min(96, Math.max(4, p.w_defense + p.w_meanrev)));
    if (p.executed_sides.includes("BUY")) markersSvg += buildMarkerSvg(xFor(i), midY, "BUY", colorPos, colorNeg);
    if (p.executed_sides.includes("SELL")) markersSvg += buildMarkerSvg(xFor(i), midY, "SELL", colorPos, colorNeg);
  });

  const lastB = blendPts[blendPts.length - 1];
  const blendPills = [
    { y: yPct(Math.min(100, lastB.w_defense + lastB.w_meanrev + lastB.w_trend / 2)), text: `추세 ${Math.round(lastB.w_trend)}%`, color: colorMint },
    { y: yPct(lastB.w_defense + lastB.w_meanrev / 2), text: `회귀 ${Math.round(lastB.w_meanrev)}%`, color: colorStrategy },
    { y: yPct(lastB.w_defense / 2), text: `방어 ${Math.round(lastB.w_defense)}%`, color: colorDefense },
  ];
  blendPills.sort((a, b) => a.y - b.y);
  for (let i = 1; i < blendPills.length; i++) {
    if (blendPills[i].y - blendPills[i - 1].y < 21) blendPills[i].y = blendPills[i - 1].y + 21;
  }
  const pillsSvg = blendPills
    .map((p) => buildAxisPill(W - pad.right + 4, p.y, p.text, p.color, W, pillMinY, pillMaxY))
    .join("");

  svg.innerHTML = `
    <path d="${trendArea}" fill="${colorMint}" fill-opacity="0.56" />
    <path d="${meanrevArea}" fill="${colorStrategy}" fill-opacity="0.54" />
    <path d="${defenseArea}" fill="${colorDefense}" fill-opacity="0.72" />
    <path d="M${mrTop.join(" L")}" fill="none" stroke="#ffffff" stroke-opacity="0.65" stroke-width="1.3" />
    <path d="M${defTop.join(" L")}" fill="none" stroke="#ffffff" stroke-opacity="0.65" stroke-width="1.3" />
    ${gridSvg}
    ${xAxisSvg}
    ${versionSvg}
    ${markersSvg}
    ${pillsSvg}
    <line id="hover-vline" x1="0" y1="${pad.top}" x2="0" y2="${baseBottom}" stroke="${colorInk}" stroke-opacity="0.45" stroke-width="1.2" stroke-dasharray="3 3" visibility="hidden" />
    <line id="hover-hline" x1="${pad.left}" y1="0" x2="${W - pad.right}" y2="0" stroke="${colorInk}" stroke-opacity="0.18" stroke-width="1" stroke-dasharray="3 3" visibility="hidden" />
    <circle id="hover-dot" cx="0" cy="0" r="4.5" fill="#ffffff" stroke="${colorInk}" stroke-width="2" visibility="hidden" />
    <rect id="hover-capture" x="${pad.left}" y="${pad.top}" width="${plotW}" height="${plotH}" fill="transparent" />
  `;

  bindChartHover(W, blendPts, xFor, (p) => yPct(p.w_defense + p.w_meanrev), (p) => `
    <div class="tt-time">${escapeHtml(p.time_kst)}</div>
    <div class="tt-row"><span>추세 추종</span><strong class="num-display">${p.w_trend.toFixed(1)}%</strong></div>
    <div class="tt-row"><span>평균회귀</span><strong class="num-display">${p.w_meanrev.toFixed(1)}%</strong></div>
    <div class="tt-row"><span>하락 방어</span><strong class="num-display">${p.w_defense.toFixed(1)}%</strong></div>
    ${p.kaufman_er !== null ? `<div class="tt-row"><span>효율비 ER</span><span class="num-display">${p.kaufman_er.toFixed(2)}</span></div>` : ""}
    ${p.wf_delta !== null ? `<div class="tt-row"><span>WF 보정</span><span class="num-display">${p.wf_delta >= 0 ? "+" : ""}${(p.wf_delta * 100).toFixed(1)}%p</span></div>` : ""}
    <div class="tt-row"><span>퀀트 점수</span><strong class="num-display">${p.score > 0 ? "+" : ""}${p.score.toFixed(1)}점</strong></div>
    ${p.model_name ? `<div class="tt-row"><span>전략 엔진</span><span class="num-display">${escapeHtml(p.model_name)}</span></div>` : ""}
  `);
}

export function renderChart() {
  const acc = currentAccount();
  if (!acc) return;

  const svg = $("main-chart-svg");
  const stage = $("chart-stage");
  const legendEl = $("chart-legend");
  const tooltip = $("chart-tooltip");
  const overlayBar = $("overlay-toggles");
  if (!stage || !svg || !legendEl || stage.clientWidth < 40) return;
  if (tooltip) tooltip.classList.add("hidden");
  if (overlayBar) overlayBar.classList.toggle("hidden", state.chartMode !== "price");

  const rect = stage.getBoundingClientRect();
  const W = Math.max(280, Math.round(rect.width || 760));
  const H = Math.max(260, Math.round(rect.height || 355));
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.removeAttribute("preserveAspectRatio");

  const styles = getComputedStyle(document.documentElement);
  const colorMuted = styles.getPropertyValue("--ink-muted").trim();
  const fontStack = "Paperlogy, -apple-system, sans-serif";

  if (!acc._detailLoaded) {
    legendEl.innerHTML = "";
    svg.innerHTML = `<text x="${W / 2}" y="${H / 2}" text-anchor="middle" fill="${colorMuted}" font-family="${fontStack}" font-size="13">차트 데이터를 불러오는 중입니다...</text>`;
    return;
  }

  const isNarrow = W < 520;
  const pad = { top: 26, right: isNarrow ? 78 : 92, bottom: 28, left: 16 };
  const plotW = Math.max(100, W - pad.left - pad.right);
  const plotH = Math.max(120, H - pad.top - pad.bottom);
  const pillMinY = pad.top + 10;
  const pillMaxY = pad.top + plotH - 10;

  const colorVersion = styles.getPropertyValue("--accent-version").trim();
  const versionChanges = getVersionChanges(acc);
  const milestones = getStrategyMilestones(acc);
  const resetMilestone = milestones.find((m) => m.eventType === "reset");
  const currentModel = acc.current_model || acc.summary?.current_model || acc.latest_briefing?.decision?.model_name || "quant-adaptive-v4";
  const milestoneLegendHtml = `
    ${resetMilestone ? `<span class="legend-item"><span class="legend-swatch reset"></span>리셋 (${shortKst(resetMilestone.time_kst)})</span>` : ""}
    ${versionChanges.length ? `<span class="legend-item"><span class="legend-swatch version"></span>전략 전환</span>` : ""}
    <span class="legend-item"><span class="legend-swatch" style="background:${colorVersion};height:6px;width:6px;border-radius:50%"></span>${escapeHtml(currentModel)}</span>
  `;

  const ctx = {
    acc,
    svg,
    legendEl,
    W,
    H,
    isNarrow,
    pad,
    plotW,
    plotH,
    pillMinY,
    pillMaxY,
    fontStack,
    xTickCount: isNarrow ? 3 : 5,
    colorStrategy: styles.getPropertyValue("--accent-strategy").trim(),
    colorMint: styles.getPropertyValue("--accent-mint").trim(),
    colorBenchmark: styles.getPropertyValue("--accent-benchmark").trim(),
    colorVwap: styles.getPropertyValue("--accent-vwap").trim(),
    colorReset: styles.getPropertyValue("--accent-reset").trim() || "hsl(266, 76%, 56%)",
    colorVersion,
    colorPos: styles.getPropertyValue("--pos").trim(),
    colorNeg: styles.getPropertyValue("--neg").trim(),
    colorGrid: styles.getPropertyValue("--border-hairline").trim(),
    colorMuted,
    colorInk: styles.getPropertyValue("--ink-primary").trim(),
    milestones,
    resetMilestone,
    currentModel,
    milestoneLegendHtml,
  };

  if (state.chartMode === "price") {
    renderPriceChart(ctx);
  } else if (state.chartMode === "equity") {
    renderEquityChart(ctx);
  } else if (state.chartMode === "signal") {
    renderSignalChart(ctx);
  } else {
    renderBlendChart(ctx);
  }
}
