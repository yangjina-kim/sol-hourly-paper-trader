/* Indicators & Position Detail view (lazy-rendered when tab is opened) */

import { alignLabel, fmtAxisMoney, fmtMoney, fmtPct, htfLabel, signClass } from "../format.js";
import { $ } from "../state.js";

export function renderIndicators(acc) {
  const ind = acc.indicators || {};
  const meta = acc.meta || {};
  const s = acc.summary || {};
  const spot = Number(acc.market?.spot_price || 0);
  const dna = ind.chart_dna || null;
  const adapt = ind.adaptive_meta || null;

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
  $("ind-ob").textContent = `스프레드 ${Number(ind.spread_bps || acc.market?.spread_bps || 0).toFixed(1)} bp`;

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

  const feesVal = Number(s.cumulative_fees_krw || 0);
  const slipVal = Number(s.cumulative_slippage_krw || 0);
  $("kpi-cost-split").textContent = `수수료 ${fmtMoney(feesVal, acc)} · 슬리피지 ${fmtMoney(slipVal, acc)}`;

  if (Number(s.run_count) >= 48 && s.sharpe_ratio !== null) {
    $("kpi-sharpe").textContent = `연환산 샤프 ${Number(s.sharpe_ratio).toFixed(2)}`;
  } else {
    $("kpi-sharpe").textContent = `샤프 ${s.run_count}/48회 축적 중`;
  }

  const hasPos = Number(s.sol_qty) > 1e-8 && s.stop_loss_price_krw && s.take_profit_price_krw;
  $("pos-avg-entry").textContent = Number(s.avg_entry_price_krw) > 0 ? fmtMoney(s.avg_entry_price_krw, acc) : "-";
  $("pos-sl").textContent = s.stop_loss_price_krw ? fmtMoney(s.stop_loss_price_krw, acc) : "-";
  $("pos-tp").textContent = s.take_profit_price_krw ? fmtMoney(s.take_profit_price_krw, acc) : "-";
  $("pos-cash").textContent = fmtMoney(s.cash_krw, acc);

  const barWrap = $("bracket-bar-wrap");
  if (hasPos && spot > 0) {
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
    barWrap.classList.remove("hidden");
  } else {
    $("bracket-status").textContent = "보유 포지션 없음";
    barWrap.classList.add("hidden");
  }
}
