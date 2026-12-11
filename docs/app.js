/* Multi-Asset Responsive 1:1 Pixel SVG Dashboard Client — SOL · SK Hynix · NVIDIA */

(function () {
  "use strict";

  const state = {
    rawPayload: null,
    accounts: {},
    assetOrder: [],
    selectedAsset: "sol",
    activeView: "overview", // "overview" | "indicators" | "history" | "rules"
    briefSubTab: "factors", // "factors" | "notes"
    chartMode: "price", // "price" | "equity" | "signal"
    range: "all", // "24" | "72" | "168" | "all"
    overlays: { ema: true, vwap: true, bb: true, sltp: true, regime: true },
    briefingFilter: "all",
    briefingVisibleCount: 10,
    expandedRunIds: new Set(),
    resizeTimer: null,
  };

  const $ = (id) => document.getElementById(id);

  function currentAccount() {
    return state.accounts[state.selectedAsset] || Object.values(state.accounts)[0] || null;
  }

  function isUsd(acc) {
    return (acc?.meta?.quote || "KRW") === "USD";
  }

  function fmtMoney(val, acc, signed = false) {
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

  function fmtAxisMoney(val, acc, compact = false) {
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

  function fmtQty(val, acc) {
    if (val === null || val === undefined || Number.isNaN(Number(val))) return "-";
    const meta = acc?.meta || {};
    const dec = meta.qty_decimals !== undefined ? Number(meta.qty_decimals) : 4;
    const n = Number(val);
    const unit = meta.market_type === "crypto" ? (meta.short_name || "SOL") : meta.market_type === "futures" ? "계약" : "주";
    return `${n.toLocaleString("ko-KR", { minimumFractionDigits: dec, maximumFractionDigits: dec })} ${unit}`;
  }

  function fmtCompactQty(val, acc) {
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

  function fmtPct(val, signed = true, suffix = "%") {
    if (val === null || val === undefined || Number.isNaN(Number(val))) return "-";
    const n = Number(val);
    const prefix = signed && n > 0 ? "+" : "";
    return `${prefix}${n.toFixed(2)}${suffix}`;
  }

  function signClass(val) {
    if (val === null || val === undefined) return "is-neutral";
    const n = Number(val);
    if (n > 0.0001) return "is-pos";
    if (n < -0.0001) return "is-neg";
    return "is-neutral";
  }

  function shortKst(kstStr) {
    if (!kstStr) return "-";
    return kstStr.slice(5, 16);
  }

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function triggerLabel(trigger) {
    const map = {
      quant_adaptive_v4: "자가적응 v4",
      quant_adaptive: "적응형 v3",
      quant_shortterm: "퀀트 단타 v2",
      quant_fallback: "퀀트 v1",
      stop_loss: "장중 손절",
      take_profit: "장중 익절",
    };
    return map[trigger] || trigger;
  }

  function alignLabel(align) {
    const map = { bullish: "강세", bearish: "약세", mixed: "혼조" };
    return map[align] || align;
  }

  function htfLabel(trend) {
    const map = { uptrend: "상승", downtrend: "하락", sideways: "횡보" };
    return map[trend] || trend;
  }

  function applyPalette(choice) {
    document.documentElement.setAttribute("data-palette", choice);
    try {
      localStorage.setItem("sol_trader_palette", choice);
    } catch (_) {}
    document.querySelectorAll("[data-palette-choice]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.paletteChoice === choice);
    });
    if (currentAccount()) {
      renderPortfolioStrip();
      renderScoreboard();
      renderChart();
    }
  }

  function fmtKrwOnly(val, signed = false) {
    if (val === null || val === undefined || Number.isNaN(Number(val))) return "-";
    const r = Math.round(Number(val));
    const prefix = signed && r > 0 ? "+" : "";
    return `${prefix}${r.toLocaleString("ko-KR")}원`;
  }

  function fmtUsdOnly(val, signed = false) {
    if (val === null || val === undefined || Number.isNaN(Number(val))) return "-";
    const n = Number(val);
    const sign = n < 0 ? "-" : signed && n > 0 ? "+" : "";
    return `${sign}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }

  function computePortfolioSplitClient() {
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

  function renderPortfolioStrip() {
    const strip = $("portfolio-strip");
    if (!strip) return;
    const byCurrency = state.rawPayload?.portfolio?.by_currency || computePortfolioSplitClient();
    renderCurrencyRow("krw", byCurrency.KRW, fmtKrwOnly, "원화");
    renderCurrencyRow("usd", byCurrency.USD, fmtUsdOnly, "달러");
  }

  // Normalize both schema v2 (multi-account) and legacy v1 (single SOL) payloads cleanly
  function normalizePayload(raw) {
    if (raw && raw.schema_version === 2 && raw.accounts) {
      const rawOrder = raw.asset_order || Object.keys(raw.accounts);
      const krwIds = [];
      const usdIds = [];
      rawOrder.forEach((aid) => {
        const q = String(raw.accounts[aid]?.meta?.quote || "KRW").toUpperCase();
        if (q === "USD") usdIds.push(aid);
        else krwIds.push(aid);
      });
      return {
        generated_at_kst: raw.generated_at_kst,
        assetOrder: [...krwIds, ...usdIds],
        defaultAsset: raw.default_asset || "sol",
        accounts: raw.accounts,
      };
    }
    // Legacy v1 single-SOL payload fallback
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
      assetOrder: ["sol"],
      defaultAsset: "sol",
      accounts: {
        sol: { ...raw, meta: solMeta },
      },
    };
  }

  // =========================================================================
  // 1. TOP HERO SCOREBOARD: Prominent Scores + Unified Account Selector
  // =========================================================================
  function selectAsset(target) {
    if (!target || target === state.selectedAsset) return;
    state.selectedAsset = target;
    state.expandedRunIds.clear();
    state.briefingVisibleCount = 10;
    try {
      localStorage.setItem("quant_trader_selected_asset", target);
    } catch (_) {}
    renderSelectedAccount();
  }

  function renderScoreboard() {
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

    document.querySelectorAll("[data-select-asset]").forEach((btn) => {
      btn.addEventListener("click", () => {
        selectAsset(btn.dataset.selectAsset);
      });
    });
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

  function getMarketHoursInfo(acc) {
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

  function renderSelectedHeader(acc) {
    const meta = acc.meta || {};
    const m = acc.market || {};
    const s = acc.summary || {};
    const dec = acc.latest_briefing?.decision || {};
    const rawModel = acc.current_model || s.current_model || dec.model_name || "quant-adaptive-v4";

    const modelLabelMap = {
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

  function compute24hVsHold(acc) {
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

  function renderKpis(acc) {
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

    // Card 2: Cumulative Alpha & Monetary vs-Hold Diff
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

    // Card 3: Rolling 24H Alpha & Monetary vs-Hold Diff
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

    // Position Card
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

    // Risk & Cost Scorecard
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
    $("kpi-cost-split").textContent = `수수료 ${fmtMoney(feesVal, acc)} · 슬리피지 ${fmtMoney(slipVal, acc)}`;

    const realEl = $("kpi-realized");
    realEl.textContent = fmtMoney(s.realized_pnl_krw, acc, true);
    realEl.className = `num-display mini-val ${signClass(s.realized_pnl_krw)}`;

    if (Number(s.run_count) >= 48 && s.sharpe_ratio !== null) {
      $("kpi-sharpe").textContent = `연환산 샤프 ${Number(s.sharpe_ratio).toFixed(2)}`;
    } else {
      $("kpi-sharpe").textContent = `샤프 ${s.run_count}/48회 축적 중`;
    }
  }

  function renderIndicators(acc) {
    const ind = acc.indicators;
    const meta = acc.meta || {};
    const dna = ind.chart_dna || null;
    const adapt = ind.adaptive_meta || null;

    // Chart DNA & Adaptive Meta-Blending Panel (quant-adaptive-v4)
    const dnaPanel = $("dna-panel");
    if (dnaPanel) {
      if (dna && adapt) {
        dnaPanel.classList.remove("hidden");
        const wp = adapt.weights_pct || { trend: 34, meanrev: 33, defense: 33 };
        const ms = adapt.module_scores || {};
        const wf = adapt.walkforward || {};
        $("dna-profile-sub").textContent =
          `${meta.name || meta.short_name} 기준 ${dna.bars_per_day}봉/일 · EMA ${dna.ema_fast_bars}/${dna.ema_mid_bars}/${dna.ema_macro_bars} · 70% DNA + 30% WF`;
        $("dna-summary-badge").textContent = adapt.hard_defense
          ? `하드 방어 발동 · ${dna.dna_label_kr || "하락 방어"}`
          : `${dna.dna_label_kr || ind.regime_kr || "-"}`;

        $("dna-bar-trend").style.width = `${Math.max(2, Number(wp.trend || 0))}%`;
        $("dna-bar-meanrev").style.width = `${Math.max(2, Number(wp.meanrev || 0))}%`;
        $("dna-bar-defense").style.width = `${Math.max(2, Number(wp.defense || 0))}%`;

        const fmtMod = (v) => (v === undefined ? "" : ` (${v > 0 ? "+" : ""}${Number(v).toFixed(0)}점)`);
        $("dna-pct-trend").textContent = `${Number(wp.trend || 0).toFixed(1)}%${fmtMod(ms.trend)}`;
        $("dna-pct-meanrev").textContent = `${Number(wp.meanrev || 0).toFixed(1)}%${fmtMod(ms.meanrev)}`;
        $("dna-pct-defense").textContent = `${Number(wp.defense || 0).toFixed(1)}%${fmtMod(ms.defense)}`;

        $("dna-er-adx").textContent = `ER ${Number(dna.kaufman_er).toFixed(2)} · ADX ${Number(dna.adx14).toFixed(1)}`;
        $("dna-er-sub").textContent = `거시 기울기 ${Number(dna.macro_slope_atr) >= 0 ? "+" : ""}${Number(dna.macro_slope_atr).toFixed(2)} ATR`;

        const ac1 = Number(dna.rolling_ac1 || 0);
        const ac3 = Number(dna.rolling_ac3 || 0);
        $("dna-ac").textContent = `${ac1 >= 0 ? "+" : ""}${ac1.toFixed(2)} / ${ac3 >= 0 ? "+" : ""}${ac3.toFixed(2)}`;
        $("dna-ac-sub").textContent = ac1 >= 0.04 ? "추세 지속 성향 (+AC)" : ac1 <= -0.04 ? "평균회귀 진동 성향 (-AC)" : "중립 랜덤워크 구간";

        const volKr = { high: "고변동 경계", low: "저변동 횡보", normal: "보통 변동성" }[dna.vol_bucket] || dna.vol_bucket;
        $("dna-vol-cap").textContent = `${Number(dna.atr_percentile).toFixed(0)}%ile · 상한 ${Number(dna.dynamic_max_exposure_pct).toFixed(0)}%`;
        $("dna-vol-sub").textContent = `${volKr} · BB폭 Z ${Number(dna.bb_width_zscore) >= 0 ? "+" : ""}${Number(dna.bb_width_zscore).toFixed(2)}`;

        const wfDeltaPct = Number(wf.wf_delta || 0) * 100;
        const wfDir = wfDeltaPct > 0.5 ? `추세 +${wfDeltaPct.toFixed(1)}%p` : wfDeltaPct < -0.5 ? `회귀 +${Math.abs(wfDeltaPct).toFixed(1)}%p` : "중립 0.0%p";
        $("dna-session-wf").textContent = dna.session_label_kr || "-";
        $("dna-wf-sub").textContent = `WF ${wfDir} (${wf.bars_tested || 0}봉 · 추세 ${fmtPct(wf.trend_ret_pct)} vs 회귀 ${fmtPct(wf.meanrev_ret_pct)})`;
      } else {
        dnaPanel.classList.add("hidden");
      }
    }

    const qScore = Number(ind.quant_score || 0);
    const qEl = $("ind-qscore");
    qEl.textContent = `${qScore > 0 ? "+" : ""}${qScore.toFixed(1)}점`;
    qEl.className = `num-display ind-val ${signClass(qScore)}`;
    const qFill = $("gauge-qscore");
    const qPct = Math.min(50, (Math.abs(qScore) / 100) * 50);
    if (qScore >= 0) {
      qFill.style.left = "50%";
      qFill.style.width = `${qPct}%`;
      qFill.style.background = "var(--pos)";
    } else {
      qFill.style.left = `${50 - qPct}%`;
      qFill.style.width = `${qPct}%`;
      qFill.style.background = "var(--neg)";
    }
    $("ind-ob").textContent = `스프레드 ${Number(ind.spread_bps || acc.market.spread_bps || 0).toFixed(1)} bp`;

    const rsi = Number(ind.rsi14 || 50);
    $("ind-rsi").textContent = rsi.toFixed(1);
    $("gauge-rsi").style.left = `${Math.max(2, Math.min(98, rsi))}%`;
    let rsiNote = "중립 구간";
    if (rsi >= 70) rsiNote = "단기 과열 경계";
    else if (rsi <= 35) rsiNote = "단기 과매도 구간";
    else if (rsi > ind.rsi14_prev) rsiNote = `상승 전환 (직전 ${ind.rsi14_prev})`;
    else rsiNote = `완만 둔화 (직전 ${ind.rsi14_prev})`;
    $("ind-rsi-note").textContent = rsiNote;

    const fastAlign = ind.fast_alignment || ind.ema_alignment;
    $("ind-trend").textContent = `${alignLabel(fastAlign)} / 4h ${htfLabel(ind.htf_trend)}`;
    if (dna && dna.ema_fast && dna.ema_mid) {
      $("ind-ema13").textContent = `EMA${dna.ema_fast_bars}/${dna.ema_mid_bars} ${fmtAxisMoney(dna.ema_fast, acc)} / ${fmtAxisMoney(dna.ema_mid, acc)}`;
      $("ind-ema5").textContent = `EMA${dna.ema_macro_bars} ${fmtMoney(dna.ema_macro, acc)}`;
    } else {
      $("ind-ema13").textContent = ind.ema13 ? `EMA13 ${fmtMoney(ind.ema13, acc)}` : `EMA21 ${fmtMoney(ind.ema21, acc)}`;
      $("ind-ema5").textContent = ind.ema5 ? `EMA5 ${fmtMoney(ind.ema5, acc)}` : `EMA9 ${fmtMoney(ind.ema9, acc)}`;
    }

    const macdEl = $("ind-macd");
    macdEl.textContent = `${ind.macd_hist >= 0 ? "+" : ""}${Number(ind.macd_hist).toFixed(2)}`;
    macdEl.className = `num-display ind-val ${signClass(ind.macd_hist)}`;
    $("ind-macd-note").textContent = ind.macd_hist_delta >= 0 ? "히스토그램 개선" : "히스토그램 둔화";
    $("ind-macd-line").textContent = `Line ${Number(ind.macd_line).toFixed(1)} / Sig ${Number(ind.macd_signal).toFixed(1)}`;

    const vwapDist = ind.dist_from_vwap12_pct !== undefined ? ind.dist_from_vwap12_pct : ind.dist_from_vwap_pct;
    const vwapPrice = ind.vwap_12h !== undefined ? ind.vwap_12h : ind.vwap_24h;
    const vwapEl = $("ind-vwap");
    vwapEl.textContent = fmtPct(vwapDist);
    vwapEl.className = `num-display ind-val ${signClass(vwapDist)}`;
    $("ind-vwap-price").textContent = `기준가 ${fmtMoney(vwapPrice, acc)}`;
    $("ind-vol").textContent = `거래량 평균 대비 ${Number(ind.volume_ratio_24h).toFixed(2)}x`;

    $("ind-bb").textContent = `%B ${Number(ind.bb_percent_b).toFixed(2)}`;
    $("ind-atr").textContent = `1h ATR ${Number(ind.atr14_pct).toFixed(2)}%`;
    $("ind-candles-count").textContent = `누적 1h 봉 ${(meta.candles_accumulated || acc.candles_recent?.length || 0).toLocaleString("ko-KR")}개`;
    const costSplitSub = $("ind-cost-split-sub");
    if (costSplitSub) {
      costSplitSub.textContent = `거래량 ${Number(ind.volume_ratio_24h).toFixed(2)}x`;
    }

    const quickBar = $("quick-ind-items");
    if (quickBar) {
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
  }

  function renderLatestBriefing(acc) {
    const b = acc.latest_briefing;
    const dec = b.decision;
    const s = acc.summary;
    const meta = acc.meta || {};
    const spot = Number(acc.market.spot_price);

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
    $("pos-avg-entry").textContent = Number(s.avg_entry_price_krw) > 0 ? fmtMoney(s.avg_entry_price_krw, acc) : "-";
    $("pos-sl").textContent = s.stop_loss_price_krw ? fmtMoney(s.stop_loss_price_krw, acc) : "-";
    $("pos-tp").textContent = s.take_profit_price_krw ? fmtMoney(s.take_profit_price_krw, acc) : "-";
    $("pos-cash").textContent = fmtMoney(s.cash_krw, acc);

    const peekEl = $("briefing-pos-peek-txt");
    const barWrap = $("bracket-bar-wrap");
    if (hasPos) {
      const sl = Number(s.stop_loss_price_krw);
      const tp = Number(s.take_profit_price_krw);
      const entry = Number(s.avg_entry_price_krw);
      const span = Math.max(0.0001, tp - sl);
      const entryPct = Math.max(4, Math.min(96, ((entry - sl) / span) * 100));
      const spotPct = Math.max(2, Math.min(98, ((spot - sl) / span) * 100));
      $("bracket-entry-mark").style.left = `${entryPct.toFixed(1)}%`;
      $("bracket-spot-dot").style.left = `${spotPct.toFixed(1)}%`;
      $("bracket-sl-lbl").textContent = `SL ${fmtAxisMoney(sl, acc)}`;
      $("bracket-entry-lbl").textContent = `평단 ${fmtAxisMoney(entry, acc)}`;
      $("bracket-tp-lbl").textContent = `TP ${fmtAxisMoney(tp, acc)}`;
      const toTpPct = ((tp / spot) - 1) * 100;
      const toSlPct = ((sl / spot) - 1) * 100;
      $("bracket-status").textContent = `손절 ${toSlPct.toFixed(1)}% · 익절 +${toTpPct.toFixed(1)}%`;
      if (peekEl) {
        peekEl.textContent = `평단 ${fmtAxisMoney(entry, acc)} · SL ${fmtAxisMoney(sl, acc)} · TP ${fmtAxisMoney(tp, acc)}`;
      }
      barWrap.classList.remove("hidden");
    } else {
      $("bracket-status").textContent = "보유 포지션 없음";
      if (peekEl) {
        peekEl.textContent = `전액 현금 관망 중 (${fmtMoney(s.cash_krw, acc)})`;
      }
      barWrap.classList.add("hidden");
    }
  }

  // =========================================================================
  // 2. STRATEGY VERSION CHANGE DETECTION & 1:1 PIXEL SVG CHART ENGINE
  // =========================================================================
  function getVersionChanges(acc) {
    if (Array.isArray(acc.version_changes) && acc.version_changes.length) {
      return acc.version_changes;
    }
    // Client-side fallback detection for legacy dashboard payloads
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

  function getStrategyMilestones(acc) {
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

  function parsePointTimeMs(p) {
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

  function getAssetEmaMeta(acc) {
    const dna = acc?.indicators?.chart_dna || {};
    const meta = acc?.meta || {};
    return {
      fastBars: dna.ema_fast_bars || meta.ema_fast_bars || 5,
      midBars: dna.ema_mid_bars || meta.ema_mid_bars || 13,
      macroBars: dna.ema_macro_bars || meta.ema_macro_bars || null,
    };
  }

  function renderChart() {
    const acc = currentAccount();
    if (!acc) return;

    const svg = $("main-chart-svg");
    const stage = $("chart-stage");
    const legendEl = $("chart-legend");
    const tooltip = $("chart-tooltip");
    const overlayBar = $("overlay-toggles");
    if (!stage || stage.clientWidth < 40) return;
    tooltip.classList.add("hidden");

    overlayBar.classList.toggle("hidden", state.chartMode !== "price");

    const rect = stage.getBoundingClientRect();
    const W = Math.max(280, Math.round(rect.width || 760));
    const H = Math.max(260, Math.round(rect.height || 355));
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    svg.removeAttribute("preserveAspectRatio");

    const isNarrow = W < 520;
    const pad = { top: 26, right: isNarrow ? 78 : 92, bottom: 28, left: 16 };
    const plotW = Math.max(100, W - pad.left - pad.right);

    const styles = getComputedStyle(document.documentElement);
    const colorStrategy = styles.getPropertyValue("--accent-strategy").trim();
    const colorMint = styles.getPropertyValue("--accent-mint").trim();
    const colorBenchmark = styles.getPropertyValue("--accent-benchmark").trim();
    const colorVwap = styles.getPropertyValue("--accent-vwap").trim();
    const colorReset = styles.getPropertyValue("--accent-reset").trim() || "hsl(266, 76%, 56%)";
    const colorVersion = styles.getPropertyValue("--accent-version").trim();
    const colorPos = styles.getPropertyValue("--pos").trim();
    const colorNeg = styles.getPropertyValue("--neg").trim();
    const colorGrid = styles.getPropertyValue("--border-hairline").trim();
    const colorMuted = styles.getPropertyValue("--ink-muted").trim();
    const colorInk = styles.getPropertyValue("--ink-primary").trim();

    const fontStack = "Paperlogy, -apple-system, sans-serif";
    const xTickCount = isNarrow ? 3 : 5;
    const versionChanges = getVersionChanges(acc);
    const milestones = getStrategyMilestones(acc);
    const resetMilestone = milestones.find((m) => m.eventType === "reset");
    const currentModel = acc.current_model || acc.summary?.current_model || acc.latest_briefing?.decision?.model_name || "quant-adaptive-v4";
    const milestoneLegendHtml = `
      ${resetMilestone ? `<span class="legend-item"><span class="legend-swatch reset"></span>리셋 (${shortKst(resetMilestone.time_kst)})</span>` : ""}
      ${versionChanges.length ? `<span class="legend-item"><span class="legend-swatch version"></span>전략 전환</span>` : ""}
      <span class="legend-item"><span class="legend-swatch" style="background:${colorVersion};height:6px;width:6px;border-radius:50%"></span>${escapeHtml(currentModel)}</span>
    `;

    // -------------------------------------------------------------------------
    // MODE 1 (DEFAULT): Accumulated OHLC Candlesticks + Asset-Calibrated v4 Overlays + RSI/MACD Sub-Chart
    // -------------------------------------------------------------------------
    if (state.chartMode === "price") {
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

      // Map executed trades & strategy model from series onto candle hour keys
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

      // Split vertical space: Top 71% Price+Overlays, Gap 16px, Bottom 25% RSI(14)+MACD Histogram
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
      // Prevent horizontal overlap on narrow mobile screens even at 240 candles
      const candleW = step < 2.4 ? Math.max(0.9, step * 0.76) : Math.max(1.8, Math.min(10, step * 0.64));
      const wickW = step < 2.2 ? 0.85 : 1.2;

      // Background Regime Shading (palette-safe mint for trend, cool slate for defense, clear for meanrev)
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

      // Main grid
      let gridSvg = "";
      for (let t = 0; t <= 4; t++) {
        const v = minV + ((maxV - minV) * t) / 4;
        const y = yFor(v);
        gridSvg += `<line x1="${pad.left}" y1="${y.toFixed(1)}" x2="${W - pad.right}" y2="${y.toFixed(1)}" stroke="${colorGrid}" stroke-width="1" />`;
        gridSvg += `<text x="${(W - pad.right + 8).toFixed(1)}" y="${(y + 3.5).toFixed(1)}" text-anchor="start" fill="${colorMuted}" font-family="${fontStack}" font-weight="500" font-size="10.5">${fmtAxisMoney(v, acc)}</text>`;
      }

      // Bollinger Band shaded ribbon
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

      // Candlesticks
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

      // Asset-Calibrated EMA Fast / Mid / Macro & 12h VWAP lines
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

      // SL/TP & Live Spot Right-Axis Pills with anti-overlap spacing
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

      // Trade markers on candles
      let markersSvg = "";
      pts.forEach((p, i) => {
        if (p.executed_sides.includes("BUY")) markersSvg += buildMarkerSvg(xFor(i), yFor(p.low) + 9, "BUY", colorPos, colorNeg);
        if (p.executed_sides.includes("SELL")) markersSvg += buildMarkerSvg(xFor(i), yFor(p.high) - 9, "SELL", colorPos, colorNeg);
      });

      // Sub-chart: RSI(14) line + Fast MACD Histogram bars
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

      // Strategy Reset & Version Transition Vertical Lines (spanning main + subchart)
      const versionSvg = buildVersionMarkersSvg(pts, milestones, xFor, pad.top, subBottom, colorVersion, colorReset, fontStack, pad.left, W - pad.right, isNarrow);

      // X-axis labels at very bottom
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
      return;
    }

    const plotH = Math.max(120, H - pad.top - pad.bottom);
    const pillMinY = pad.top + 10;
    const pillMaxY = pad.top + plotH - 10;

    // -------------------------------------------------------------------------
    // MODE 2: Equity Curve vs Buy & Hold (+ Reset & Strategy Version Markers)
    // -------------------------------------------------------------------------
    if (state.chartMode === "equity") {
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
      const endPill = buildAxisPill(
        W - pad.right + 4,
        yFor(lastPt.equity_krw),
        fmtAxisMoney(lastPt.equity_krw, acc, true),
        colorStrategy,
        W,
        pillMinY,
        pillMaxY
      );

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
      return;
    }

    // -------------------------------------------------------------------------
    // MODE 3: Quant Score (-100..+100) + RSI(14) + Reset & Strategy Version Markers
    // -------------------------------------------------------------------------
    if (state.chartMode === "signal") {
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
      const scorePill = buildAxisPill(
        W - pad.right + 4,
        yScore(lastS.score),
        `${lastS.score > 0 ? "+" : ""}${lastS.score.toFixed(0)}점`,
        colorStrategy,
        W,
        pillMinY,
        pillMaxY
      );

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
      return;
    }

    // -------------------------------------------------------------------------
    // MODE 4: Adaptive Strategy Blend Weight Evolution (100% Stacked Area Chart)
    // -------------------------------------------------------------------------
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

    // Stacked layers from bottom to top: Defense -> MeanRev -> Trend (total 100%)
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

  function bindChartHover(svgW, points, xFor, yForPoint, tooltipHtmlFn) {
    const capture = $("hover-capture");
    const vline = $("hover-vline");
    const hline = $("hover-hline");
    const dot = $("hover-dot");
    const tooltip = $("chart-tooltip");
    const stage = $("chart-stage");
    if (!capture || !points.length) return;

    const svg = $("main-chart-svg");
    const onMove = (evt) => {
      const rect = svg.getBoundingClientRect();
      const relX = ((evt.clientX - rect.left) / rect.width) * svgW;
      let bestIdx = 0;
      let bestDist = Infinity;
      for (let i = 0; i < points.length; i++) {
        const d = Math.abs(xFor(i) - relX);
        if (d < bestDist) {
          bestDist = d;
          bestIdx = i;
        }
      }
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

      const stageRect = stage.getBoundingClientRect();
      const px = (cx / svgW) * stageRect.width;
      const tipW = tooltip.offsetWidth || 215;
      const leftPos = px + 16 + tipW > stageRect.width - 80 ? Math.max(10, px - tipW - 16) : px + 16;
      tooltip.style.left = `${leftPos}px`;
      tooltip.style.top = "12px";
    };

    const onLeave = () => {
      vline.setAttribute("visibility", "hidden");
      if (hline) hline.setAttribute("visibility", "hidden");
      dot.setAttribute("visibility", "hidden");
      tooltip.classList.add("hidden");
    };

    capture.addEventListener("pointermove", onMove);
    capture.addEventListener("pointerleave", onLeave);
  }

  function renderBriefingFeed(acc) {
    const container = $("briefing-feed");
    const moreWrap = $("feed-more-wrap");
    const moreBtn = $("btn-load-more");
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

    container.querySelectorAll("[data-toggle-run]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = Number(btn.dataset.toggleRun);
        if (state.expandedRunIds.has(id)) state.expandedRunIds.delete(id);
        else state.expandedRunIds.add(id);
        renderBriefingFeed(currentAccount());
      });
    });
  }

  function resolveTradePost24h(trade, acc) {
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

  function renderPost24hBadge(p24, acc) {
    if (!p24 || p24.status !== "evaluated") {
      return `<span class="verdict-badge is-pending">24H 대기</span>`;
    }
    const edgeTxt = `${p24.edge_pct >= 0 ? "+" : ""}${Number(p24.edge_pct).toFixed(1)}%`;
    const tip = `24H 후 종가 ${fmtMoney(p24.price_24h, acc)} (${fmtPct(p24.move_pct)}) · ${p24.time_kst || ""}`;
    return `<span class="verdict-badge is-${p24.verdict || "neutral"}" title="${escapeHtml(tip)}">${escapeHtml(p24.label)} ${edgeTxt}</span>`;
  }

  function renderTradesTable(acc) {
    const tbody = $("trades-tbody");
    const cardsEl = $("trades-cards");
    const sumBar = $("trade-post24-summary");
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

  function computeVersionPerformanceClient(acc) {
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

  function renderVersionPerformance(acc) {
    const tbody = $("version-perf-tbody");
    const cardsEl = $("version-perf-cards");
    const subEl = $("version-perf-sub");
    if (!tbody || !cardsEl) return;

    const rows = Array.isArray(acc.version_performance) && acc.version_performance.length
      ? acc.version_performance
      : computeVersionPerformanceClient(acc);
    const meta = acc.meta || {};
    if (subEl) {
      subEl.textContent = `${meta.name || meta.short_name} 계좌 · 버전 전환 구간별 독립 복리 수익률 (${rows.length}개 구간)`;
    }

    if (!rows.length) {
      const emptyMsg = "버전별 누적 성과 데이터가 아직 없습니다.";
      tbody.innerHTML = `<tr><td colspan="8" class="empty-state">${emptyMsg}</td></tr>`;
      cardsEl.innerHTML = `<div class="empty-state">${emptyMsg}</div>`;
      return;
    }

    tbody.innerHTML = rows
      .map((r) => {
        const wrTxt = r.win_rate_pct !== null && r.win_rate_pct !== undefined
          ? `${Number(r.win_rate_pct).toFixed(0)}% (${r.winning_trades}/${r.closed_trades})`
          : "-";
        return `
          <tr>
            <td>
              <span class="ver-badge ${r.is_current ? "is-current" : ""}">${escapeHtml(r.version)}${r.is_current ? " · 가동중" : ""}</span>
            </td>
            <td class="mono">${escapeHtml(shortKst(r.start_kst))} ~ ${escapeHtml(shortKst(r.end_kst))} <span style="color:var(--ink-muted)">(${r.runs}회)</span></td>
            <td class="num ${signClass(r.return_pct)}">${fmtPct(r.return_pct)}</td>
            <td class="num ${signClass(r.benchmark_return_pct)}">${fmtPct(r.benchmark_return_pct)}</td>
            <td class="num ${signClass(r.alpha_pp)}"><strong>${fmtPct(r.alpha_pp, true, "%p")}</strong></td>
            <td class="num"><span class="${Number(r.mdd_pct) < 0 ? "is-neg" : ""}">${fmtPct(r.mdd_pct, false)}</span> <span style="color:var(--ink-muted)">(${fmtPct(r.bh_mdd_pct, false)})</span></td>
            <td class="num">${r.trades_count}건 · ${wrTxt}</td>
            <td class="num">${Number(r.avg_exposure_pct).toFixed(1)}% · ${fmtMoney(r.total_cost_krw, acc)}</td>
          </tr>
        `;
      })
      .join("");

    cardsEl.innerHTML = rows
      .map((r) => {
        const wrTxt = r.win_rate_pct !== null && r.win_rate_pct !== undefined
          ? `${Number(r.win_rate_pct).toFixed(0)}% (${r.winning_trades}/${r.closed_trades})`
          : "-";
        return `
          <article class="m-trade-card">
            <div class="m-trade-top">
              <div class="m-trade-left">
                <span class="ver-badge ${r.is_current ? "is-current" : ""}">${escapeHtml(r.version)}${r.is_current ? " · 가동중" : ""}</span>
                <strong class="num-display ${signClass(r.alpha_pp)}">Alpha ${fmtPct(r.alpha_pp, true, "%p")}</strong>
              </div>
              <span class="mono m-trade-time">${r.runs}회</span>
            </div>
            <div class="m-trade-grid num-display">
              <div class="m-trade-kv"><span>구간</span><strong>${escapeHtml(shortKst(r.start_kst))}~</strong></div>
              <div class="m-trade-kv"><span>전략 / B&amp;H</span><strong class="${signClass(r.return_pct)}">${fmtPct(r.return_pct)} / ${fmtPct(r.benchmark_return_pct)}</strong></div>
              <div class="m-trade-kv"><span>MDD (B&amp;H)</span><strong>${fmtPct(r.mdd_pct, false)} (${fmtPct(r.bh_mdd_pct, false)})</strong></div>
              <div class="m-trade-kv"><span>거래 · 승률</span><strong>${r.trades_count}건 · ${wrTxt}</strong></div>
            </div>
          </article>
        `;
      })
      .join("");
  }

  function switchView(target) {
    if (!target) return;
    state.activeView = target;
    document.querySelectorAll("[data-view-tab]").forEach((btn) => {
      const active = btn.dataset.viewTab === target;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-selected", String(active));
    });
    ["overview", "indicators", "history", "rules"].forEach((name) => {
      const el = $(`view-${name}`);
      if (el) el.classList.toggle("hidden", name !== target);
    });
    if (target === "overview" && currentAccount()) {
      requestAnimationFrame(() => renderChart());
    }
  }

  function switchBriefSubTab(target) {
    state.briefSubTab = target;
    document.querySelectorAll("[data-brief-tab]").forEach((btn) => {
      const active = btn.dataset.briefTab === target;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-selected", String(active));
    });
    ["factors", "notes"].forEach((name) => {
      const el = $(`brief-panel-${name}`);
      if (el) el.classList.toggle("hidden", name !== target);
    });
  }

  function renderSelectedAccount() {
    const acc = currentAccount();
    if (!acc) return;
    renderPortfolioStrip();
    renderScoreboard();
    renderSelectedHeader(acc);
    renderKpis(acc);
    renderIndicators(acc);
    renderLatestBriefing(acc);
    renderChart();
    renderBriefingFeed(acc);
    renderTradesTable(acc);
    renderVersionPerformance(acc);
  }

  async function loadDashboardData() {
    const refreshBtn = $("refresh-btn");
    const refreshLabel = $("refresh-label");
    refreshBtn.disabled = true;
    if (refreshLabel) refreshLabel.textContent = "갱신 중";
    try {
      const resp = await fetch(`data/dashboard.json?t=${Date.now()}`, { cache: "no-store" });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const raw = await resp.json();
      const norm = normalizePayload(raw);
      state.rawPayload = raw;
      state.accounts = norm.accounts;
      state.assetOrder = norm.assetOrder;

      const savedAsset = (() => {
        try {
          return localStorage.getItem("quant_trader_selected_asset");
        } catch (_) {
          return null;
        }
      })();
      if (savedAsset && state.accounts[savedAsset]) {
        state.selectedAsset = savedAsset;
      } else if (!state.accounts[state.selectedAsset]) {
        state.selectedAsset = norm.defaultAsset;
      }

      renderSelectedAccount();
    } catch (err) {
      const banner = $("status-banner");
      banner.innerHTML = `<strong>데이터 로드 대기 중:</strong> 시뮬레이션 데이터를 불러오지 못했습니다 (${escapeHtml(err.message)}). 잠시 후 새로고침해 주세요.`;
      banner.classList.remove("hidden");
    } finally {
      refreshBtn.disabled = false;
      if (refreshLabel) refreshLabel.textContent = "새로고침";
    }
  }

  function wireEvents() {
    const savedPalette = (() => {
      try {
        return localStorage.getItem("sol_trader_palette") || "kr";
      } catch (_) {
        return "kr";
      }
    })();
    applyPalette(savedPalette);

    document.querySelectorAll("[data-palette-choice]").forEach((btn) => {
      btn.addEventListener("click", () => applyPalette(btn.dataset.paletteChoice));
    });

    $("refresh-btn").addEventListener("click", loadDashboardData);

    // Primary Section View Tabs
    document.querySelectorAll("[data-view-tab]").forEach((btn) => {
      btn.addEventListener("click", () => switchView(btn.dataset.viewTab));
    });

    // Quick-Jump Links ("상세 지표 ->", "포지션 상세 ->")
    document.querySelectorAll("[data-jump-view]").forEach((btn) => {
      btn.addEventListener("click", () => switchView(btn.dataset.jumpView));
    });

    // Briefing Card Mini Sub-Tabs ("핵심 근거" | "리스크 · 관전")
    document.querySelectorAll("[data-brief-tab]").forEach((btn) => {
      btn.addEventListener("click", () => switchBriefSubTab(btn.dataset.briefTab));
    });

    // Chart Mode Tabs
    document.querySelectorAll("[data-chart-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.chartMode = btn.dataset.chartMode;
        document.querySelectorAll("[data-chart-mode]").forEach((b) => {
          const active = b === btn;
          b.classList.toggle("active", active);
          b.setAttribute("aria-selected", String(active));
        });
        if (currentAccount()) renderChart();
      });
    });

    // Range Selector (default to 3D on mobile so candlesticks stay crisp and readable)
    if (window.innerWidth <= 760) {
      state.range = "72";
      document.querySelectorAll("[data-range]").forEach((b) => b.classList.toggle("active", b.dataset.range === "72"));
    }
    document.querySelectorAll("[data-range]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.range = btn.dataset.range;
        document.querySelectorAll("[data-range]").forEach((b) => b.classList.toggle("active", b === btn));
        if (currentAccount()) renderChart();
      });
    });

    // Strategy Indicator Overlay Chips
    document.querySelectorAll("[data-overlay]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const key = btn.dataset.overlay;
        state.overlays[key] = !state.overlays[key];
        btn.classList.toggle("active", state.overlays[key]);
        if (currentAccount()) renderChart();
      });
    });

    // History Sub-Tabs ("시간별 브리핑" | "체결 원장")
    document.querySelectorAll("[data-ledger-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const target = btn.dataset.ledgerTab;
        document.querySelectorAll("[data-ledger-tab]").forEach((b) => {
          const active = b === btn;
          b.classList.toggle("active", active);
          b.setAttribute("aria-selected", String(active));
        });
        ["briefings", "trades"].forEach((name) => {
          $(`panel-${name}`).classList.toggle("hidden", name !== target);
        });
        $("briefing-filters").classList.toggle("hidden", target !== "briefings");
      });
    });

    // Briefing Filters
    document.querySelectorAll("[data-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.briefingFilter = btn.dataset.filter;
        state.briefingVisibleCount = 10;
        document.querySelectorAll("[data-filter]").forEach((b) => b.classList.toggle("active", b === btn));
        if (currentAccount()) renderBriefingFeed(currentAccount());
      });
    });

    // Briefing Load More Pagination
    const loadMoreBtn = $("btn-load-more");
    if (loadMoreBtn) {
      loadMoreBtn.addEventListener("click", () => {
        state.briefingVisibleCount += 15;
        if (currentAccount()) renderBriefingFeed(currentAccount());
      });
    }

    // 1:1 Pixel SVG ResizeObserver
    const stage = $("chart-stage");
    if (typeof ResizeObserver !== "undefined" && stage) {
      const ro = new ResizeObserver(() => {
        if (!currentAccount() || state.activeView !== "overview") return;
        clearTimeout(state.resizeTimer);
        state.resizeTimer = setTimeout(() => renderChart(), 50);
      });
      ro.observe(stage);
    } else {
      window.addEventListener("resize", () => {
        if (currentAccount() && state.activeView === "overview") renderChart();
      });
    }
  }

  document.addEventListener("DOMContentLoaded", () => {
    wireEvents();
    loadDashboardData();
  });
})();
