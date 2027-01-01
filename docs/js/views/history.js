/* History view: paginated briefing feed (in-place toggle) and responsive trade ledger */

import {
  escapeHtml,
  fmtMoney,
  fmtPct,
  fmtQty,
  resolveTradePost24h,
  shortKst,
  signClass,
  triggerLabel,
} from "../format.js";
import { $, state } from "../state.js";

export function renderBriefingFeed(acc) {
  const container = $("briefing-feed");
  const moreWrap = $("feed-more-wrap");
  const moreBtn = $("btn-load-more");
  if (!container) return;

  if (!acc._detailLoaded) {
    container.innerHTML = `<div class="empty-state">브리핑 이력을 불러오는 중입니다...</div>`;
    if (moreWrap) moreWrap.classList.add("hidden");
    return;
  }

  const all = acc.briefings || [];
  const filtered = all.filter((item) => {
    if (state.briefingFilter === "traded") return (item.executed_sides || []).length > 0;
    if (state.briefingFilter === "hold") return (item.executed_sides || []).length === 0;
    return true;
  });

  if (!filtered.length) {
    container.innerHTML = `<div class="empty-state">조건에 해당하는 브리핑 이력이 아직 없습니다.</div>`;
    if (moreWrap) moreWrap.classList.add("hidden");
    return;
  }

  const visible = filtered.slice(0, state.briefingVisibleCount);
  const remaining = filtered.length - visible.length;

  container.innerHTML = visible
    .map((item) => {
      const dec = item.decision;
      const actLower = dec.action.toLowerCase();
      const isOpen = state.expandedRunIds.has(item.run_id);
      const factorsHtml = (dec.key_factors || []).map((f) => `<li>${escapeHtml(f)}</li>`).join("");
      const qScore = Number(item.indicators?.quant_score ?? 0);
      const tradeSummary = (item.executed_trades || [])
        .map((t) => `${t.side} ${fmtQty(t.sol_qty, acc)} @ ${fmtMoney(t.exec_price, acc)} (${triggerLabel(t.trigger)})`)
        .join(" / ");

      return `
        <article class="feed-item">
          <button type="button" class="feed-summary" data-toggle-run="${item.run_id}" aria-expanded="${isOpen}">
            <span class="num-display feed-time">${escapeHtml(shortKst(item.time_kst))}</span>
            <span class="badge-action ${actLower}">${dec.action}</span>
            <span class="feed-headline">${escapeHtml(dec.headline)}</span>
            <span class="num-display feed-score ${signClass(qScore)}">${qScore > 0 ? "+" : ""}${qScore.toFixed(1)}점</span>
            <span class="num-display feed-price">${fmtMoney(item.spot_price, acc)}</span>
            <span class="num-display feed-ret ${signClass(item.return_pct)}">${fmtPct(item.return_pct)}</span>
          </button>
          <div class="feed-details ${isOpen ? "" : "hidden"}">
            <p>${escapeHtml(dec.briefing_summary)}</p>
            <ul class="factor-list">${factorsHtml}</ul>
            ${tradeSummary ? `<p style="margin-top:8px"><strong>체결 기록:</strong> <span class="num-display">${escapeHtml(tradeSummary)}</span></p>` : ""}
            ${item.guardrail_note ? `<p><strong>가드레일:</strong> ${escapeHtml(item.guardrail_note)}</p>` : ""}
            <div class="feed-detail-grid num-display">
              <span>엔진: ${escapeHtml(dec.model_name)}</span>
              <span>신뢰도: ${dec.confidence}%</span>
              <span>RSI: ${Number(item.indicators.rsi14).toFixed(1)}</span>
              <span>평가자산: ${fmtMoney(item.equity_krw, acc)}</span>
              <span>비중: ${Number(item.exposure_pct).toFixed(1)}%</span>
            </div>
          </div>
        </article>
      `;
    })
    .join("");

  if (moreWrap && moreBtn) {
    if (remaining > 0) {
      moreBtn.textContent = `이전 브리핑 더 보기 (남은 ${remaining}건)`;
      moreWrap.classList.remove("hidden");
    } else {
      moreWrap.classList.add("hidden");
    }
  }
}

export function toggleBriefingItem(btn) {
  if (!btn) return;
  const id = Number(btn.dataset.toggleRun);
  const willOpen = !state.expandedRunIds.has(id);
  if (willOpen) state.expandedRunIds.add(id);
  else state.expandedRunIds.delete(id);
  btn.setAttribute("aria-expanded", String(willOpen));
  const details = btn.nextElementSibling;
  if (details && details.classList.contains("feed-details")) {
    details.classList.toggle("hidden", !willOpen);
  }
}

function renderPost24hBadge(p24, acc) {
  if (!p24 || p24.status !== "evaluated") {
    return `<span class="verdict-badge is-pending">24H 대기</span>`;
  }
  const edgeTxt = `${p24.edge_pct >= 0 ? "+" : ""}${Number(p24.edge_pct).toFixed(1)}%`;
  const tip = `24H 후 종가 ${fmtMoney(p24.price_24h, acc)} (${fmtPct(p24.move_pct)}) · ${p24.time_kst || ""}`;
  return `<span class="verdict-badge is-${p24.verdict || "neutral"}" title="${escapeHtml(tip)}">${escapeHtml(p24.label)} ${edgeTxt}</span>`;
}

export function renderTradesTable(acc) {
  const tbody = $("trades-tbody");
  const cardsEl = $("trades-cards");
  const sumBar = $("trade-post24-summary");
  if (!tbody) return;

  if (!acc._detailLoaded) {
    const loadingMsg = "체결 원장을 불러오는 중입니다...";
    tbody.innerHTML = `<tr><td colspan="12" class="empty-state">${loadingMsg}</td></tr>`;
    if (cardsEl) cardsEl.innerHTML = `<div class="empty-state">${loadingMsg}</div>`;
    if (sumBar) sumBar.classList.add("hidden");
    return;
  }

  const trades = acc.trades || [];
  const countStr = String(trades.length);
  $("tab-trades-count").textContent = countStr;
  if ($("nav-trades-count")) $("nav-trades-count").textContent = countStr;

  if (!trades.length) {
    const emptyMsg = "아직 체결된 모의 거래가 없습니다. 개장 중 진입 조건이 충족되면 자동으로 기록됩니다.";
    tbody.innerHTML = `<tr><td colspan="12" class="empty-state">${emptyMsg}</td></tr>`;
    if (cardsEl) cardsEl.innerHTML = `<div class="empty-state">${emptyMsg}</div>`;
    if (sumBar) sumBar.classList.add("hidden");
    return;
  }

  const withPost = trades.map((t) => ({ t, p24: resolveTradePost24h(t, acc) }));

  if (sumBar) {
    const evalList = withPost.filter((x) => x.p24.status === "evaluated");
    if (evalList.length) {
      const goods = evalList.filter((x) => x.p24.verdict === "good").length;
      const hitPct = (goods / evalList.length) * 100;
      const sells = evalList.filter((x) => String(x.t.side).toUpperCase() === "SELL");
      const buys = evalList.filter((x) => String(x.t.side).toUpperCase() === "BUY");
      const avgSellEdge = sells.length ? sells.reduce((a, x) => a + Number(x.p24.edge_pct || 0), 0) / sells.length : null;
      const avgBuyEdge = buys.length ? buys.reduce((a, x) => a + Number(x.p24.edge_pct || 0), 0) / buys.length : null;
      sumBar.innerHTML = `
        <div class="post24-summary-metrics num-display">
          <span>24H 사후 적중·방어: <strong>${goods}/${evalList.length}건 (${hitPct.toFixed(0)}%)</strong></span>
          ${avgBuyEdge !== null ? `<span>매수 +24H 평균: <strong class="${signClass(avgBuyEdge)}">${fmtPct(avgBuyEdge)}</strong></span>` : ""}
          ${avgSellEdge !== null ? `<span>매도 방어 평균: <strong class="${signClass(avgSellEdge)}">${fmtPct(avgSellEdge)}</strong></span>` : ""}
        </div>
        <span>체결가 대비 +24시간 뒤 종가 기준</span>
      `;
      sumBar.classList.remove("hidden");
    } else {
      sumBar.innerHTML = `<span>24H 사후 검증: <strong>체결 후 24시간 경과 건이 누적되면 자동 평가됩니다 (${withPost.length}건 대기 중)</strong></span>`;
      sumBar.classList.remove("hidden");
    }
  }

  tbody.innerHTML = withPost
    .map(({ t, p24 }) => {
      const sideLower = t.side.toLowerCase();
      const pnlText =
        t.realized_pnl_krw !== null && t.realized_pnl_krw !== undefined
          ? `${fmtMoney(t.realized_pnl_krw, acc, true)} (${fmtPct(t.realized_pnl_pct)})`
          : "-";
      const slipBps = t.slippage_bps !== undefined && t.slippage_bps !== null ? `${Number(t.slippage_bps).toFixed(1)}bp` : "-";
      const slipCost = t.slippage_krw !== undefined && t.slippage_krw !== null ? ` (${fmtMoney(t.slippage_krw, acc)})` : "";
      const bd = t.slippage_breakdown;
      const slipTitle = bd ? `호가 ${bd.book_bps}bp + 변동성 ${bd.vol_bps}bp + 이벤트 ${bd.event_bps}bp` : "";

      return `
        <tr>
          <td class="mono">${escapeHtml(shortKst(t.time_kst))}</td>
          <td><span class="badge-action ${sideLower}">${t.side}</span></td>
          <td>${escapeHtml(triggerLabel(t.trigger))}</td>
          <td class="num">${fmtMoney(t.spot_price, acc)}</td>
          <td class="num">${fmtMoney(t.exec_price, acc)}</td>
          <td class="num">${fmtQty(t.sol_qty, acc)}</td>
          <td class="num">${fmtMoney(t.krw_amount, acc)}</td>
          <td class="num">${fmtMoney(t.fee_krw, acc)}</td>
          <td class="num" title="${escapeHtml(slipTitle)}">${slipBps}${slipCost}</td>
          <td class="num ${t.realized_pnl_krw !== null ? signClass(t.realized_pnl_krw) : ""}">${pnlText}</td>
          <td>${renderPost24hBadge(p24, acc)}</td>
          <td class="reason-cell">${escapeHtml(t.reason)}</td>
        </tr>
      `;
    })
    .join("");

  if (cardsEl) {
    cardsEl.innerHTML = withPost
      .map(({ t, p24 }) => {
        const sideLower = t.side.toLowerCase();
        const hasPnl = t.realized_pnl_krw !== null && t.realized_pnl_krw !== undefined;
        const pnlText = hasPnl ? `${fmtMoney(t.realized_pnl_krw, acc, true)} (${fmtPct(t.realized_pnl_pct)})` : "-";
        const slipBps = t.slippage_bps !== undefined && t.slippage_bps !== null ? `${Number(t.slippage_bps).toFixed(1)}bp` : "-";
        return `
          <article class="m-trade-card">
            <div class="m-trade-top">
              <div class="m-trade-left">
                <span class="badge-action ${sideLower}">${t.side}</span>
                <strong class="num-display" style="font-size:0.84rem">${fmtMoney(t.exec_price, acc)}</strong>
                <span style="font-size:0.72rem;color:var(--ink-muted)">${escapeHtml(triggerLabel(t.trigger))}</span>
              </div>
              <span class="mono m-trade-time">${escapeHtml(shortKst(t.time_kst))}</span>
            </div>
            <div class="m-trade-grid num-display">
              <div class="m-trade-kv"><span>수량</span><strong>${fmtQty(t.sol_qty, acc)}</strong></div>
              <div class="m-trade-kv"><span>거래금</span><strong>${fmtMoney(t.krw_amount, acc)}</strong></div>
              <div class="m-trade-kv"><span>수수료/슬리피지</span><strong>${fmtMoney(t.fee_krw, acc)} · ${slipBps}</strong></div>
              <div class="m-trade-kv"><span>실현손익</span><strong class="${hasPnl ? signClass(t.realized_pnl_krw) : ""}">${pnlText}</strong></div>
              <div class="m-trade-kv" style="grid-column: 1 / -1"><span>24H 사후 검증</span>${renderPost24hBadge(p24, acc)}</div>
            </div>
            <div class="m-trade-reason">${escapeHtml(t.reason)}</div>
          </article>
        `;
      })
      .join("");
  }
}
