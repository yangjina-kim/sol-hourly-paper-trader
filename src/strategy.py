"""Per-Asset & Time-Varying Chart-Adaptive Quant Engine (quant-adaptive-v4)."""

from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import Any

from .config import (
    ASSETS,
    BREAKEVEN_ATR_MULT,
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
    get_asset_profile,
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
    engine: str = "quant_adaptive_v4"
    model_name: str = "quant-adaptive-v4.1"
    is_partial_tp: bool = False
    max_exposure_ratio: float | None = None
    is_bull_trend: bool = False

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
    """quant-adaptive-v4: Per-asset time-scale normalization, Chart DNA self-diagnosis,
    continuous 3-module blending (Trend / MeanRev / Defense), conservative walk-forward
    calibration, volatility-targeted sizing, and session-aware execution rules.
    """
    cfg = asset or ASSETS["sol"]
    profile = get_asset_profile(cfg.asset_id)
    spot = snapshot.spot_price

    score = float(indicators["quant_score"])
    rsi14 = float(indicators["rsi14"])
    rsi_prev = float(indicators["rsi14_prev"])
    bb_b = float(indicators["bb_percent_b"])
    atr_pct = float(indicators["atr14_pct"])
    vol_ratio = float(indicators["volume_ratio_24h"])
    macd_hist = float(indicators["macd_hist"])
    macd_delta = float(indicators["macd_hist_delta"])
    vwap12 = float(indicators["vwap_12h"])
    dist_vwap12 = float(indicators["dist_from_vwap12_pct"])
    dc_high = float(indicators["donchian_high_12h"])
    dc_low = float(indicators["donchian_low_12h"])
    htf_trend = str(indicators["htf_trend"])
    adaptive_regime = str(indicators.get("adaptive_regime", "range_meanrev"))
    regime_kr = str(indicators.get("regime_kr", "평균회귀 우세"))

    dna = indicators.get("chart_dna") or {}
    meta = indicators.get("adaptive_meta") or {}
    weights = meta.get("weights") or {"trend": 0.35, "meanrev": 0.50, "defense": 0.15}
    w_pct = meta.get("weights_pct") or {
        "trend": round(weights["trend"] * 100.0, 1),
        "meanrev": round(weights["meanrev"] * 100.0, 1),
        "defense": round(weights["defense"] * 100.0, 1),
    }
    mod_scores = meta.get("module_scores") or {"trend": score, "meanrev": score, "defense": 0.0}
    hard_defense = bool(meta.get("hard_defense", adaptive_regime == "bear_crash"))
    wf_info = meta.get("walkforward") or {}

    er = float(dna.get("kaufman_er", 0.25))
    adx14 = float(dna.get("adx14", 20.0))
    ac1 = float(dna.get("rolling_ac1", 0.0))
    atr_pctile = float(dna.get("atr_percentile", 50.0))
    vol_bucket = str(dna.get("vol_bucket", "normal"))
    session_phase = str(dna.get("session_phase", "mid_session"))
    session_label = str(dna.get("session_label_kr", "정규 장중"))
    ema_mid = float(dna.get("ema_mid", indicators.get("ema20", indicators["ema13"])))
    ema_macro = float(dna.get("ema_macro", indicators["ema50"]))
    macro_slope_atr = float(dna.get("macro_slope_atr", 0.0))
    dyn_max_exp = float(dna.get("dynamic_max_exposure", profile.base_max_exposure))
    dyn_max_exp = _clamp(dyn_max_exp, 0.45, MAX_POSITION_RATIO)

    exposure_pct = float(portfolio_context["exposure_pct"])
    held_qty = float(portfolio_context["sol_qty"])
    unrealized_pct = float(portfolio_context["unrealized_pnl_pct"])
    holding_hours = float(portfolio_context.get("holding_hours", 0.0))
    circuit_breaker = bool(portfolio_context["daily_circuit_breaker_active"])
    sl_cooldown = bool(portfolio_context.get("sl_cooldown_active", False))
    same_candle_traded = bool(portfolio_context.get("same_candle_buy_blocked", False))
    partial_tp_done = bool(portfolio_context.get("partial_tp_done", False))

    # Adaptive SL/TP calibrated by ATR & Kaufman Efficiency Ratio (wider TP in clean trends)
    sl_mult = 2.8 if vol_bucket == "high" else 2.5
    tp_mult = 4.6 if (er >= 0.30 and weights["trend"] >= weights["meanrev"]) else 3.5
    sl_pct = round(_clamp(max(DEFAULT_STOP_LOSS_PCT, atr_pct * sl_mult), MIN_STOP_LOSS_PCT, MAX_STOP_LOSS_PCT), 2)
    tp_pct = round(_clamp(max(DEFAULT_TAKE_PROFIT_PCT, atr_pct * tp_mult), MIN_TAKE_PROFIT_PCT, MAX_TAKE_PROFIT_PCT), 2)

    # Session-aware entry/exit threshold adjustment
    rt_cost_pct = (cfg.buy_fee_rate + cfg.sell_fee_rate + cfg.base_slippage_rate * 2.0) * 100.0
    buy_threshold = 24.0
    sell_threshold = -22.0
    if cfg.market_type == "crypto" and profile.target_bar_vol_pct >= 1.0:
        buy_threshold += 4.0  # Curb whipsaw entries in high-volatility crypto (e.g., SOL)
    elif cfg.market_type == "futures" and profile.target_bar_vol_pct <= 0.50:
        buy_threshold -= 2.0  # Avoid starving clean trends in low-volatility 23h futures (e.g., Gold/S&P)
    if session_phase == "open_hour":
        buy_threshold += 6.0  # Avoid chasing stock opening-hour gap noise
    elif session_phase == "weekend_thin":
        buy_threshold += 4.0  # Filter weekend crypto thin-book whipsaws
    elif session_phase == "pre_close" and weights["trend"] >= 0.42:
        sell_threshold -= 4.0  # Preserve intact trend positions into overnight session

    # Minimum expected volatility-to-cost hurdle (avoid churning dead-flat markets)
    low_edge_market = atr_pct < (rt_cost_pct * profile.min_atr_cost_mult) and rsi14 > 32.0
    min_hold = float(max(profile.min_hold_bars, int(MIN_HOLDING_HOURS) if cfg.market_type == "crypto" else 3))

    max_exp_pct = dyn_max_exp * 100.0
    can_buy = (
        snapshot.market_open
        and (not circuit_breaker)
        and (not sl_cooldown)
        and (not same_candle_traded)
        and (not low_edge_market)
        and (exposure_pct < (max_exp_pct - 6.0))
    )
    has_position = held_qty > 1e-8 and exposure_pct >= 2.0

    # Time-stop only in non-trend stagnant chop after >= 24h
    time_stop_triggered = (
        snapshot.market_open
        and has_position
        and adaptive_regime != "bull_trend"
        and holding_hours >= TIME_STOP_HOURS
        and (-1.0 <= unrealized_pct <= 1.0)
        and score < 12.0
    )

    action = "HOLD"
    order_pct = 0.0
    is_partial_tp = False
    confidence = int(_clamp(56 + abs(score) * 0.36, 45, 93))
    headline = f"{regime_kr} — 관망 유지"

    if not snapshot.market_open:
        action = "HOLD"
        order_pct = 0.0
        headline = (
            f"{snapshot.market_status_label} — {regime_kr}"
            f"(추세 {w_pct['trend']:.0f}%·회귀 {w_pct['meanrev']:.0f}%·방어 {w_pct['defense']:.0f}%) · 점수 {score:+.1f}점"
        )
    elif time_stop_triggered:
        action = "SELL"
        order_pct = 100.0
        confidence = 72
        headline = f"{holding_hours:.0f}시간 횡보 정체 — 시간 손절 전량 청산"
    elif hard_defense or adaptive_regime == "bear_crash" or weights["defense"] >= 0.45:
        # Defense Dominant -> Block knife-catching buys & protect capital
        if has_position and (holding_hours >= min_hold or score <= -34.0 or spot < ema_mid * 0.992):
            action = "SELL"
            order_pct = 100.0
            confidence = int(_clamp(68 + abs(score) * 0.28, 65, 94))
            headline = f"방어 비중 {w_pct['defense']:.0f}% 발동(점수 {score:+.1f}) — 전량 현금 대피"
        else:
            action = "HOLD"
            order_pct = 0.0
            headline = (
                f"하락 방어 우세(방어 {w_pct['defense']:.0f}% · 기울기 {macro_slope_atr:+.2f}σ) — 매수 차단 · 현금 방어"
                if not has_position
                else f"하락 방어 경계({unrealized_pct:+.2f}%) — 최소 보유 점검 중"
            )
    elif adaptive_regime == "bull_trend":
        # Trend Dominant -> Build volatility-targeted core, ignore 1h whipsaw noise
        if has_position and holding_hours >= min_hold and score <= (sell_threshold - 4.0) and spot < ema_macro:
            action = "SELL"
            order_pct = 100.0
            confidence = int(_clamp(66 + abs(score) * 0.3, 62, 92))
            headline = f"추세 구조 이탈(장기선 하회 · 점수 {score:+.1f}) — 전량 청산"
        elif has_position and (not partial_tp_done) and rsi14 >= 76.0 and unrealized_pct >= 3.5:
            action = "SELL"
            order_pct = 30.0
            is_partial_tp = True
            confidence = 76
            headline = f"추세장 극과열(RSI {rsi14:.1f} · 수익 {unrealized_pct:+.1f}%) — 1회 한정 30% 분할 익절"
        elif (
            can_buy
            and rsi14 < 72.0
            and ((er >= 0.35 and adx14 >= 24.0) or bb_b <= 0.84 or rsi14 <= 60.0)
            and (score >= buy_threshold or (rsi14 <= 47.0 and mod_scores["trend"] >= 20.0))
        ):
            action = "BUY"
            if exposure_pct < 20.0 and score >= (buy_threshold + 16.0):
                order_pct = 75.0
                headline = f"추세 우세({w_pct['trend']:.0f}% · ER {er:.2f}) — 코어 75% 진입"
            elif rsi14 <= 47.0:
                order_pct = 65.0
                headline = f"추세 눌림목 매수(RSI {rsi14:.1f} · 점수 {score:+.1f}) — 가용 현금 65% 진입"
            else:
                order_pct = 60.0
                headline = f"추세 비중 확대(점수 {score:+.1f} · 한도 {max_exp_pct:.0f}%) — 60% 매수"
            confidence = int(_clamp(62 + max(0.0, score) * 0.35, 60, 93))
        else:
            action = "HOLD"
            order_pct = 0.0
            if circuit_breaker:
                headline = "일일 손실 서킷브레이커 발동 — 신규 매수 차단"
            elif sl_cooldown:
                headline = "장중 손절 직후 쿨다운 — 관망 유지"
            elif same_candle_traded:
                headline = "동일 1시간봉 중복 진입 방지 — 포지션 유지"
            elif low_edge_market:
                headline = f"저변동성 비용 필터(ATR {atr_pct:.2f}%) — 거래비용 절감 관망"
            elif has_position:
                headline = f"추세 코어 보유({exposure_pct:.1f}%/{max_exp_pct:.0f}% · {unrealized_pct:+.2f}%) — 노이즈 무시 홀딩"
            else:
                headline = f"추세 우세(ER {er:.2f} · RSI {rsi14:.1f}) — 최적 눌림목 대기"
    else:
        # Mean-Reversion Dominant -> Buy genuine oversold turns (RSI <= 38 turning up) ONLY when Defense is calm
        # Never bypass Defense weight or average down into a losing falling knife!
        safe_for_dip = (
            weights["defense"] < 0.28
            and macro_slope_atr > -0.25
            and ((not has_position) or unrealized_pct >= -0.8)
        )
        oversold_dip = safe_for_dip and (
            (score >= buy_threshold and rsi14 <= 38.0 and rsi14 > rsi_prev and bb_b <= 0.28)
            or (score >= 16.0 and rsi14 <= 34.0 and rsi14 > rsi_prev and mod_scores["meanrev"] >= 42.0)
        )
        meanrev_tp = (
            has_position
            and holding_hours >= 2.0
            and unrealized_pct >= 1.2
            and (rsi14 >= 65.0 or bb_b >= 0.86 or mod_scores["meanrev"] <= -32.0)
        )
        meanrev_fail = (
            has_position
            and holding_hours >= min_hold
            and (score <= -32.0 or weights["defense"] >= 0.38)
            and spot < ema_macro * 0.992
        )

        if meanrev_tp:
            action = "SELL"
            order_pct = 100.0
            confidence = 78
            headline = f"평균회귀 청산 목표 도달(RSI {rsi14:.1f} · 수익 {unrealized_pct:+.1f}%) — 전량 익절"
        elif meanrev_fail:
            action = "SELL"
            order_pct = 100.0
            confidence = int(_clamp(64 + abs(score) * 0.3, 60, 90))
            headline = f"평균회귀 지지 이탈(점수 {score:+.1f}) — 전량 리스크 축소"
        elif can_buy and oversold_dip:
            action = "BUY"
            order_pct = 55.0 if exposure_pct < 20.0 else 45.0
            headline = f"평균회귀 과매도 진입(회귀 {w_pct['meanrev']:.0f}% · AC {ac1:+.2f} · RSI {rsi14:.1f}) — {order_pct:.0f}% 매수"
            confidence = int(_clamp(62 + max(0.0, score) * 0.35, 58, 91))
        else:
            action = "HOLD"
            order_pct = 0.0
            if circuit_breaker:
                headline = "일일 손실 서킷브레이커 발동 — 신규 매수 차단"
            elif sl_cooldown:
                headline = "장중 손절 직후 쿨다운 — 관망 유지"
            elif same_candle_traded:
                headline = "동일 1시간봉 중복 진입 방지 — 포지션 점검"
            elif low_edge_market:
                headline = f"저변동성 비용 필터(ATR {atr_pct:.2f}%) — 거래비용 절감 관망"
            elif has_position:
                headline = f"평균회귀 포지션 유지({exposure_pct:.1f}% · {unrealized_pct:+.2f}%) — 목표가 대기"
            elif rsi14 >= 55.0:
                headline = f"평균회귀장 고점 구간(AC {ac1:+.2f} · RSI {rsi14:.1f}) — 추격 매수 금지"
            else:
                headline = f"평균회귀 탐색(회귀 {w_pct['meanrev']:.0f}% · 점수 {score:+.1f}) — 과매도 대기"

    macd_dir = "개선" if macd_delta >= 0 else "둔화"
    wf_delta_pp = float(wf_info.get("wf_delta", 0.0)) * 100.0
    wf_note = (
        f"워크포워드 보정 {wf_delta_pp:+.1f}%p(추세 {wf_info.get('trend_ret_pct', 0.0):+.1f}% vs 회귀 {wf_info.get('meanrev_ret_pct', 0.0):+.1f}%)"
        if wf_info.get("bars_tested", 0) > 0
        else "워크포워드 표본 축적 중"
    )

    if not snapshot.market_open:
        action_sentence = (
            f"현재 {snapshot.market_status_label} 상태이므로 주문은 보류하고 종목별 차트 DNA와 "
            f"적응형 배합비(추세 {w_pct['trend']:.0f}%·회귀 {w_pct['meanrev']:.0f}%·방어 {w_pct['defense']:.0f}%)만 갱신합니다."
        )
    elif action == "BUY":
        action_sentence = (
            f"[{regime_kr}] 배합비(추세 {w_pct['trend']:.0f}%·회귀 {w_pct['meanrev']:.0f}%·방어 {w_pct['defense']:.0f}%)에서 "
            f"점수 {score:+.1f}점(문턱 +{buy_threshold:.0f})을 충족해 변동성 타겟 한도({max_exp_pct:.0f}%) 내 "
            f"가용 현금 {order_pct:.0f}%를 매수하며 손절 -{sl_pct:.1f}% / 익절 +{tp_pct:.1f}%를 설정합니다."
        )
    elif action == "SELL":
        if is_partial_tp:
            action_sentence = (
                f"추세장 극과열(RSI {rsi14:.1f}, 미실현 {unrealized_pct:+.1f}%) 구간에서 1회 한정 30%만 분할 익절하고 "
                f"핵심 70% 물량은 추세 추종을 유지합니다."
            )
        elif time_stop_triggered:
            action_sentence = f"진입 후 {holding_hours:.1f}시간 동안 박스권 정체가 지속되어 시간 손절로 전량 현금화합니다."
        else:
            action_sentence = f"[{regime_kr}] 청산 규칙(점수 {score:+.1f}점, RSI {rsi14:.1f})에 따라 보유 물량 {order_pct:.0f}%를 정리합니다."
    else:
        action_sentence = (
            f"[{session_label}] 기준 거래비용(~{rt_cost_pct:.2f}%) 대비 기대수익과 차트 DNA를 감안해 현 포지션을 유지합니다."
        )

    briefing_summary = (
        f"{cfg.name}({cfg.short_name}) 현재가는 {format_price(spot, cfg)}(변동 {snapshot.change_24h_pct:+.2f}%)이며 "
        f"차트 DNA는 ER {er:.2f} · ADX {adx14:.1f} · 롤링 AC {ac1:+.2f} · ATR 백분위 {atr_pctile:.0f}%입니다. "
        f"이에 따라 [추세 {w_pct['trend']:.0f}% · 평균회귀 {w_pct['meanrev']:.0f}% · 방어 {w_pct['defense']:.0f}%]로 자동 배합되었습니다. "
        f"{action_sentence}"
    )

    key_factors = [
        f"차트 DNA 자가진단: 추세효율 ER {er:.2f} · ADX {adx14:.1f} · 롤링 자기상관 AC {ac1:+.2f} ({dna.get('dna_label_kr', regime_kr)})",
        f"적응형 전략 배합: 추세 {w_pct['trend']:.0f}%({mod_scores['trend']:+.0f}) · 평균회귀 {w_pct['meanrev']:.0f}%({mod_scores['meanrev']:+.0f}) · 방어 {w_pct['defense']:.0f}%({mod_scores['defense']:+.0f}) | {wf_note}",
        f"종목 정규화 구조: 중기선 {format_price(ema_mid, cfg)}({profile.ema_mid_bars}봉) / 장기선 {format_price(ema_macro, cfg)}({profile.ema_macro_bars}봉 · 기울기 {macro_slope_atr:+.2f}σ) · 4h {htf_trend}",
        f"변동성·세션 관리: ATR {atr_pct:.2f}%(백분위 {atr_pctile:.0f}%) → 동적 비중상한 {max_exp_pct:.0f}% · {session_label} · MACD {macd_hist:+.2f}({macd_dir})",
    ]

    be_trigger_pct = max(BREAKEVEN_TRIGGER_PCT, atr_pct * BREAKEVEN_ATR_MULT)
    risk_notes = (
        f"12h 지지 {format_price(dc_low, cfg)} / 저항 {format_price(dc_high, cfg)} · 12h VWAP {format_price(vwap12, cfg)}({dist_vwap12:+.2f}%). "
        f"변동성 국면({vol_bucket})에 맞춰 손절 -{sl_pct:.1f}% / 익절 +{tp_pct:.1f}%, 본절 트레일링 +{be_trigger_pct:.1f}%를 동적 적용합니다."
    )
    next_watch = (
        f"다음 회차에는 종목 장기선({format_price(ema_macro, cfg)}) 대비 위치와 "
        f"추세효율(ER {er:.2f})·롤링 AC({ac1:+.2f}) 변화에 따른 전략 배합비 이동을 추적합니다."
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
        max_exposure_ratio=dyn_max_exp,
        is_bull_trend=(adaptive_regime == "bull_trend"),
    )
