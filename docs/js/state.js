/* Shared dashboard client state and DOM lookup helpers */

export const state = {
  rawPayload: null,
  accounts: {},
  assetOrder: [],
  detailPathTemplate: "data/accounts/{asset_id}.json",
  detailVersion: "",
  detailCache: new Map(), // `${version}:${assetId}` -> detail payload
  detailLoading: new Set(),
  selectedAsset: "sol",
  activeView: "overview", // "overview" | "indicators" | "history" | "rules"
  briefSubTab: "factors", // "factors" | "notes"
  chartMode: "price", // "price" | "equity" | "signal" | "blend"
  range: "all", // "24" | "72" | "168" | "all"
  overlays: { ema: true, vwap: true, bb: true, sltp: true, regime: true },
  briefingFilter: "all",
  briefingVisibleCount: 10,
  expandedRunIds: new Set(),
  renderedViews: new Set(), // `${assetId}:${view}` for lazy rendering
  resizeTimer: null,
};

export const $ = (id) => document.getElementById(id);

export function currentAccount() {
  return state.accounts[state.selectedAsset] || Object.values(state.accounts)[0] || null;
}

export function resetRenderedViews(assetId = null) {
  if (!assetId) {
    state.renderedViews.clear();
    return;
  }
  const prefix = `${assetId}:`;
  for (const key of Array.from(state.renderedViews)) {
    if (key.startsWith(prefix)) state.renderedViews.delete(key);
  }
}
