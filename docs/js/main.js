/* Dashboard entrypoint: ES module orchestration, lazy view rendering, and event delegation */

import { renderChart } from "./charts.js";
import { ensureAccountDetail, fetchDashboardSummary } from "./data.js";
import { escapeHtml, normalizePayload } from "./format.js";
import { $, currentAccount, resetRenderedViews, state } from "./state.js";
import { renderBriefingFeed, renderTradesTable, toggleBriefingItem } from "./views/history.js";
import { renderIndicators } from "./views/indicators.js";
import {
  renderKpis,
  renderLatestBriefing,
  renderPortfolioStrip,
  renderQuickIndicatorBar,
  renderScoreboard,
  renderSelectedHeader,
} from "./views/overview.js";
import { renderVersionPerformance } from "./views/rules.js";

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
    if (state.activeView === "overview") renderChart();
  }
}

function renderActiveView(acc) {
  if (!acc) return;
  const viewKey = `${state.selectedAsset}:${state.activeView}`;
  if (state.activeView === "overview") {
    renderLatestBriefing(acc);
    renderQuickIndicatorBar(acc);
    renderChart();
  } else if (state.activeView === "indicators") {
    renderIndicators(acc);
  } else if (state.activeView === "history") {
    renderBriefingFeed(acc);
    renderTradesTable(acc);
  } else if (state.activeView === "rules") {
    renderVersionPerformance(acc);
  }
  state.renderedViews.add(viewKey);
}

function loadDetailAndRefreshActive(assetId) {
  const acc = state.accounts[assetId];
  if (!acc || (acc._detailLoaded && acc._detailVersion === state.detailVersion)) return;

  ensureAccountDetail(assetId)
    .then((loadedAcc) => {
      if (!loadedAcc || state.selectedAsset !== assetId) return;
      const tradeCount = (loadedAcc.trades || []).length;
      if ($("tab-trades-count")) $("tab-trades-count").textContent = String(tradeCount);
      if ($("nav-trades-count")) $("nav-trades-count").textContent = String(tradeCount);

      if (state.activeView === "overview") {
        renderChart();
      } else if (state.activeView === "history") {
        renderBriefingFeed(loadedAcc);
        renderTradesTable(loadedAcc);
      } else if (state.activeView === "indicators") {
        renderIndicators(loadedAcc);
      } else if (state.activeView === "rules") {
        renderVersionPerformance(loadedAcc);
      }
      state.renderedViews.add(`${assetId}:${state.activeView}`);
    })
    .catch((err) => {
      if (state.selectedAsset !== assetId) return;
      const banner = $("status-banner");
      if (banner) {
        banner.innerHTML = `<strong>상세 데이터 로드 지연:</strong> 선택 계좌(${escapeHtml(assetId)})의 차트·원장 데이터를 불러오지 못했습니다 (${escapeHtml(err.message)}).`;
        banner.classList.remove("hidden");
      }
    });
}

function renderSelectedAccount({ skipPortfolio = false } = {}) {
  const acc = currentAccount();
  if (!acc) return;
  if (!skipPortfolio) renderPortfolioStrip();
  renderScoreboard();
  renderSelectedHeader(acc);
  renderKpis(acc);
  renderActiveView(acc);
  loadDetailAndRefreshActive(state.selectedAsset);
}

function selectAsset(target) {
  if (!target || target === state.selectedAsset || !state.accounts[target]) return;
  state.selectedAsset = target;
  state.expandedRunIds.clear();
  state.briefingVisibleCount = 10;
  resetRenderedViews(target);
  try {
    localStorage.setItem("quant_trader_selected_asset", target);
  } catch (_) {}
  // Portfolio totals do not change when switching selected account
  renderSelectedAccount({ skipPortfolio: true });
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

  const acc = currentAccount();
  if (!acc) return;
  const viewKey = `${state.selectedAsset}:${target}`;
  if (!state.renderedViews.has(viewKey)) {
    renderActiveView(acc);
  } else if (target === "overview") {
    requestAnimationFrame(() => renderChart());
  }
  if (target === "overview" || target === "history") {
    loadDetailAndRefreshActive(state.selectedAsset);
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

async function loadDashboardData() {
  const refreshBtn = $("refresh-btn");
  const refreshLabel = $("refresh-label");
  refreshBtn.disabled = true;
  if (refreshLabel) refreshLabel.textContent = "갱신 중";
  try {
    const { raw } = await fetchDashboardSummary();
    const norm = normalizePayload(raw);
    state.rawPayload = raw;
    state.accounts = norm.accounts;
    state.assetOrder = norm.assetOrder;
    state.detailPathTemplate = norm.detailPathTemplate;
    state.detailVersion = norm.generated_at_utc;
    resetRenderedViews();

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

  // Delegated click handler for 8-account scoreboard selector
  const scoreboardEl = $("asset-scoreboard");
  if (scoreboardEl) {
    scoreboardEl.addEventListener("click", (evt) => {
      const btn = evt.target.closest("[data-select-asset]");
      if (btn && scoreboardEl.contains(btn)) {
        selectAsset(btn.dataset.selectAsset);
      }
    });
  }

  // Delegated click handler for briefing accordion (in-place toggle, no full innerHTML rebuild)
  const briefingFeedEl = $("briefing-feed");
  if (briefingFeedEl) {
    briefingFeedEl.addEventListener("click", (evt) => {
      const btn = evt.target.closest("[data-toggle-run]");
      if (btn && briefingFeedEl.contains(btn)) {
        toggleBriefingItem(btn);
      }
    });
  }

  // Primary Section View Tabs
  document.querySelectorAll("[data-view-tab]").forEach((btn) => {
    btn.addEventListener("click", () => switchView(btn.dataset.viewTab));
  });

  // Quick-Jump Links
  document.querySelectorAll("[data-jump-view]").forEach((btn) => {
    btn.addEventListener("click", () => switchView(btn.dataset.jumpView));
  });

  // Briefing Card Mini Sub-Tabs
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

  // Range Selector (default to 3D on mobile)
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

  // History Sub-Tabs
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
