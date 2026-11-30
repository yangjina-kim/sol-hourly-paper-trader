"""Regime-Adaptive Hybrid Quantitative Engine (quant-adaptive-v3) for Crypto, KRX, and NASDAQ."""

from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import Any

from .config import (
    ASSETS,
    BREAKEVEN_TRIGGER_PCT,
    DEFAULT_STOP_LOSS_PCT,
    DEFAULT_TAKE_PROFIT_PCT,
    MAX_POSITION_RATIO,
    MAX_STOP_LOSS_PCT,
    MAX_TAKE_PROFIT_PCT,
    MIN_HOLDING_HOURS,
    MIN_STOP_LOSS_PCT,
    MIN_TAKE_PROFIT_PCT,
    TIME_STOP_HOURS,
    AssetConfig,
)
from .market_data import MarketSnapshot


@dataclass
class TradingDecision:
    action: str  # "BUY" | "SELL" | "HOLD"
    order_pct: float  # BUY: % of available cash (0..100); SELL: % of held qty (0..100); HOLD: 0
    confidence: int  # 0..100
    stop_loss_pct: float
    take_profit_pct: float
    headline: str
    briefing_summary: str
    key_factors: list[str]
    risk_notes: str
    next_watch: str
    engine: str = "quant_adaptive"
    model_name: str = "quant-adaptive-v3"
    is_partial_tp: bool = False

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def _clamp(val: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, val))


def format_price(value: float, asset: AssetConfig) -> str:
    if asset.quote_currency == "USD":
        return f"${value:,.2f}"
    return f"{round(value):,}원"


def decide_trade(
    snapshot: MarketSnapshot,
    indicators: dict[str, Any],
    portfolio_context: dict[str, Any],
    *,
    asset: AssetConfig | None = None,
) -> TradingDecision:
    """3-Regime Adaptive Hybrid (quant-adaptive-v3):
    1) bear_crash    : 100% cash defense — blocks falling-knife buys, exits broken longs.
    2) bull_trend    : High-beta trend core (up to 88%) — buys pullbacks, ignores 1h noise, 1-time overheat trim.
    3) range_meanrev : Pure 1h mean-reversion — buys oversold dips only, exits cleanly at upper band/RSI>=66.
    """
    cfg = asset or ASSETS["sol"]
    spot = snapshot.spot_price
    score = float(indicators["quant_score"])
    rsi14 = float(indicators["rsi14"])
    rsi_prev = float(indicators["rsi14_prev"])
    ema5 = float(indicators["ema5"])
    ema13 = float(indicators["ema13"])
    ema20 = float(indicators.get("ema20", indicators.get("ema21", ema13)))
    ema50 = float(indicators["ema50"])
    ema50_slope = float(indicators.get("ema50_slope_12h_pct", 0.0))
    fast_align = str(indicators["fast_alignment"])
    htf_trend = str(indicators["htf_trend"])
    bb_b = float(indicators["bb_percent_b"])
    atr_pct = float(indicators["atr14_pct"])
    vol_ratio = float(indicators["volume_ratio_24h"])
    macd_hist = float(indicators["macd_hist"])
    macd_delta = float(indicators["macd_hist_delta"])
    vwap12 = float(indicators["vwap_12h"])
    dist_vwap12 = float(indicators["dist_from_vwap12_pct"])
    dc_high = float(indicators["donchian_high_12h"])
    dc_low = float(indicators["donchian_low_12h"])
    adaptive_regime = str(indicators.get("adaptive_regime", "range_meanrev"))
    regime_kr = str(indicators["regime_kr"])

    exposure_pct = float(portfolio_context["exposure_pct"])
    held_qty = float(portfolio_context["sol_qty"])
    unrealized_pct = float(portfolio_context["unrealized_pnl_pct"])
    holding_hours = float(portfolio_context.get("holding_hours", 0.0))
    circuit_breaker = bool(portfolio_context["daily_circuit_breaker_active"])
    sl_cooldown = bool(portfolio_context.get("sl_cooldown_active", False))
    same_candle_traded = bool(portfolio_context.get("same_candle_buy_blocked", False))
    partial_tp_done = bool(portfolio_context.get("partial_tp_done", False))

    # Wide ATR-calibrated Stop-Loss & Take-Profit (prevents normal 1h wick stop-outs)
    sl_pct = round(_clamp(max(DEFAULT_STOP_LOSS_PCT, atr_pct * 2.6), MIN_STOP_LOSS_PCT, MAX_STOP_LOSS_PCT), 2)
    tp_pct = round(_clamp(max(DEFAULT_TAKE_PROFIT_PCT, atr_pct * 4.0), MIN_TAKE_PROFIT_PCT, MAX_TAKE_PROFIT_PCT), 2)

    action = "HOLD"
    order_pct = 0.0
    is_partial_tp = False
    confidence = int(_clamp(56 + abs(score) * 0.36, 45, 92))
    headline = f"{regime_kr} — 관망 유지"

    max_exp_pct = MAX_POSITION_RATIO * 100.0
    can_buy = (
        snapshot.market_open
        and (not circuit_breaker)
        and (not sl_cooldown)
        and (not same_candle_traded)
        and (exposure_pct < (max_exp_pct - 6.0))
    )
    has_position = held_qty > 1e-8 and exposure_pct >= 2.0

    # Time-Stop applies only in non-bull stagnant range after >= 24h
    time_stop_triggered = (
        snapshot.market_open
        and has_position
        and adaptive_regime != "bull_trend"
        and holding_hours >= TIME_STOP_HOURS
        and (-1.0 <= unrealized_pct <= 1.0)
        and score < 12.0
    )

    if not snapshot.market_open:
        action = "HOLD"
        order_pct = 0.0
        headline = f"{snapshot.market_status_label} — {regime_kr} · 점수 {score:+.1f}점 (개장 대기)"
    elif time_stop_triggered:
        action = "SELL"
        order_pct = 100.0
        confidence = 72
        headline = f"{holding_hours:.0f}시간 횡보 정체 — 시간 손절 전량 청산"
    elif adaptive_regime == "bear_crash":
        # Regime 1: Confirmed Bear Crash -> 100% Cash Defense (NEVER buy falling knives)
        if has_position and (holding_hours >= MIN_HOLDING_HOURS or score <= -38.0 or spot < ema20 * 0.992):
            action = "SELL"
            order_pct = 100.0
            confidence = int(_clamp(68 + abs(score) * 0.3, 65, 94))
            headline = f"하락 추세 방어 발동(점수 {score:+.1f}) — 전량 현금 대피"
        else:
            action = "HOLD"
            order_pct = 0.0
            headline = (
                f"하락 추세 방어 구간(EMA50 기울기 {ema50_slope:+.2f}%) — 신규 매수 차단 · 현금 방어"
                if not has_position
                else f"하락 전환 경계({unrealized_pct:+.2f}%) — 최소 보유 점검 중"
            )
    elif adaptive_regime == "bull_trend":
        # Regime 2: Confirmed Bull Trend -> Hold high core, ignore 1h EMA5/13 whipsaw noise
        if has_position and holding_hours >= MIN_HOLDING_HOURS and score <= -26.0 and spot < ema50:
            action = "SELL"
            order_pct = 100.0
            confidence = int(_clamp(66 + abs(score) * 0.3, 62, 92))
            headline = f"상승 추세 훼손(EMA50 이탈 · 점수 {score:+.1f}) — 전량 청산"
        elif has_position and (not partial_tp_done) and rsi14 >= 76.0 and unrealized_pct >= 3.5:
            # Strict 1-time partial take-profit per position on extreme overheat
            action = "SELL"
            order_pct = 30.0
            is_partial_tp = True
            confidence = 76
            headline = f"상승장 극과열(RSI {rsi14:.1f} · 수익 {unrealized_pct:+.1f}%) — 1회 한정 30% 분할 익절"
        elif can_buy and rsi14 < 73.0 and (score >= 24.0 or (rsi14 <= 48.0 and spot >= ema50 * 0.995)):
            action = "BUY"
            if exposure_pct < 20.0 and score >= 40.0:
                order_pct = 75.0
                headline = f"상승 추세 코어 진입(점수 {score:+.1f}) — 가용 현금 75% 매수"
            elif rsi14 <= 48.0:
                order_pct = 65.0
                headline = f"상승장 눌림목 매수(RSI {rsi14:.1f} · 점수 {score:+.1f}) — 가용 현금 65% 진입"
            else:
                order_pct = 60.0
                headline = f"상승 추세 비중 확대(점수 {score:+.1f}) — 가용 현금 60% 매수"
            confidence = int(_clamp(62 + max(0.0, score) * 0.35, 60, 92))
        else:
            action = "HOLD"
            order_pct = 0.0
            if circuit_breaker:
                headline = "일일 손실 서킷브레이커 발동 — 신규 매수 차단"
            elif sl_cooldown:
                headline = "장중 손절 직후 쿨다운 — 관망 유지"
            elif same_candle_traded:
                headline = "동일 1시간봉 중복 진입 방지 — 포지션 유지"
            elif has_position:
                headline = f"상승 추세 코어 보유({exposure_pct:.1f}% · {unrealized_pct:+.2f}%) — 노이즈 무시 홀딩"
            else:
                headline = f"상승 추세 단기 과열(RSI {rsi14:.1f}) — 눌림목 진입 대기"
    else:
        # Regime 3: Sideways / Volatile Mean-Reversion -> Buy oversold dips only, NEVER chase tops!
        oversold_dip = (
            (rsi14 <= 36.0 and rsi14 > rsi_prev)
            or (bb_b <= 0.18 and rsi14 <= 42.0 and dist_vwap12 <= -0.35)
            or (score >= 24.0 and rsi14 <= 46.0 and bb_b <= 0.35)
        )
        meanrev_tp = (
            has_position
            and holding_hours >= 2.0
            and unrealized_pct >= 1.2
            and (rsi14 >= 66.0 or bb_b >= 0.88)
        )
        meanrev_fail = (
            has_position
            and holding_hours >= MIN_HOLDING_HOURS
            and score <= -24.0
            and spot < ema20 * 0.992
        )

        if meanrev_tp:
            action = "SELL"
            order_pct = 100.0
            confidence = 78
            headline = f"평균회귀 목표 도달(RSI {rsi14:.1f} · 수익 {unrealized_pct:+.1f}%) — 전량 익절"
        elif meanrev_fail:
            action = "SELL"
            order_pct = 100.0
            confidence = int(_clamp(64 + abs(score) * 0.3, 60, 90))
            headline = f"횡보 하단 지지 이탈(점수 {score:+.1f}) — 전량 리스크 축소"
        elif can_buy and oversold_dip:
            action = "BUY"
            order_pct = 55.0 if exposure_pct < 20.0 else 45.0
            headline = f"횡보장 과매도 반등 포착(RSI {rsi14:.1f} · BB {bb_b:.2f}) — {order_pct:.0f}% 역추세 진입"
            confidence = int(_clamp(62 + max(0.0, score) * 0.35, 58, 90))
        else:
            action = "HOLD"
            order_pct = 0.0
            if circuit_breaker:
                headline = "일일 손실 서킷브레이커 발동 — 신규 매수 차단"
            elif sl_cooldown:
                headline = "장중 손절 직후 쿨다운 — 관망 유지"
            elif same_candle_traded:
                headline = "동일 1시간봉 중복 진입 방지 — 기존 포지션 점검"
            elif has_position:
                headline = f"평균회귀 포지션 유지({exposure_pct:.1f}% · {unrealized_pct:+.2f}%) — 목표가 대기"
            elif rsi14 >= 55.0:
                headline = f"횡보장 단기 고점 구간(RSI {rsi14:.1f}) — 추격 매수 금지 · 관망"
            else:
                headline = f"횡보 평균회귀 대기(점수 {score:+.1f} · RSI {rsi14:.1f}) — 과매도 진입 탐색"

    fast_kr = {"bullish": "강세(EMA5>13)", "bearish": "약세(EMA5<13)", "mixed": "혼조"}[fast_align]
    htf_kr = {"uptrend": "상승", "downtrend": "하락", "sideways": "횡보"}[htf_trend]
    macd_dir = "개선" if macd_delta >= 0 else "둔화"
    rt_cost_pct = (cfg.buy_fee_rate + cfg.sell_fee_rate + cfg.base_slippage_rate * 2.0) * 100.0

    if not snapshot.market_open:
        action_sentence = (
            f"현재 {snapshot.market_status_label} 상태이므로 주문을 실행하지 않고 최신 종가 기준 레짐({regime_kr})과 "
            f"지표 점수({score:+.1f}점)만 갱신하며 다음 개장을 대기합니다."
        )
    elif action == "BUY":
        action_sentence = (
            f"[{regime_kr}] 구간에서 진입 기준을 충족(점수 {score:+.1f}점, RSI {rsi14:.1f})해 가용 현금의 {order_pct:.0f}%를 매수하며, "
            f"넓은 변동성 완충 손절 -{sl_pct:.1f}% / 익절 +{tp_pct:.1f}%를 설정합니다."
        )
    elif action == "SELL":
        if is_partial_tp:
            action_sentence = (
                f"상승장 극과열(RSI {rsi14:.1f}, 미실현 {unrealized_pct:+.1f}%) 구간에서 포지션당 1회 한정으로 30%만 분할 익절하고 "
                f"나머지 70% 핵심 물량은 추세 추종을 유지합니다."
            )
        elif time_stop_triggered:
            action_sentence = (
                f"진입 후 {holding_hours:.1f}시간 동안 방향성 없는 횡보({unrealized_pct:+.2f}%)가 지속되어 시간 손절로 전량 현금화합니다."
            )
        else:
            action_sentence = (
                f"[{regime_kr}] 청산 규칙(점수 {score:+.1f}점, RSI {rsi14:.1f})이 충족되어 보유 {cfg.short_name}의 {order_pct:.0f}%를 정리합니다."
            )
    elif adaptive_regime == "bear_crash":
        action_sentence = (
            f"거시 추세(EMA20 < EMA50, 기울기 {ema50_slope:+.2f}%)가 하락 방어 국면이므로 떨어지는 칼날 매수를 전면 차단하고 현금을 보전합니다."
        )
    else:
        action_sentence = (
            f"[{regime_kr}] 기준에서 불필요한 잦은 매매와 거래비용(~{rt_cost_pct:.2f}%) 누수를 막기 위해 현 포지션을 유지합니다."
        )

    briefing_summary = (
        f"{cfg.name}({cfg.short_name}) 현재가는 {format_price(spot, cfg)}(변동 {snapshot.change_24h_pct:+.2f}%)이며 [{regime_kr}] 레짐입니다. "
        f"EMA20 {format_price(ema20, cfg)} / EMA50 {format_price(ema50, cfg)}(기울기 {ema50_slope:+.2f}%), "
        f"12h VWAP 대비 {dist_vwap12:+.2f}%, RSI(14)는 {rsi14:.1f}(직전 {rsi_prev:.1f})입니다. {action_sentence}"
    )

    key_factors = [
        f"적응형 레짐: [{regime_kr}] · EMA20 {format_price(ema20, cfg)} vs EMA50 {format_price(ema50, cfg)} (12h 기울기 {ema50_slope:+.2f}%)",
        f"평균회귀·모멘텀: RSI(14) {rsi14:.1f}(직전 {rsi_prev:.1f}), 볼린저 %B {bb_b:.2f}, Fast MACD {macd_hist:+.2f}({macd_dir})",
        f"단기·중기 구조: {fast_kr} · 4h 중기 {htf_kr} · 12h VWAP {format_price(vwap12, cfg)} ({dist_vwap12:+.2f}%)",
        f"변동성·비용 완충: ATR(14) {atr_pct:.2f}%, 거래량 {vol_ratio:.2f}배, 최소보유 {MIN_HOLDING_HOURS:.0f}h / 왕복비용 ~{rt_cost_pct:.2f}%",
    ]

    risk_notes = (
        f"12시간 지지선은 {format_price(dc_low, cfg)}, 저항선은 {format_price(dc_high, cfg)}입니다. "
        f"정상 1시간 변동성에 흔들리지 않도록 손절 -{sl_pct:.1f}%(2.6×ATR), 본절 트레일링 +{BREAKEVEN_TRIGGER_PCT:.1f}% 기준을 적용합니다."
    )
    next_watch = (
        f"다음 회차에는 EMA50({format_price(ema50, cfg)}) 기준 레짐 유지 여부와 "
        f"RSI(14) 과매도(≤36) / 극과열(≥76) 구간 진입을 점검합니다."
    )

    return TradingDecision(
        action=action,
        order_pct=order_pct,
        confidence=confidence,
        stop_loss_pct=sl_pct,
        take_profit_pct=tp_pct,
        headline=headline,
        briefing_summary=briefing_summary,
        key_factors=key_factors,
        risk_notes=risk_notes,
        next_watch=next_watch,
        is_partial_tp=is_partial_tp,
    )
