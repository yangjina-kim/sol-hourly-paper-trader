"""Time-varying Chart DNA Analyzer (quant-adaptive-v4): Kaufman ER, Wilder ADX, Rolling AC, ATR%ile & Session Context."""

from __future__ import annotations

import math
import statistics
from datetime import datetime, timezone
from typing import Any
from zoneinfo import ZoneInfo

from .config import ASSETS, AssetConfig, AssetProfile, get_asset_profile
from .market_data import Candle

KST_ZONE = ZoneInfo("Asia/Seoul")
ET_ZONE = ZoneInfo("America/New_York")


def _ema_series(values: list[float], period: int) -> list[float]:
    if not values:
        return []
    k = 2.0 / (period + 1.0)
    out = [values[0]]
    for v in values[1:]:
        out.append(v * k + out[-1] * (1.0 - k))
    return out


def compute_kaufman_er(closes: list[float], window: int = 14) -> float:
    """Kaufman Efficiency Ratio in [0, 1]: 1.0 = pure straight trend, 0.0 = pure zigzag chop."""
    if len(closes) < 3:
        return 0.25
    w = min(window, len(closes) - 1)
    net_move = abs(closes[-1] - closes[-1 - w])
    path = sum(abs(closes[i] - closes[i - 1]) for i in range(len(closes) - w, len(closes)))
    if path <= 1e-12:
        return 0.0
    return max(0.0, min(1.0, net_move / path))


def compute_adx(candles: list[Candle], period: int = 14) -> tuple[float, float, float]:
    """Wilder's smoothed ADX(14), +DI, -DI."""
    n = len(candles)
    if n < period + 2:
        return 18.0, 20.0, 20.0

    trs: list[float] = []
    plus_dms: list[float] = []
    minus_dms: list[float] = []
    for i in range(1, n):
        cur, prev = candles[i], candles[i - 1]
        tr = max(cur.high - cur.low, abs(cur.high - prev.close), abs(cur.low - prev.close))
        up_move = cur.high - prev.high
        down_move = prev.low - cur.low
        plus_dm = up_move if (up_move > down_move and up_move > 0.0) else 0.0
        minus_dm = down_move if (down_move > up_move and down_move > 0.0) else 0.0
        trs.append(tr)
        plus_dms.append(plus_dm)
        minus_dms.append(minus_dm)

    sm_tr = sum(trs[:period])
    sm_plus = sum(plus_dms[:period])
    sm_minus = sum(minus_dms[:period])

    dxs: list[float] = []
    plus_di = 20.0
    minus_di = 20.0
    for i in range(period, len(trs)):
        sm_tr = sm_tr - (sm_tr / period) + trs[i]
        sm_plus = sm_plus - (sm_plus / period) + plus_dms[i]
        sm_minus = sm_minus - (sm_minus / period) + minus_dms[i]
        if sm_tr <= 1e-12:
            continue
        plus_di = 100.0 * (sm_plus / sm_tr)
        minus_di = 100.0 * (sm_minus / sm_tr)
        di_sum = plus_di + minus_di
        dx = 100.0 * abs(plus_di - minus_di) / di_sum if di_sum > 1e-12 else 0.0
        dxs.append(dx)

    if not dxs:
        return 18.0, round(plus_di, 2), round(minus_di, 2)
    if len(dxs) < period:
        adx = sum(dxs) / len(dxs)
    else:
        adx = sum(dxs[:period]) / period
        for dx in dxs[period:]:
            adx = (adx * (period - 1) + dx) / period
    return round(max(0.0, min(100.0, adx)), 2), round(plus_di, 2), round(minus_di, 2)


def _pearson_corr(xs: list[float], ys: list[float]) -> float:
    if len(xs) < 6 or len(xs) != len(ys):
        return 0.0
    mx = sum(xs) / len(xs)
    my = sum(ys) / len(ys)
    cov = sum((x - mx) * (y - my) for x, y in zip(xs, ys))
    vx = sum((x - mx) ** 2 for x in xs)
    vy = sum((y - my) ** 2 for y in ys)
    denom = math.sqrt(vx * vy)
    if denom <= 1e-12:
        return 0.0
    return max(-1.0, min(1.0, cov / denom))


def compute_rolling_autocorr(closes: list[float], window: int = 64) -> tuple[float, float]:
    """Compute lag-1 and 3-bar non-overlapping return autocorrelation over the trailing window."""
    sub = closes[-(window + 6) :] if len(closes) > window + 6 else closes
    if len(sub) < 12:
        return 0.0, 0.0
    r1 = [(sub[i] / sub[i - 1]) - 1.0 for i in range(1, len(sub)) if sub[i - 1] > 0]
    ac1 = _pearson_corr(r1[:-1], r1[1:]) if len(r1) >= 8 else 0.0

    r3 = [(sub[i] / sub[i - 3]) - 1.0 for i in range(3, len(sub)) if sub[i - 3] > 0]
    ac3 = _pearson_corr(r3[:-3], r3[3:]) if len(r3) >= 10 else 0.0
    return round(ac1, 3), round(ac3, 3)


def compute_atr_series_pct(candles: list[Candle], period: int = 14) -> list[float]:
    if len(candles) < 2:
        return [0.0] * len(candles)
    trs: list[float] = [candles[0].high - candles[0].low]
    for i in range(1, len(candles)):
        cur, prev = candles[i], candles[i - 1]
        trs.append(max(cur.high - cur.low, abs(cur.high - prev.close), abs(cur.low - prev.close)))
    atr_vals: list[float] = []
    cur_atr = trs[0]
    for i, tr in enumerate(trs):
        if i == 0:
            cur_atr = tr
        elif i < period:
            cur_atr = sum(trs[: i + 1]) / (i + 1)
        else:
            cur_atr = (cur_atr * (period - 1) + tr) / period
        c = candles[i].close
        atr_vals.append((cur_atr / c * 100.0) if c > 0 else 0.0)
    return atr_vals


def compute_vol_regime(candles: list[Candle], window: int = 120) -> tuple[float, float, str]:
    """Compute current ATR(14)% percentile rank [0..100], BB width Z-score, and volatility bucket."""
    atr_pct_all = compute_atr_series_pct(candles, 14)
    if len(atr_pct_all) < 10:
        return 50.0, 0.0, "normal"
    sub = atr_pct_all[-window:] if len(atr_pct_all) > window else atr_pct_all
    cur = sub[-1]
    below = sum(1 for v in sub[:-1] if v <= cur)
    atr_pctile = round((below / max(1, len(sub) - 1)) * 100.0, 1)

    # BB width Z-score over trailing window
    closes = [c.close for c in candles]
    bb_widths: list[float] = []
    start_i = max(20, len(closes) - window)
    for i in range(start_i, len(closes)):
        win = closes[i - 19 : i + 1]
        mid = sum(win) / len(win)
        std = statistics.pstdev(win) if len(win) >= 2 else 0.0
        bb_widths.append((4.0 * std / mid * 100.0) if mid > 0 else 0.0)
    if len(bb_widths) >= 8:
        mean_w = sum(bb_widths) / len(bb_widths)
        std_w = statistics.pstdev(bb_widths)
        bb_z = ((bb_widths[-1] - mean_w) / std_w) if std_w > 1e-9 else 0.0
    else:
        bb_z = 0.0

    if atr_pctile >= 80.0 or bb_z >= 1.5:
        bucket = "high"
    elif atr_pctile <= 25.0:
        bucket = "low"
    else:
        bucket = "normal"
    return atr_pctile, round(bb_z, 2), bucket


def classify_session_phase(asset: AssetConfig, fetched_at_utc: str, market_open: bool) -> tuple[str, str]:
    """Identify intraday & calendar liquidity context for crypto, KRX, and NASDAQ."""
    try:
        now_utc = datetime.fromisoformat(fetched_at_utc.replace("Z", "+00:00"))
    except ValueError:
        now_utc = datetime.now(timezone.utc)

    if asset.market_type == "crypto":
        if now_utc.weekday() >= 5:
            return "weekend_thin", "주말 저유동성"
        return "weekday_active", "평일 정규 유동성"

    if not market_open:
        return "closed", "장 마감 대기"

    if asset.market_type == "kr_stock":
        now_kr = now_utc.astimezone(KST_ZONE)
        hm = now_kr.hour * 60 + now_kr.minute
        if hm < 10 * 60:
            return "open_hour", "KRX 개장 초반 (갭 소화)"
        if hm >= 14 * 60 + 20:
            return "pre_close", "KRX 마감 임박 (오버나이트 판단)"
        return "mid_session", "KRX 정규 장중"

    if asset.market_type == "us_stock":
        now_et = now_utc.astimezone(ET_ZONE)
        hm = now_et.hour * 60 + now_et.minute
        if hm < 10 * 60 + 30:
            return "open_hour", "NASDAQ 개장 초반 (갭 소화)"
        if hm >= 14 * 60 + 45:
            return "pre_close", "NASDAQ 마감 임박 (오버나이트 판단)"
        return "mid_session", "NASDAQ 정규 장중"

    if asset.market_type == "futures":
        now_et = now_utc.astimezone(ET_ZONE)
        hm = now_et.hour * 60 + now_et.minute
        if 9 * 60 + 30 <= hm <= 16 * 60:
            return "mid_session", "선물 미국 본장 (고유동성)"
        return "mid_session", "선물 글로벌 23H 장중"

    return "mid_session", "정규 장중"


def analyze_chart_dna(
    candles_1h: list[Candle],
    spot: float,
    *,
    asset: AssetConfig | None = None,
    fetched_at_utc: str = "",
    market_open: bool = True,
) -> dict[str, Any]:
    """Run full time-varying Chart DNA self-diagnosis calibrated to the asset's time scale."""
    cfg = asset or ASSETS["sol"]
    profile: AssetProfile = get_asset_profile(cfg.asset_id)
    closes = [c.close for c in candles_1h]

    ema_fast_all = _ema_series(closes, profile.ema_fast_bars)
    ema_mid_all = _ema_series(closes, profile.ema_mid_bars)
    ema_macro_all = _ema_series(closes, profile.ema_macro_bars)

    ema_fast = ema_fast_all[-1] if ema_fast_all else spot
    ema_fast_prev = ema_fast_all[-2] if len(ema_fast_all) >= 2 else ema_fast
    ema_mid = ema_mid_all[-1] if ema_mid_all else spot
    ema_mid_prev = ema_mid_all[-2] if len(ema_mid_all) >= 2 else ema_mid
    ema_macro = ema_macro_all[-1] if ema_macro_all else spot

    # Scale-invariant ATR-normalized macro slope over ~1 trading day (or min 6 bars)
    slope_lb = min(max(6, profile.bars_per_day), max(1, len(ema_macro_all) - 1))
    atr_pct_series = compute_atr_series_pct(candles_1h, 14)
    atr14_pct = atr_pct_series[-1] if atr_pct_series else 1.0
    atr14_abs = max(spot * max(atr14_pct, 0.25) / 100.0, 1e-6)
    macro_delta = ema_macro - ema_macro_all[-1 - slope_lb] if len(ema_macro_all) > slope_lb else 0.0
    macro_slope_atr = macro_delta / (atr14_abs * math.sqrt(max(1, slope_lb)))
    macro_slope_pct = ((ema_macro / ema_macro_all[-1 - slope_lb]) - 1.0) * 100.0 if (len(ema_macro_all) > slope_lb and ema_macro_all[-1 - slope_lb] > 0) else 0.0

    er = compute_kaufman_er(closes, profile.er_window)
    adx14, plus_di, minus_di = compute_adx(candles_1h, 14)
    ac1, ac3 = compute_rolling_autocorr(closes, profile.ac_window)
    atr_pctile, bb_width_z, vol_bucket = compute_vol_regime(candles_1h, profile.vol_window)
    session_phase, session_label_kr = classify_session_phase(cfg, fetched_at_utc, market_open)

    # Dynamic Volatility Targeting: shrink max exposure during volatility storms
    vol_ratio_scale = profile.target_bar_vol_pct / max(atr14_pct, 0.35)
    vol_scale = max(0.55, min(1.0, vol_ratio_scale))
    if vol_bucket == "high":
        vol_scale = max(0.50, vol_scale * 0.85)
    dynamic_max_exposure = round(profile.base_max_exposure * vol_scale, 3)

    # Classify intuitive DNA summary label
    if macro_slope_atr <= -0.38 and ema_mid < ema_macro * 0.996 and spot < ema_macro * 0.995:
        dna_state = "defense"
        dna_label_kr = "하락 추세 방어"
    elif er >= 0.30 and adx14 >= 22.0 and ema_mid > ema_macro * 1.001 and spot >= ema_macro * 0.995:
        dna_state = "trend"
        dna_label_kr = "효율적 상승 추세"
    elif ac1 <= -0.04 or er < 0.24:
        dna_state = "meanrev"
        dna_label_kr = "평균회귀 변동장"
    elif ema_mid > ema_macro and macro_slope_atr > 0.0:
        dna_state = "trend"
        dna_label_kr = "완만한 상승 추세"
    else:
        dna_state = "meanrev"
        dna_label_kr = "중립 박스권"

    return {
        "bars_per_day": profile.bars_per_day,
        "ema_fast_bars": profile.ema_fast_bars,
        "ema_mid_bars": profile.ema_mid_bars,
        "ema_macro_bars": profile.ema_macro_bars,
        "ema_fast": round(ema_fast, max(1, cfg.price_decimals)),
        "ema_fast_prev": round(ema_fast_prev, max(1, cfg.price_decimals)),
        "ema_mid": round(ema_mid, max(1, cfg.price_decimals)),
        "ema_mid_prev": round(ema_mid_prev, max(1, cfg.price_decimals)),
        "ema_macro": round(ema_macro, max(1, cfg.price_decimals)),
        "macro_slope_pct": round(macro_slope_pct, 2),
        "macro_slope_atr": round(macro_slope_atr, 3),
        "kaufman_er": round(er, 3),
        "adx14": adx14,
        "plus_di": plus_di,
        "minus_di": minus_di,
        "rolling_ac1": ac1,
        "rolling_ac3": ac3,
        "atr_percentile": atr_pctile,
        "bb_width_zscore": bb_width_z,
        "vol_bucket": vol_bucket,
        "session_phase": session_phase,
        "session_label_kr": session_label_kr,
        "vol_scale": round(vol_scale, 3),
        "dynamic_max_exposure": dynamic_max_exposure,
        "dynamic_max_exposure_pct": round(dynamic_max_exposure * 100.0, 1),
        "dna_state": dna_state,
        "dna_label_kr": dna_label_kr,
    }


def compute_candle_regime_series(
    candles_1h: list[Candle],
    asset: AssetConfig | None = None,
) -> list[str]:
    """Fast per-candle regime tag ('trend' | 'meanrev' | 'defense') for background chart shading."""
    n = len(candles_1h)
    if n == 0:
        return []
    cfg = asset or ASSETS["sol"]
    profile = get_asset_profile(cfg.asset_id)
    closes = [c.close for c in candles_1h]
    ema_mid = _ema_series(closes, profile.ema_mid_bars)
    ema_macro = _ema_series(closes, profile.ema_macro_bars)
    atr_pct = compute_atr_series_pct(candles_1h, 14)
    slope_lb = max(6, profile.bars_per_day)
    er_w = profile.er_window

    regimes: list[str] = []
    for i in range(n):
        c = closes[i]
        m_ema = ema_mid[i]
        mac_ema = ema_macro[i]
        prev_mac = ema_macro[max(0, i - slope_lb)]
        atr_abs = max(c * max(atr_pct[i], 0.25) / 100.0, 1e-6)
        slope_atr = (mac_ema - prev_mac) / (atr_abs * math.sqrt(max(1, min(i, slope_lb)))) if i >= 4 else 0.0

        # Local ER
        w_start = max(0, i - er_w)
        if i - w_start >= 4:
            net = abs(closes[i] - closes[w_start])
            path = sum(abs(closes[k] - closes[k - 1]) for k in range(w_start + 1, i + 1))
            er_i = (net / path) if path > 1e-12 else 0.0
        else:
            er_i = 0.25

        if slope_atr <= -0.35 and m_ema < mac_ema * 0.996 and c < mac_ema * 0.995:
            regimes.append("defense")
        elif m_ema > mac_ema * 1.001 and c >= mac_ema * 0.995 and (er_i >= 0.26 or slope_atr > 0.15):
            regimes.append("trend")
        else:
            regimes.append("meanrev")
    return regimes
