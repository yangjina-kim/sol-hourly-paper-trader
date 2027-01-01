/* Rules view: per-version strategy performance comparison table & mobile cards */

import { computeVersionPerformanceClient, escapeHtml, fmtMoney, fmtPct, shortKst, signClass } from "../format.js";
import { $ } from "../state.js";

export function renderVersionPerformance(acc) {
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
