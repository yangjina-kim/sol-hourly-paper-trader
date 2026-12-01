"""Continuous 3-Module Adaptive Blending + Conservative Walk-Forward Meta-Weighting (quant-adaptive-v4)."""

from __future__ import annotations

import math
from typing import Any

from .config import ASSETS, AssetConfig, get_asset_profile
from .market_data import Candle


def _clamp(val: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, val))


def _ema_series(values: list[float], period: int) -> list[float]:
    if not values:
        return []
    k = 2.0 / (period + 1.0)
    out = [values[0]]
    for v in values[1:]:
        out.append(v * k + out[-1] * (1.0 - k))
    return out


def _rsi_series_fast(closes: list[float], period: int = 14) -> list[float]:
    if len(closes) < 2:
        return [50.0] * len(closes)
    deltas = [closes[i] - closes[i - 1] for i in range(1, len(closes))]
    gains = [max(d, 0.0) for d in deltas]
    losses = [max(-d, 0.0) for d in deltas]
    if len(deltas) < period:
        ag = sum(gains) / len(gains)
        al = sum(losses) / len(losses)
        val = 100.0 if al == 0 else (100.0 - 100.0 / (1.0 + ag / al))
        return [50.0] * (len(closes) - 1) + [val]
    ag = sum(gains[:period]) / period
    al = sum(losses[:period]) / period
    out = [50.0] * period
    for i in range(period, len(deltas)):
        if i == period:
            out.append(100.0 if al == 0 else (100.0 - 100.0 / (1.0 + ag / al)))
        ag = (ag * (period - 1) + gains[i]) / period
        al = (al * (period - 1) + losses[i]) / period
        out.append(100.0 if al == 0 else (100.0 - 100.0 / (1.0 + ag / al)))
    if len(out) < len(closes):
        out.append(100.0 if al == 0 else (100.0 - 100.0 / (1.0 + ag / al)))
    return out[: len(closes)]


def compute_module_scores(
    *,
    spot: float,
    dna: dict[str, Any],
    rsi14: float,
    rsi14_prev: float,
    bb_b: float,
    dist_vwap12_pct: float,
    macd_hist: float,
    macd_delta: float,
    prev_macd_delta: float,
    donchian_high: float,
    donchian_low: float,
    htf_trend: str,
    vol_ratio: float,
    last_bar_bullish: bool,
    orderbook_imbalance: float,
) -> dict[str, float]:
    """Compute 3 independent normalized alpha module scores (-100..+100): Trend, MeanRev, Defense."""
    ema_fast = float(dna["ema_fast"])
    ema_fast_prev = float(dna["ema_fast_prev"])
    ema_mid = float(dna["ema_mid"])
    ema_mid_prev = float(dna["ema_mid_prev"])
    ema_macro = float(dna["ema_macro"])
    macro_slope_atr = float(dna["macro_slope_atr"])
    atr_pctile = float(dna["atr_percentile"])

    # ------------------------------------------------------------------
    # 1) TREND MODULE (-100..+100): rides persistent directional trends
    # ------------------------------------------------------------------
    t_score = 0.0
    if ema_mid > ema_macro * 1.002:
        t_score += 28.0
    elif ema_mid < ema_macro * 0.998:
        t_score -= 28.0

    if ema_fast > ema_mid:
        t_score += 16.0
    elif ema_fast < ema_mid:
        t_score -= 16.0

    if spot >= ema_mid * 0.997 and spot >= ema_macro * 0.997:
        t_score += 14.0
    elif spot < ema_mid * 0.997 and spot < ema_macro * 0.997:
        t_score -= 14.0

    t_score += _clamp(macro_slope_atr * 24.0, -18.0, 18.0)

    # Reward pullback dips inside an intact uptrend (high payoff, low chase risk)
    if ema_mid > ema_macro and spot >= ema_macro * 0.995:
        if rsi14 <= 48.0 and rsi14 >= rsi14_prev - 0.5:
            t_score += 18.0
        elif spot >= donchian_high * 0.996 and vol_ratio >= 1.15 and rsi14 < 72.0:
            t_score += 10.0
        elif rsi14 >= 78.0:
            t_score -= 12.0

    if htf_trend == "uptrend":
        t_score += 10.0
    elif htf_trend == "downtrend":
        t_score -= 10.0

    if ema_fast > ema_fast_prev and ema_mid >= ema_mid_prev:
        t_score += 6.0
    elif ema_fast < ema_fast_prev and ema_mid <= ema_mid_prev:
        t_score -= 6.0

    # ------------------------------------------------------------------
    # 2) MEAN-REVERSION MODULE (-100..+100): fades 1h overreactions
    # ------------------------------------------------------------------
    m_score = 0.0
    if rsi14 <= 33.0 and rsi14 > rsi14_prev:
        m_score += 42.0
    elif rsi14 <= 36.0:
        m_score += 24.0
    elif rsi14 <= 42.0 and rsi14 > rsi14_prev + 0.8:
        m_score += 16.0
    elif rsi14 >= 72.0:
        m_score -= 40.0
    elif rsi14 >= 65.0 and rsi14 < rsi14_prev - 0.4:
        m_score -= 26.0
    elif rsi14 >= 62.0:
        m_score -= 10.0

    if bb_b <= 0.14:
        m_score += 24.0
    elif bb_b <= 0.24 and last_bar_bullish:
        m_score += 14.0
    elif bb_b >= 0.90:
        m_score -= 24.0
    elif bb_b >= 0.80 and not last_bar_bullish:
        m_score -= 12.0

    # Buy below 12h VWAP discount; take profit above VWAP premium
    if dist_vwap12_pct <= -0.75 and (rsi14 > rsi14_prev or macd_delta > 0):
        m_score += 18.0
    elif dist_vwap12_pct <= -0.40:
        m_score += 9.0
    elif dist_vwap12_pct >= 1.20:
        m_score -= 18.0
    elif dist_vwap12_pct >= 0.65 and rsi14 < rsi14_prev:
        m_score -= 10.0

    # Fast MACD inflection confirmation (turning up from negative = strong bounce!)
    if macd_delta > 0 and prev_macd_delta > 0:
        m_score += 14.0
    elif macd_delta > 0:
        m_score += 7.0
    elif macd_delta < 0 and prev_macd_delta < 0:
        m_score -= 14.0

    if spot <= donchian_low * 1.008 and last_bar_bullish:
        m_score += 8.0
    elif spot >= donchian_high * 0.995 and rsi14 >= 64.0:
        m_score -= 8.0

    # Volume & OB confirmation
    if vol_ratio >= 1.35:
        m_score += 4.0 if last_bar_bullish else -4.0
    m_score += _clamp(orderbook_imbalance * 4.0, -2.0, 2.0)

    # ------------------------------------------------------------------
    # 3) DEFENSE MODULE (-100..+15): capital preservation in breakdowns
    # ------------------------------------------------------------------
    d_score = 0.0
    if spot < ema_macro * 0.995:
        d_score -= 34.0
    if ema_mid < ema_macro * 0.996:
        d_score -= 26.0
    if macro_slope_atr < -0.20:
        d_score += _clamp(macro_slope_atr * 45.0, -32.0, 0.0)
    if atr_pctile >= 80.0 and spot < ema_mid:
        d_score -= 16.0
    if htf_trend == "downtrend":
        d_score -= 10.0
    # Slight positive relief only when macro is clearly healthy
    if spot > ema_macro * 1.005 and ema_mid > ema_macro and macro_slope_atr > 0.15:
        d_score = 12.0

    return {
        "trend": round(_clamp(t_score, -100.0, 100.0), 1),
        "meanrev": round(_clamp(m_score, -100.0, 100.0), 1),
        "defense": round(_clamp(d_score, -100.0, 20.0), 1),
    }


def _evaluate_mini_walkforward(
    candles_1h: list[Candle],
    asset: AssetConfig,
) -> dict[str, Any]:
    """Conservative, zero-lookahead rolling mini-backtest comparing Trend vs MeanRev net of fees & slippage.

    Returns a bounded preference delta in [-0.15, +0.15]:
      > 0 favors Trend over MeanRev
      < 0 favors MeanRev over Trend
    """
    profile = get_asset_profile(asset.asset_id)
    n = len(candles_1h)
    wf_bars = profile.wf_window
    warmup = max(profile.ema_mid_bars + 5, 25)
    if n < warmup + 24:
        return {"trend_ret_pct": 0.0, "meanrev_ret_pct": 0.0, "wf_delta": 0.0, "bars_tested": 0}

    start_i = max(warmup, n - wf_bars)
    closes = [c.close for c in candles_1h]
    ema_fast = _ema_series(closes, profile.ema_fast_bars)
    ema_mid = _ema_series(closes, profile.ema_mid_bars)
    rsi_all = _rsi_series_fast(closes, 14)
    rt_cost = asset.buy_fee_rate + asset.sell_fee_rate + asset.base_slippage_rate * 2.0

    def _sim_mode(mode: str) -> tuple[float, int]:
        eq = 1.0
        pos = 0  # 0 or 1
        entry = 0.0
        held = 0
        trades = 0
        for i in range(start_i, n - 1):
            c = closes[i]
            nxt = closes[i + 1]
            if mode == "trend":
                want_long = ema_fast[i] > ema_mid[i] and c >= ema_mid[i] * 0.997
                if pos == 0 and want_long:
                    pos = 1
                    entry = c
                    held = 0
                    eq *= 1.0 - (rt_cost * 0.5)
                    trades += 1
                elif pos == 1:
                    held += 1
                    if held >= profile.min_hold_bars and (not want_long) and c < ema_mid[i] * 0.994:
                        eq *= (c / entry) * (1.0 - rt_cost * 0.5)
                        pos = 0
                        trades += 1
            else:
                if pos == 0 and rsi_all[i] <= 36.0 and rsi_all[i] > rsi_all[i - 1]:
                    pos = 1
                    entry = c
                    held = 0
                    eq *= 1.0 - (rt_cost * 0.5)
                    trades += 1
                elif pos == 1:
                    held += 1
                    unreal = (c / entry) - 1.0
                    if (held >= 2 and rsi_all[i] >= 64.0 and unreal >= 0.008) or unreal <= -0.035 or held >= 24:
                        eq *= (c / entry) * (1.0 - rt_cost * 0.5)
                        pos = 0
                        trades += 1
            if i == n - 2 and pos == 1:
                eq *= (nxt / entry) * (1.0 - rt_cost * 0.5)
                pos = 0
        return (eq - 1.0) * 100.0, trades

    t_ret, t_trd = _sim_mode("trend")
    m_ret, m_trd = _sim_mode("meanrev")

    # Conservative shrinkage: require meaningful return spread and hard-cap adjustment to +/- 15%p
    # If neither module traded at all, zero adjustment.
    if t_trd == 0 and m_trd == 0:
        wf_delta = 0.0
    else:
        spread = t_ret - m_ret
        # Smooth tanh shrinkage with max amplitude 0.15 (15%p)
        wf_delta = 0.15 * math.tanh(spread / 5.0)

    return {
        "trend_ret_pct": round(t_ret, 2),
        "meanrev_ret_pct": round(m_ret, 2),
        "trend_trades": t_trd,
        "meanrev_trades": m_trd,
        "wf_delta": round(wf_delta, 3),
        "bars_tested": n - start_i,
    }


def compute_adaptive_meta(
    *,
    candles_1h: list[Candle],
    spot: float,
    dna: dict[str, Any],
    module_scores: dict[str, float],
    asset: AssetConfig | None = None,
    prev_weights: dict[str, float] | None = None,
) -> dict[str, Any]:
    """Blend 70% structural Chart DNA weights + 30% bounded Walk-Forward calibration with EMA smoothing."""
    cfg = asset or ASSETS["sol"]
    er = float(dna["kaufman_er"])
    adx = float(dna["adx14"])
    ac1 = float(dna["rolling_ac1"])
    atr_pctile = float(dna["atr_percentile"])
    macro_slope_atr = float(dna["macro_slope_atr"])
    ema_mid = float(dna["ema_mid"])
    ema_macro = float(dna["ema_macro"])

    # 1) Structural Weights from Chart DNA (sum to 1.0)
    # Trend affinity rises with Kaufman ER, ADX, positive AC1, and positive macro alignment
    trend_raw = 0.32
    trend_raw += _clamp((er - 0.22) * 1.6, -0.16, 0.40)
    trend_raw += _clamp((adx - 20.0) / 40.0, -0.10, 0.24)
    trend_raw += _clamp(ac1 * 1.1, -0.12, 0.16)
    if ema_mid > ema_macro * 1.002 and spot >= ema_macro * 0.995:
        trend_raw += 0.18
    elif ema_mid < ema_macro * 0.996:
        trend_raw -= 0.18

    # Mean-reversion affinity rises with negative AC1 and low ER chop (suppressed in deep crash)
    meanrev_raw = 0.38
    meanrev_raw += _clamp((-ac1) * 1.4, -0.15, 0.26)
    meanrev_raw += _clamp((0.30 - er) * 1.2, -0.22, 0.22)
    if adx < 20.0:
        meanrev_raw += 0.10

    # Defense affinity rises sharply on macro breakdown + volatility storm
    defense_raw = 0.08
    if spot < ema_macro * 0.995:
        defense_raw += 0.24
    if ema_mid < ema_macro * 0.996:
        defense_raw += 0.24
    if macro_slope_atr < -0.25:
        defense_raw += _clamp((-macro_slope_atr) * 0.55, 0.0, 0.42)
    if atr_pctile >= 80.0 and spot < ema_mid:
        defense_raw += 0.18

    trend_raw = max(0.05, trend_raw)
    meanrev_raw = max(0.05, meanrev_raw)
    defense_raw = max(0.04, defense_raw)
    s_tot = trend_raw + meanrev_raw + defense_raw
    w_trend = trend_raw / s_tot
    w_meanrev = meanrev_raw / s_tot
    w_defense = defense_raw / s_tot

    # 2) Conservative Rolling Walk-Forward Calibration (Option A: bounded +/-15%p shrinkage)
    wf_info = _evaluate_mini_walkforward(candles_1h, cfg)
    wf_delta = float(wf_info["wf_delta"])
    # Shift weight strictly between Trend and MeanRev without weakening Defense
    active_pool = w_trend + w_meanrev
    if active_pool > 0.10:
        t_adj = _clamp(w_trend + wf_delta, 0.05, max(0.05, active_pool - 0.05))
        m_adj = max(0.05, active_pool - t_adj)
        w_trend, w_meanrev = t_adj, m_adj
        norm = w_trend + w_meanrev + w_defense
        w_trend, w_meanrev, w_defense = w_trend / norm, w_meanrev / norm, w_defense / norm

    # 3) Hard Defense Override (instant crash protection — bypasses smoothing delay)
    hard_defense = (
        macro_slope_atr <= -0.42
        and spot < ema_macro * 0.992
        and ema_mid < ema_macro * 0.995
    )

    # 4) EMA Weight Smoothing (alpha = 0.35) to avoid chattering while staying responsive to regime shifts
    if prev_weights and not hard_defense:
        pt = float(prev_weights.get("trend", w_trend))
        pm = float(prev_weights.get("meanrev", w_meanrev))
        pd = float(prev_weights.get("defense", w_defense))
        alpha = 0.35
        w_trend = alpha * w_trend + (1.0 - alpha) * pt
        w_meanrev = alpha * w_meanrev + (1.0 - alpha) * pm
        w_defense = alpha * w_defense + (1.0 - alpha) * pd
        norm = max(1e-6, w_trend + w_meanrev + w_defense)
        w_trend, w_meanrev, w_defense = w_trend / norm, w_meanrev / norm, w_defense / norm
    elif hard_defense:
        w_defense = max(0.68, w_defense)
        rem = 1.0 - w_defense
        w_trend = rem * 0.35
        w_meanrev = rem * 0.65

    # Round cleanly while preserving exact 1.0 sum
    wt = round(w_trend, 3)
    wm = round(w_meanrev, 3)
    wd = round(max(0.0, 1.0 - wt - wm), 3)

    blended_score = round(
        _clamp(
            wt * module_scores["trend"] + wm * module_scores["meanrev"] + wd * module_scores["defense"],
            -100.0,
            100.0,
        ),
        1,
    )

    if hard_defense or wd >= 0.45:
        dominant = "bear_crash"
        dominant_kr = "하락 방어 우세"
    elif wt >= wm:
        dominant = "bull_trend"
        dominant_kr = "추세 추종 우세"
    else:
        dominant = "range_meanrev"
        dominant_kr = "평균회귀 우세"

    return {
        "weights": {"trend": wt, "meanrev": wm, "defense": wd},
        "weights_pct": {
            "trend": round(wt * 100.0, 1),
            "meanrev": round(wm * 100.0, 1),
            "defense": round(wd * 100.0, 1),
        },
        "module_scores": module_scores,
        "blended_score": blended_score,
        "hard_defense": hard_defense,
        "dominant_regime": dominant,
        "dominant_regime_kr": dominant_kr,
        "walkforward": wf_info,
    }
