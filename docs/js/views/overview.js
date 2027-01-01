/* Overview view: portfolio strip, 8-account scoreboard, header, KPIs, latest briefing, quick peek */

import {
  alignLabel,
  compute24hVsHold,
  computePortfolioSplitClient,
  escapeHtml,
  fmtAxisMoney,
  fmtCompactQty,
  fmtKrwOnly,
  fmtMoney,
  fmtPct,
  fmtQty,
  fmtUsdOnly,
  getMarketHoursInfo,
  getVersionChanges,
  isUsd,
  shortKst,
  signClass,
} from "../format.js";
import { $, state } from "../state.js";

function renderCurrencyRow(prefix, bucket, fmtFn, labelPrefix) {
  const rowEl = $(`port-row-${prefix}`);
  if (!rowEl) return;
  if (!bucket || !bucket.account_count) {
    rowEl.classList.add("hidden");
    return;
  }
  rowEl.classList.remove("hidden");
  $(`port-${prefix}-badge`).textContent = `${labelPrefix} · ${bucket.account_count}계좌`;
  $(`port-${prefix}-equity`).textContent = fmtFn(bucket.total_equity);

  const retEl = $(`port-${prefix}-return`);
  retEl.textContent = fmtPct(bucket.total_return_pct);
  retEl.className = `port-pill ${signClass(bucket.total_return_pct)}`;

  const alphaEl = $(`port-${prefix}-alpha`);
  alphaEl.textContent = fmtPct(bucket.alpha_pp, true, "%p");
  alphaEl.className = signClass(bucket.alpha_pp);
  const alphaPnlEl = $(`port-${prefix}-alpha-pnl`);
  alphaPnlEl.textContent = `차액 ${fmtFn(bucket.vs_hold_pnl, true)}`;
  alphaPnlEl.className = `port-sub ${signClass(bucket.vs_hold_pnl)}`;

  const a24El = $(`port-${prefix}-alpha-24h`);
  a24El.textContent = fmtPct(bucket.alpha_24h_pp, true, "%p");
  a24El.className = signClass(bucket.alpha_24h_pp);
  const a24PnlEl = $(`port-${prefix}-alpha-24h-pnl`);
  a24PnlEl.textContent = `차액 ${fmtFn(bucket.vs_hold_24h_pnl, true)}`;
  a24PnlEl.className = `port-sub ${signClass(bucket.vs_hold_24h_pnl)}`;

  $(`port-${prefix}-exposure`).textContent = `투자 ${Number(bucket.exposure_pct || 0).toFixed(1)}% · 현금 ${Number(bucket.cash_pct ?? 100).toFixed(1)}%`;
  $(`port-${prefix}-cost`).textContent = `비용 ${fmtFn(bucket.total_trading_cost)}`;
}

export function renderPortfolioStrip() {
  const strip = $("portfolio-strip");
  if (!strip) return;
  const byCurrency = state.rawPayload?.portfolio?.by_currency || computePortfolioSplitClient();
  renderCurrencyRow("krw", byCurrency.KRW, fmtKrwOnly, "원화");
  renderCurrencyRow("usd", byCurrency.USD, fmtUsdOnly, "달러");
}

export function renderScoreboard() {
  const grid = $("asset-scoreboard");
  if (!grid) return;

  const isMultiRow = state.assetOrder.length > 3;
  grid.classList.toggle("is-multi-row", isMultiRow);
  grid.classList.toggle("is-eight-grid", state.assetOrder.length >= 7);

  grid.innerHTML = state.assetOrder
    .map((aid) => {
      const acc = state.accounts[aid];
      if (!acc) return "";
      const meta = acc.meta || {};
      const m = acc.market || {};
      const s = acc.summary || {};
      const ind = acc.indicators || {};
      const dec = acc.latest_briefing?.decision || { action: "HOLD", confidence: 50 };

      const score = Number(ind.quant_score ?? 0);
      const isActive = aid === state.selectedAsset;
      const isOpen = m.market_open !== false;
      const openTxt =
        meta.market_type === "crypto"
          ? "24H"
          : meta.market_type === "futures"
            ? isOpen ? "23H" : "점검·휴장"
            : isOpen ? "개장" : "장마감";
      const typeShort =
        meta.badge_label ||
        (meta.market_type === "crypto"
          ? "코인"
          : meta.market_type === "futures"
            ? "글로벌선물"
            : meta.market_type === "kr_stock"
              ? "국내주식"
              : "미국주식");
      const shortName = meta.pill_name || meta.name || aid;

      const actionCode = String(dec.action || "HOLD");
      const actionLower = actionCode.toLowerCase();
      const actionExt = { BUY: " · 매수", SELL: " · 매도", HOLD: " · 관망" }[actionCode] || "";

      const barPct = Math.min(50, (Math.abs(score) / 100) * 50);
      const barLeft = score >= 0 ? 50 : 50 - barPct;
      const barColor = score >= 24 ? "var(--pos)" : score <= -22 ? "var(--neg)" : "var(--accent-strategy)";

      const expPct = Math.max(0, Math.min(100, Number(s.exposure_pct || 0)));
      const heldQty = Number(s.sol_qty || 0);
      const hasPos = heldQty > 1e-8 && expPct >= 0.5;
      const dynCapPct = Math.min(98, Math.max(10, Number(ind.chart_dna?.dynamic_max_exposure_pct ?? meta.max_position_ratio_pct ?? 88)));
      const compactQty = hasPos ? fmtCompactQty(heldQty, acc) : "";
      const curClass = isUsd(acc) ? "is-usd-card" : "is-krw-card";

      return `
        <button type="button" role="tab" aria-selected="${isActive}" class="score-card ${curClass} ${isActive ? "active" : ""} ${hasPos ? "is-invested" : "is-cash"}" data-select-asset="${aid}">
          <div class="score-card-top">
            <div class="score-asset-name">
              <strong><span class="name-full">${escapeHtml(meta.name || aid)}</span><span class="name-short">${escapeHtml(shortName)}</span></strong>
              <span class="score-type-chip">${escapeHtml(typeShort)}</span>
            </div>
            <span class="market-pill ${isOpen ? "is-open" : ""}">${openTxt}</span>
          </div>

          <div class="score-big-row">
            <div class="num-display score-big-value ${signClass(score)}">
              ${score > 0 ? "+" : ""}${score.toFixed(1)}<span class="score-big-unit">점</span>
            </div>
            <div class="score-action-col">
              <span class="score-decision-stamp ${actionLower}">${escapeHtml(actionCode)}<span class="stamp-ext">${actionExt}</span></span>
              <span class="score-conf-txt num-display">신뢰도 ${dec.confidence ?? 50}% · RSI ${Number(ind.rsi14 ?? 50).toFixed(1)}</span>
            </div>
          </div>

          <div class="score-meter" aria-hidden="true">
            <div class="score-meter-tick sell" title="기본 매도 기준 -22 (세션 가변)"></div>
            <div class="score-meter-center"></div>
            <div class="score-meter-tick buy" title="기본 매수 기준 +24 (세션 가변)"></div>
            <div class="score-meter-fill" style="left:${barLeft.toFixed(1)}%; width:${barPct.toFixed(1)}%; background:${barColor}"></div>
          </div>

          <div class="score-hold-box" title="투자 비중 ${expPct.toFixed(1)}% / 최대 허용 ${dynCapPct.toFixed(0)}% · 보유 ${hasPos ? escapeHtml(fmtQty(heldQty, acc)) : "없음 (현금 100%)"}">
            <div class="score-hold-head num-display">
              <span class="score-hold-status">
                <span class="hold-dot ${hasPos ? "is-active" : ""}" aria-hidden="true"></span>
                <span class="hold-pct">${hasPos ? `보유 ${expPct.toFixed(expPct >= 10 ? 0 : 1)}%` : "현금 100%"}</span>
                ${hasPos ? `<span class="hold-qty-inline">· ${escapeHtml(compactQty)}</span>` : ""}
              </span>
              <span class="score-hold-meta">
                ${
                  hasPos
                    ? `<span class="hold-val-desktop">${fmtMoney(s.sol_value_krw, acc)}</span><span class="hold-unreal ${signClass(s.unrealized_pnl_krw)}">${fmtPct(s.unrealized_pnl_pct)}</span><span class="hold-qty-mobile">${escapeHtml(compactQty)}</span>`
                    : `<span class="hold-val-desktop">관망 대기</span><span class="hold-qty-mobile">0%</span>`
                }
              </span>
            </div>
            <div class="score-hold-track" aria-hidden="true">
              <div class="score-hold-fill" style="width:${expPct.toFixed(1)}%"></div>
              <div class="score-hold-cap" style="left:${dynCapPct.toFixed(1)}%"></div>
            </div>
          </div>

          <div class="score-card-footer">
            <div class="score-price-box num-display">
              <strong>${fmtMoney(m.spot_price, acc)}</strong>
              <span class="score-price-chg ${signClass(m.change_24h_pct)}">${fmtPct(m.change_24h_pct)}</span>
            </div>
            <div class="score-acct-ret num-display">
              <span class="${signClass(s.total_return_pct)}"><span class="ret-prefix">계좌 </span>${fmtPct(s.total_return_pct)}</span>
              <span class="score-alpha-pill ${signClass(s.alpha_pp)}" title="단순보유(B&amp;H) 대비 초과수익률">α ${fmtPct(s.alpha_pp, true, "%p")}</span>
            </div>
          </div>
        </button>
      `;
    })
    .join("");
}

export function renderSelectedHeader(acc) {
  const meta = acc.meta || {};
  const m = acc.market || {};
  const s = acc.summary || {};
  const dec = acc.latest_briefing?.decision || {};
  const rawModel = acc.current_model || s.current_model || dec.model_name || "quant-adaptive-v4";

  const modelLabelMap = {
    "quant-adaptive-v4.1": "자가적응 퀀트 v4.1",
    "quant-adaptive-v4": "자가적응 퀀트 v4",
    "quant-adaptive-v3": "적응형 퀀트 v3",
    "quant-shortterm-v2": "퀀트 단타 v2",
    "quant-multifactor-v1": "퀀트 v1",
  };
  const modelHuman = modelLabelMap[rawModel] || `퀀트 (${rawModel})`;
  $("engine-badge").textContent = `${modelHuman} · ${rawModel}`;
  $("last-updated").textContent = shortKst(state.rawPayload?.generated_at_kst || acc.generated_at_kst);

  const resetKst = acc.reset_info?.time_kst || s.reset_at_kst || s.started_at_kst || acc.series?.[0]?.time_kst || "-";
  const transitions = getVersionChanges(acc);
  const curStratEl = $("chart-cur-strategy");
  if (curStratEl) curStratEl.textContent = `${modelHuman} (${rawModel})`;
  const resetEl = $("chart-reset-time");
  if (resetEl) resetEl.textContent = resetKst && resetKst !== "-" ? `${resetKst.slice(0, 16)} KST` : "-";
  const transEl = $("chart-transition-meta");
  if (transEl) {
    if (transitions.length) {
      const lastT = transitions[transitions.length - 1];
      transEl.textContent = `${transitions.length}회 (${lastT.from_model} → ${lastT.to_model} · ${shortKst(lastT.time_kst)})`;
    } else {
      transEl.textContent = `전환 없음 (${rawModel} 단일 운용)`;
    }
  }

  $("spot-hl-24h").textContent = `고/저 ${fmtMoney(m.high_24h, acc)} / ${fmtMoney(m.low_24h, acc)}`;

  const isOpen = m.market_open !== false;
  const statusLabel = m.market_status_label || meta.market_status_label || (isOpen ? "운영 중" : "장 마감");
  const hoursInfo = getMarketHoursInfo(acc);

  const pill = $("market-status-pill");
  pill.textContent = statusLabel;
  pill.className = `market-pill ${isOpen ? "is-open" : ""}`;
  pill.title = hoursInfo.hoursText;

  const selBar = $("selected-session-bar");
  if (selBar) {
    selBar.classList.toggle("is-usd-card", isUsd(acc));
    selBar.classList.toggle("is-krw-card", !isUsd(acc));
  }
  const selTitle = $("sel-asset-title");
  if (selTitle) selTitle.textContent = `${meta.name || state.selectedAsset} (${meta.market || meta.short_name || ""})`;
  const selMarket = $("sel-market-label");
  if (selMarket) selMarket.textContent = meta.market_label || "";
  const selStatus = $("sel-market-status");
  if (selStatus) {
    selStatus.textContent =
      meta.market_type === "crypto"
        ? "24H 개장"
        : meta.market_type === "futures"
          ? isOpen ? "23H 개장" : "점검·휴장"
          : isOpen ? "정규장 개장" : "장 마감";
    selStatus.className = `market-pill ${isOpen ? "is-open" : ""}`;
  }
  const selHours = $("sel-market-hours");
  if (selHours) {
    selHours.textContent = hoursInfo.hoursText;
    selHours.title = hoursInfo.tooltip;
  }

  $("footer-meta").textContent = `${(meta.exchange_source || "upbit").toUpperCase()} (${meta.market}) · ${shortKst(acc.generated_at_kst)}`;

  const initialTradeCount = acc.trades ? acc.trades.length : (acc.trades_count ?? s.total_trades ?? 0);
  const countStr = String(initialTradeCount);
  if ($("tab-trades-count")) $("tab-trades-count").textContent = countStr;
  if ($("nav-trades-count")) $("nav-trades-count").textContent = countStr;

  const banner = $("status-banner");
  const messages = [];
  if (acc.summary?.daily_circuit_breaker_active) {
    messages.push(
      `<strong>일일 손실 서킷브레이커 발동 중:</strong> 금일 낙폭이 -${meta.daily_loss_limit_pct || 5}%를 초과해 신규 매수가 자동 차단되었습니다.`
    );
  }
  if (acc.latest_briefing?.guardrail_note) {
    messages.push(`<strong>가드레일 메모:</strong> ${escapeHtml(acc.latest_briefing.guardrail_note)}`);
  }
  if (messages.length > 0) {
    banner.innerHTML = messages.join(" &nbsp;|&nbsp; ");
    banner.classList.remove("hidden");
  } else {
    banner.classList.add("hidden");
  }
}

function renderCompareBars({ alphaElId, pnlElId, stratBarId, bmBarId, stratValId, bmValId, alphaPp, pnlDiff, stratRet, bmRet, acc }) {
  const alphaEl = $(alphaElId);
  if (alphaEl) {
    alphaEl.textContent = fmtPct(alphaPp, true, "%p");
    alphaEl.className = `num-display kpi-value-sm ${signClass(alphaPp)}`;
  }
  const pnlEl = $(pnlElId);
  if (pnlEl) {
    pnlEl.textContent = `차액 ${fmtMoney(pnlDiff, acc, true)}`;
    pnlEl.className = `num-display kpi-secondary ${signClass(pnlDiff)}`;
  }
  const maxAbs = Math.max(2.0, Math.abs(stratRet), Math.abs(bmRet));
  const stratW = Math.max(8, Math.min(100, ((stratRet + maxAbs) / (2 * maxAbs)) * 100));
  const bmW = Math.max(8, Math.min(100, ((bmRet + maxAbs) / (2 * maxAbs)) * 100));
  $(stratBarId).style.width = `${stratW.toFixed(1)}%`;
  $(bmBarId).style.width = `${bmW.toFixed(1)}%`;

  const cmpStrat = $(stratValId);
  cmpStrat.textContent = fmtPct(stratRet);
  cmpStrat.className = `num-display compare-val ${signClass(stratRet)}`;
  const cmpBm = $(bmValId);
  cmpBm.textContent = fmtPct(bmRet);
  cmpBm.className = `num-display compare-val ${signClass(bmRet)}`;
}

export function renderKpis(acc) {
  const s = acc.summary;
  const meta = acc.meta || {};
  const ind = acc.indicators || {};

  $("kpi-equity-label").textContent = `${meta.name} 계좌 평가자산`;
  $("kpi-run-count").textContent = `${s.run_count}회 누적`;
  $("kpi-equity").textContent = fmtMoney(s.total_equity_krw, acc);

  const retEl = $("kpi-return");
  retEl.textContent = fmtPct(s.total_return_pct);
  retEl.className = `num-display kpi-return-pill ${signClass(s.total_return_pct)}`;
  $("kpi-pnl").textContent = `누적 손익 ${fmtMoney(s.total_pnl_krw, acc, true)}`;
  $("kpi-daily-ret").textContent = `금일 ${fmtPct(s.daily_return_pct)}`;

  const stratRet = Number(s.total_return_pct || 0);
  const bmRet = Number(s.benchmark_return_pct || 0);
  const cumPnlDiff = s.vs_hold_pnl_krw !== undefined
    ? Number(s.vs_hold_pnl_krw)
    : Number(s.total_equity_krw || 0) - Number(s.benchmark_equity_krw || 0);
  renderCompareBars({
    alphaElId: "kpi-alpha",
    pnlElId: "kpi-alpha-pnl",
    stratBarId: "cmp-bar-strat",
    bmBarId: "cmp-bar-bm",
    stratValId: "cmp-val-strat",
    bmValId: "cmp-val-bm",
    alphaPp: Number(s.alpha_pp || 0),
    pnlDiff: cumPnlDiff,
    stratRet,
    bmRet,
    acc,
  });

  const h24 = compute24hVsHold(acc);
  renderCompareBars({
    alphaElId: "kpi-alpha-24h",
    pnlElId: "kpi-alpha-24h-pnl",
    stratBarId: "cmp-bar-strat-24h",
    bmBarId: "cmp-bar-bm-24h",
    stratValId: "cmp-val-strat-24h",
    bmValId: "cmp-val-bm-24h",
    alphaPp: h24.alphaPp,
    pnlDiff: h24.pnlDiff,
    stratRet: h24.stratRet,
    bmRet: h24.bmRet,
    acc,
  });
  const refEl = $("kpi-alpha-24h-ref");
  if (refEl) {
    refEl.textContent = h24.refTimeKst ? `${shortKst(h24.refTimeKst)}~` : "최근 24H";
  }

  $("kpi-pos-label").textContent = `${meta.short_name} 보유 포지션`;
  $("kpi-exposure-pct").textContent = `비중 ${Number(s.exposure_pct).toFixed(1)}%`;
  $("kpi-sol-value").textContent = fmtMoney(s.sol_value_krw, acc);
  $("kpi-exposure-bar").style.width = `${Math.min(100, Math.max(0, Number(s.exposure_pct)))}%`;
  const capMark = $("kpi-exposure-cap");
  if (capMark) {
    const dynCapPct = Number(ind.chart_dna?.dynamic_max_exposure_pct ?? 88);
    capMark.style.left = `${Math.min(98, Math.max(10, dynCapPct)).toFixed(1)}%`;
    capMark.title = `동적 최대 허용 비중 ${dynCapPct.toFixed(1)}%`;
  }
  $("kpi-sol-qty").textContent = fmtQty(s.sol_qty, acc);
  $("kpi-cash-mini").textContent = `현금 ${fmtAxisMoney(s.cash_krw, acc, true)}${isUsd(acc) ? "" : "원"}`;

  const unrealEl = $("kpi-unrealized");
  if (Number(s.sol_qty) > 1e-8) {
    unrealEl.textContent = `미실현 ${fmtPct(s.unrealized_pnl_pct)} (${fmtMoney(s.unrealized_pnl_krw, acc, true)})`;
    unrealEl.className = `num-display kpi-secondary ${signClass(s.unrealized_pnl_krw)}`;
  } else {
    unrealEl.textContent = "전액 현금 관망 중";
    unrealEl.className = "num-display kpi-secondary is-neutral";
  }

  $("kpi-trade-count").textContent = `매수 ${s.buy_trades} · 매도 ${s.sell_trades}`;
  const mddEl = $("kpi-mdd");
  mddEl.textContent = fmtPct(s.max_drawdown_pct, false);
  mddEl.className = `num-display mini-val ${Number(s.max_drawdown_pct) < 0 ? "is-neg" : ""}`;
  $("kpi-winrate").textContent =
    s.win_rate_pct !== null ? `${s.win_rate_pct.toFixed(1)}% (${s.winning_trades}/${s.closed_trades})` : "-";

  const feesVal = Number(s.cumulative_fees_krw || 0);
  const slipVal = Number(s.cumulative_slippage_krw || 0);
  const totalCost = s.total_trading_cost_krw !== undefined ? Number(s.total_trading_cost_krw) : feesVal + slipVal;
  $("kpi-fees").textContent = fmtMoney(totalCost, acc);

  const realEl = $("kpi-realized");
  realEl.textContent = fmtMoney(s.realized_pnl_krw, acc, true);
  realEl.className = `num-display mini-val ${signClass(s.realized_pnl_krw)}`;
}

export function renderQuickIndicatorBar(acc) {
  const quickBar = $("quick-ind-items");
  if (!quickBar) return;
  const ind = acc.indicators || {};
  const dna = ind.chart_dna || null;
  const adapt = ind.adaptive_meta || null;
  const rsi = Number(ind.rsi14 || 50);
  const fastAlign = ind.fast_alignment || ind.ema_alignment;
  const vwapDist = ind.dist_from_vwap12_pct !== undefined ? ind.dist_from_vwap12_pct : ind.dist_from_vwap_pct;
  const dnaQuick = dna && adapt
    ? `<span>ER <strong>${Number(dna.kaufman_er).toFixed(2)}</strong></span><span>배합 <strong>추세${Math.round(adapt.weights_pct?.trend || 0)}/회귀${Math.round(adapt.weights_pct?.meanrev || 0)}/방어${Math.round(adapt.weights_pct?.defense || 0)}</strong></span>`
    : `<span>추세 <strong>${alignLabel(fastAlign)}</strong></span>`;
  quickBar.innerHTML = `
    <span>RSI <strong>${rsi.toFixed(1)}</strong></span>
    ${dnaQuick}
    <span>VWAP <strong class="${signClass(vwapDist)}">${fmtPct(vwapDist)}</strong></span>
    <span>ATR <strong>${Number(ind.atr14_pct).toFixed(2)}%</strong></span>
  `;
}

export function renderLatestBriefing(acc) {
  const b = acc.latest_briefing;
  const dec = b.decision;
  const s = acc.summary;
  const meta = acc.meta || {};

  $("briefing-panel-title").textContent = `${meta.name} 최신 브리핑`;
  $("briefing-time").textContent = b.time_kst;
  $("briefing-regime").textContent = b.indicators.regime_kr || "-";

  const stamp = $("decision-action");
  const actionLower = dec.action.toLowerCase();
  const actionKorean = { BUY: "BUY · 매수", SELL: "SELL · 매도", HOLD: "HOLD · 관망" }[dec.action] || dec.action;
  stamp.textContent = actionKorean;
  stamp.className = `decision-stamp ${actionLower}`;

  $("decision-order-pct").textContent =
    dec.action === "HOLD" ? "포지션 유지" : `주문 비중 ${Number(dec.order_pct).toFixed(0)}%`;

  $("decision-confidence").textContent = `${dec.confidence}%`;
  $("decision-confidence-bar").style.width = `${Math.min(100, Math.max(0, dec.confidence))}%`;

  $("briefing-headline").textContent = dec.headline;
  $("briefing-summary").textContent = dec.briefing_summary;

  $("briefing-factors").innerHTML = (dec.key_factors || [])
    .map((f) => `<li>${escapeHtml(f)}</li>`)
    .join("");

  $("briefing-risk").textContent = dec.risk_notes || "-";
  $("briefing-next").textContent = dec.next_watch || "-";

  const hasPos = Number(s.sol_qty) > 1e-8 && s.stop_loss_price_krw && s.take_profit_price_krw;
  const peekEl = $("briefing-pos-peek-txt");
  if (peekEl) {
    if (hasPos) {
      const entry = Number(s.avg_entry_price_krw);
      const sl = Number(s.stop_loss_price_krw);
      const tp = Number(s.take_profit_price_krw);
      peekEl.textContent = `평단 ${fmtAxisMoney(entry, acc)} · SL ${fmtAxisMoney(sl, acc)} · TP ${fmtAxisMoney(tp, acc)}`;
    } else {
      peekEl.textContent = `전액 현금 관망 중 (${fmtMoney(s.cash_krw, acc)})`;
    }
  }
}
