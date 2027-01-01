/* Split dashboard JSON loader with per-account on-demand caching and fallback */

import { state } from "./state.js";

const inflightDetails = new Map();

function buildDetailUrl(assetId) {
  const tpl = state.detailPathTemplate || "data/accounts/{asset_id}.json";
  const path = tpl.replace("{asset_id}", encodeURIComponent(assetId));
  const bust = state.detailVersion ? encodeURIComponent(state.detailVersion) : String(Date.now());
  return `${path}?t=${bust}`;
}

function mergeDetailIntoAccount(assetId, detail) {
  const acc = state.accounts[assetId];
  if (!acc || !detail) return;
  acc.series = Array.isArray(detail.series) ? detail.series : [];
  acc.candles_recent = Array.isArray(detail.candles_recent) ? detail.candles_recent : [];
  acc.briefings = Array.isArray(detail.briefings) ? detail.briefings : [];
  acc.trades = Array.isArray(detail.trades) ? detail.trades : [];
  acc._detailLoaded = true;
  acc._detailVersion = state.detailVersion;
}

export async function fetchDashboardSummary() {
  const bust = Date.now();
  try {
    const resp = await fetch(`data/dashboard_summary.json?t=${bust}`, { cache: "no-store" });
    if (resp.ok) {
      return { raw: await resp.json(), isSplit: true };
    }
  } catch (_) {
    // Fall through to legacy monolithic dashboard.json
  }
  const fallbackResp = await fetch(`data/dashboard.json?t=${bust}`, { cache: "no-store" });
  if (!fallbackResp.ok) throw new Error(`HTTP ${fallbackResp.status}`);
  return { raw: await fallbackResp.json(), isSplit: false };
}

export function ensureAccountDetail(assetId) {
  const acc = state.accounts[assetId];
  if (!acc) return Promise.resolve(null);

  if (acc._detailLoaded && acc._detailVersion === state.detailVersion) {
    return Promise.resolve(acc);
  }

  const cacheKey = `${state.detailVersion}:${assetId}`;
  if (state.detailCache.has(cacheKey)) {
    mergeDetailIntoAccount(assetId, state.detailCache.get(cacheKey));
    return Promise.resolve(acc);
  }

  if (inflightDetails.has(cacheKey)) {
    return inflightDetails.get(cacheKey);
  }

  state.detailLoading.add(assetId);
  const promise = (async () => {
    try {
      const resp = await fetch(buildDetailUrl(assetId), { cache: "no-store" });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const detail = await resp.json();
      state.detailCache.set(cacheKey, detail);
      mergeDetailIntoAccount(assetId, detail);
      return state.accounts[assetId] || null;
    } finally {
      state.detailLoading.delete(assetId);
      inflightDetails.delete(cacheKey);
    }
  })();

  inflightDetails.set(cacheKey, promise);
  return promise;
}
