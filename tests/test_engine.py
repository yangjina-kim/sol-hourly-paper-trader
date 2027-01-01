"""Comprehensive unit and end-to-end simulation tests for the SOL/KRW short-term quant paper trader."""

from __future__ import annotations

import json
import math
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest import mock

from src.adaptive_meta import compute_adaptive_meta, compute_module_scores
from src.config import ASSETS, FEE_RATE, INITIAL_CAPITAL_KRW, KST, MAX_POSITION_RATIO, get_asset_profile
from src.indicators import compute_candle_indicator_series, compute_indicators, rsi_series
from src.market_data import Candle, MarketSnapshot, fetch_bithumb_snapshot, is_market_open, merge_candles
from src.portfolio import (
    build_portfolio_context,
    check_intrabar_triggers,
    create_initial_state,
    estimate_execution_slippage,
    execute_decision,
    finalize_cycle_metrics,
    is_sl_cooldown_active,
    portfolio_equity,
    refresh_daily_guardrails,
)
from src.regime_analyzer import (
    analyze_chart_dna,
    classify_session_phase,
    compute_adx,
    compute_kaufman_er,
    compute_rolling_autocorr,
    compute_vol_regime,
)
from src.report_builder import (
    build_portfolio_aggregate,
    compute_version_performance,
    enrich_trades_with_post_24h,
    extract_version_changes,
    save_split_dashboard_files,
)
from src.run_cycle import run_hourly_cycle
from src.strategy import TradingDecision, decide_trade


def _make_synthetic_snapshot(
    base_price: float = 250_000.0,
    trend_per_bar: float = 400.0,
    wave_amp: float = 2_500.0,
    hour_offset: int = 0,
    override_last_low: float | None = None,
    override_last_high: float | None = None,
    spot_override: float | None = None,
    market: str = "KRW-SOL",
    source: str = "upbit",
    market_open: bool = True,
    market_status_label: str = "24시간 운영 중",
    bar_range: float | None = None,
) -> MarketSnapshot:
    now_utc = datetime(2026, 11, 25, 12, 17, 0, tzinfo=timezone.utc) + timedelta(hours=hour_offset)
    now_kst = now_utc.astimezone(KST)
    half_range = bar_range if bar_range is not None else max(base_price * 0.0048, 0.5)

    candles_1h: list[Candle] = []
    for i in range(180):
        bar_dt = now_utc.replace(minute=0, second=0, microsecond=0) - timedelta(hours=180 - i)
        close = base_price + (i - 120) * trend_per_bar + math.sin(i / 4.5) * wave_amp
        open_p = close - trend_per_bar * 0.5
        high = max(open_p, close) + half_range
        low = min(open_p, close) - half_range
        if i == 179:
            if override_last_low is not None:
                low = override_last_low
            if override_last_high is not None:
                high = override_last_high
        vol = 1200.0 + (i % 7) * 180.0
        candles_1h.append(
            Candle(
                timestamp_ms=int(bar_dt.timestamp() * 1000),
                time_utc=bar_dt.strftime("%Y-%m-%dT%H:%M:%SZ"),
                time_kst=bar_dt.astimezone(KST).strftime("%Y-%m-%d %H:%M:%S KST"),
                open=round(open_p, 2),
                high=round(high, 2),
                low=round(low, 2),
                close=round(close, 2),
                volume=vol,
                quote_volume=close * vol,
            )
        )

    candles_4h = candles_1h[::4][-55:]
    spot = spot_override if spot_override is not None else candles_1h[-1].close
    return MarketSnapshot(
        source=source,
        market=market,
        fetched_at_utc=now_utc.strftime("%Y-%m-%dT%H:%M:%SZ"),
        fetched_at_kst=now_kst.strftime("%Y-%m-%d %H:%M:%S KST"),
        spot_price=spot,
        change_24h_pct=round(((spot / candles_1h[-24].close) - 1.0) * 100.0, 2),
        change_24h_krw=round(spot - candles_1h[-24].close, 2),
        high_24h=max(c.high for c in candles_1h[-24:]),
        low_24h=min(c.low for c in candles_1h[-24:]),
        volume_24h_sol=sum(c.volume for c in candles_1h[-24:]),
        turnover_24h_krw=sum(c.quote_volume for c in candles_1h[-24:]),
        best_ask=spot + (spot * 0.0002),
        best_bid=spot - (spot * 0.0002),
        spread_bps=4.0,
        orderbook_imbalance=0.15,
        candles_1h=candles_1h,
        current_candle_1h=None,
        candles_4h=candles_4h,
        market_open=market_open,
        market_status_label=market_status_label,
    )


class TestSolPaperTrader(unittest.TestCase):
    def test_indicators_uptrend_vs_downtrend(self) -> None:
        up_snap = _make_synthetic_snapshot(trend_per_bar=700.0, wave_amp=500.0)
        up_ind = compute_indicators(up_snap)
        self.assertEqual(up_ind["fast_alignment"], "bullish")
        self.assertEqual(up_ind["htf_trend"], "uptrend")
        self.assertGreater(up_ind["quant_score"], 24.0)
        self.assertTrue(0.0 <= up_ind["rsi14"] <= 100.0)

        down_snap = _make_synthetic_snapshot(base_price=320_000.0, trend_per_bar=-700.0, wave_amp=500.0)
        down_ind = compute_indicators(down_snap)
        self.assertEqual(down_ind["fast_alignment"], "bearish")
        self.assertEqual(down_ind["htf_trend"], "downtrend")
        self.assertLess(down_ind["quant_score"], -24.0)

    def test_rsi_bounds(self) -> None:
        flat = [100.0] * 30
        vals = rsi_series(flat, 14)
        self.assertEqual(len(vals), 30)
        rising = [100.0 + i for i in range(30)]
        self.assertGreater(rsi_series(rising, 14)[-1], 95.0)

    def test_max_position_exposure_cap_and_fees(self) -> None:
        snap = _make_synthetic_snapshot(base_price=250_000.0, trend_per_bar=0.0, wave_amp=0.0, spot_override=250_000.0)
        state = create_initial_state(snap)
        buy_all = TradingDecision(
            action="BUY",
            order_pct=100.0,
            confidence=85,
            stop_loss_pct=2.0,
            take_profit_pct=4.0,
            headline="테스트 전액 매수 요청",
            briefing_summary="테스트",
            key_factors=["테스트"],
            risk_notes="테스트",
            next_watch="테스트",
        )
        trade, note = execute_decision(state, snap, buy_all)
        self.assertIsNotNone(trade)
        self.assertIsNone(note)
        eq = portfolio_equity(state, snap.spot_price)
        exposure = (state["sol_qty"] * snap.spot_price) / eq
        self.assertLessEqual(exposure, MAX_POSITION_RATIO + 0.001)
        self.assertAlmostEqual(trade["fee_krw"], round(trade["krw_amount"] * FEE_RATE), delta=2)

    def test_intrabar_stop_loss_triggers_conservatively(self) -> None:
        snap1 = _make_synthetic_snapshot(base_price=250_000.0, trend_per_bar=0.0, wave_amp=0.0, spot_override=250_000.0)
        state = create_initial_state(snap1)
        buy_dec = TradingDecision(
            action="BUY",
            order_pct=50.0,
            confidence=80,
            stop_loss_pct=2.0,
            take_profit_pct=4.0,
            headline="분할 매수",
            briefing_summary="테스트",
            key_factors=["테스트"],
            risk_notes="테스트",
            next_watch="테스트",
        )
        t_buy, _ = execute_decision(state, snap1, buy_dec)
        self.assertIsNotNone(t_buy)
        state["last_run_ts_ms"] = int(datetime(2026, 11, 25, 12, 17, 0, tzinfo=timezone.utc).timestamp() * 1000)
        sl_price = state["stop_loss_price"]
        tp_price = state["take_profit_price"]
        self.assertIsNotNone(sl_price)
        self.assertIsNotNone(tp_price)

        snap2 = _make_synthetic_snapshot(
            base_price=250_000.0,
            trend_per_bar=0.0,
            wave_amp=0.0,
            hour_offset=1,
            override_last_low=sl_price - 500.0,
            override_last_high=tp_price + 500.0,
            spot_override=250_000.0,
        )
        t_exit = check_intrabar_triggers(state, snap2)
        self.assertIsNotNone(t_exit)
        self.assertEqual(t_exit["trigger"], "stop_loss")
        self.assertEqual(state["sol_qty"], 0.0)
        self.assertLess(t_exit["realized_pnl_krw"], 0.0)

    def test_daily_circuit_breaker_blocks_new_buys(self) -> None:
        snap = _make_synthetic_snapshot(base_price=250_000.0, trend_per_bar=0.0, wave_amp=0.0, spot_override=250_000.0)
        state = create_initial_state(snap)
        state["cash_krw"] = INITIAL_CAPITAL_KRW * 0.94
        refresh_daily_guardrails(state, snap.spot_price, snap.fetched_at_kst)
        self.assertTrue(state["daily_circuit_breaker_active"])

        buy_dec = TradingDecision(
            action="BUY",
            order_pct=40.0,
            confidence=90,
            stop_loss_pct=2.0,
            take_profit_pct=4.0,
            headline="매수 시도",
            briefing_summary="테스트",
            key_factors=["테스트"],
            risk_notes="테스트",
            next_watch="테스트",
        )
        trade, note = execute_decision(state, snap, buy_dec)
        self.assertIsNone(trade)
        self.assertIsNotNone(note)
        self.assertIn("차단", note)

    def test_shortterm_time_stop_and_breakeven_trailing_stop(self) -> None:
        snap = _make_synthetic_snapshot(base_price=100_000.0, trend_per_bar=0.0, wave_amp=200.0, spot_override=100_000.0)
        ind = compute_indicators(snap)
        ind["quant_score"] = 5.0  # Stagnant neutral momentum
        ind["adaptive_regime"] = "range_meanrev"

        # 1) Holding 25 hours (>= 24h TIME_STOP_HOURS) with +0.2% flat PnL -> Time-Stop must exit 100%
        ctx = {
            "exposure_pct": 35.0,
            "sol_qty": 35.0,
            "unrealized_pnl_pct": 0.2,
            "holding_hours": 25.0,
            "daily_circuit_breaker_active": False,
            "sl_cooldown_active": False,
            "same_candle_buy_blocked": False,
            "partial_tp_done": False,
        }
        dec = decide_trade(snap, ind, ctx)
        self.assertEqual(dec.action, "SELL")
        self.assertEqual(dec.order_pct, 100.0)
        self.assertIn("시간 손절", dec.headline)

        # 2) Breakeven + trailing stop locks SL >= avg_entry * 1.004 once unrealized >= +2.5%
        state = create_initial_state(snap)
        buy_dec = TradingDecision(
            action="BUY",
            order_pct=40.0,
            confidence=80,
            stop_loss_pct=2.8,
            take_profit_pct=5.0,
            headline="매수",
            briefing_summary="테스트",
            key_factors=["테스트"],
            risk_notes="테스트",
            next_watch="테스트",
        )
        execute_decision(state, snap, buy_dec)
        avg_entry = state["avg_entry_price"]
        up_snap = _make_synthetic_snapshot(
            base_price=100_000.0,
            trend_per_bar=0.0,
            wave_amp=0.0,
            hour_offset=2,
            spot_override=round(avg_entry * 1.030, 1),
        )
        hold_dec = TradingDecision(
            action="HOLD",
            order_pct=0.0,
            confidence=65,
            stop_loss_pct=2.8,
            take_profit_pct=5.0,
            headline="유지",
            briefing_summary="테스트",
            key_factors=["테스트"],
            risk_notes="테스트",
            next_watch="테스트",
        )
        execute_decision(state, up_snap, hold_dec)
        self.assertGreaterEqual(state["stop_loss_price"], round(avg_entry * 1.004, 1))

    def test_duplicate_candle_buy_guard_prevents_double_entry(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            data_dir = tmp_path / "data"
            dash_path = tmp_path / "docs" / "data" / "dashboard.json"
            readme_path = tmp_path / "README.md"
            readme_path.write_text("# Test\n<!-- LIVE_SUMMARY_START -->\nold\n<!-- LIVE_SUMMARY_END -->\n", encoding="utf-8")

            # Confirmed bull_trend with healthy pullback (RSI ~55-65) so v3 buys on Run 1
            snap1 = _make_synthetic_snapshot(base_price=240_000.0, trend_per_bar=180.0, wave_amp=2_200.0, hour_offset=0)
            patched = list(snap1.candles_1h)
            base_c = patched[-6].close
            pullback_offsets = [-2_000.0, -3_200.0, -2_800.0, -1_800.0, -600.0]
            for idx, off in zip(range(len(patched) - 5, len(patched)), pullback_offsets):
                c = patched[idx]
                new_close = base_c + off
                new_open = new_close - 150.0
                patched[idx] = Candle(
                    timestamp_ms=c.timestamp_ms,
                    time_utc=c.time_utc,
                    time_kst=c.time_kst,
                    open=new_open,
                    high=new_close + 300.0,
                    low=new_open - 300.0,
                    close=new_close,
                    volume=c.volume * 1.4,
                    quote_volume=new_close * c.volume * 1.4,
                )
            snap_breakout = MarketSnapshot(
                **{
                    **snap1.__dict__,
                    "spot_price": patched[-1].close,
                    "candles_1h": patched,
                }
            )
            p1 = run_hourly_cycle(snapshot=snap_breakout, data_dir=data_dir, dashboard_path=dash_path, readme_path=readme_path)
            self.assertIn("BUY", p1["latest_briefing"]["executed_sides"])

            # Second run landing in the EXACT same closed candle must NOT buy again
            p2 = run_hourly_cycle(snapshot=snap_breakout, data_dir=data_dir, dashboard_path=dash_path, readme_path=readme_path)
            self.assertEqual(p2["latest_briefing"]["decision"]["action"], "HOLD")
            self.assertEqual(p2["latest_briefing"]["executed_sides"], [])

    def test_realistic_slippage_model_orderbook_vol_and_triggers(self) -> None:
        asks = (
            (100_050.0, 10.0),
            (100_150.0, 15.0),
            (100_300.0, 30.0),
        )
        rate_buy, breakdown_buy = estimate_execution_slippage(
            side="BUY",
            ref_price=100_000.0,
            order_krw=5_000_000.0,
            spread_bps=6.0,
            atr14_pct=1.8,
            trigger="quant_shortterm",
            orderbook_asks=asks,
        )
        self.assertGreater(breakdown_buy["book_bps"], 15.0)
        self.assertAlmostEqual(breakdown_buy["vol_bps"], 4.0, places=2)
        self.assertAlmostEqual(rate_buy * 10_000.0, breakdown_buy["book_bps"] + breakdown_buy["vol_bps"], places=1)

        rate_sl, breakdown_sl = estimate_execution_slippage(
            side="SELL",
            ref_price=100_000.0,
            order_krw=5_000_000.0,
            spread_bps=8.0,
            atr14_pct=2.0,
            trigger="stop_loss",
        )
        self.assertAlmostEqual(breakdown_sl["event_bps"], 12.0, places=2)
        self.assertGreater(rate_sl, 0.0020)

        rate_tp, breakdown_tp = estimate_execution_slippage(
            side="SELL",
            ref_price=100_000.0,
            order_krw=5_000_000.0,
            spread_bps=12.0,
            atr14_pct=3.0,
            trigger="take_profit",
        )
        self.assertAlmostEqual(rate_tp, 0.0001, places=6)
        self.assertAlmostEqual(breakdown_tp["event_bps"], 1.0, places=2)

        # Scaled size-impact thresholds: 10M KRW / $10k USD baseline, 50% order (50M KRW / $50k) adds +2.0 bps
        _, br_krw_base = estimate_execution_slippage(
            side="BUY",
            ref_price=100_000.0,
            order_krw=10_000_000.0,
            spread_bps=6.0,
            atr14_pct=0.5,
            base_slippage_rate=0.0005,
            quote_currency="KRW",
        )
        _, br_krw_50m = estimate_execution_slippage(
            side="BUY",
            ref_price=100_000.0,
            order_krw=50_000_000.0,
            spread_bps=6.0,
            atr14_pct=0.5,
            base_slippage_rate=0.0005,
            quote_currency="KRW",
        )
        self.assertAlmostEqual(br_krw_base["book_bps"], 5.0, places=2)
        self.assertAlmostEqual(br_krw_50m["book_bps"], 7.0, places=2)

        _, br_usd_base = estimate_execution_slippage(
            side="BUY",
            ref_price=100.0,
            order_krw=10_000.0,
            spread_bps=6.0,
            atr14_pct=0.5,
            base_slippage_rate=0.0005,
            quote_currency="USD",
        )
        _, br_usd_50k = estimate_execution_slippage(
            side="BUY",
            ref_price=100.0,
            order_krw=50_000.0,
            spread_bps=6.0,
            atr14_pct=0.5,
            base_slippage_rate=0.0005,
            quote_currency="USD",
        )
        self.assertAlmostEqual(br_usd_base["book_bps"], 5.0, places=2)
        self.assertAlmostEqual(br_usd_50k["book_bps"], 7.0, places=2)

    def test_end_to_end_multi_hour_persistence(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            data_dir = tmp_path / "data"
            dash_path = tmp_path / "docs" / "data" / "dashboard.json"
            readme_path = tmp_path / "README.md"
            readme_path.write_text("# Test\n<!-- LIVE_SUMMARY_START -->\nold\n<!-- LIVE_SUMMARY_END -->\n", encoding="utf-8")

            for h in range(3):
                snap = _make_synthetic_snapshot(
                    base_price=240_000.0 + h * 3_500.0,
                    trend_per_bar=600.0,
                    wave_amp=800.0,
                    hour_offset=h,
                )
                payload = run_hourly_cycle(
                    snapshot=snap,
                    dry_run=False,
                    data_dir=data_dir,
                    dashboard_path=dash_path,
                    readme_path=readme_path,
                )

            self.assertEqual(payload["summary"]["run_count"], 3)
            self.assertEqual(len(payload["series"]), 3)
            self.assertTrue(dash_path.exists())
            saved_dash = json.loads(dash_path.read_text(encoding="utf-8"))
            self.assertEqual(saved_dash["schema_version"], 2)
            sol_saved = saved_dash["accounts"]["sol"]
            self.assertEqual(sol_saved["summary"]["run_count"], 3)
            self.assertEqual(sol_saved["latest_briefing"]["decision"]["model_name"], "quant-adaptive-v4.1")
            self.assertEqual(sol_saved["current_model"], "quant-adaptive-v4.1")
            self.assertEqual(sol_saved["summary"]["current_model"], "quant-adaptive-v4.1")
            self.assertEqual(sol_saved["reset_info"]["model_name"], "quant-adaptive-v4.1")
            self.assertEqual(sol_saved["reset_info"]["time_kst"], sol_saved["summary"]["reset_at_kst"])
            self.assertIn("cumulative_slippage_krw", sol_saved["summary"])
            self.assertIn("최신 정각 멀티 계좌 브리핑", readme_path.read_text(encoding="utf-8"))

    def test_extract_version_changes_detects_engine_transition(self) -> None:
        history = [
            {
                "run_id": 1,
                "time_kst": "2026-11-25 18:17:00 KST",
                "time_utc": "2026-11-25T09:17:00Z",
                "decision": {"model_name": "quant-multifactor-v1"},
            },
            {
                "run_id": 2,
                "time_kst": "2026-11-25 19:17:00 KST",
                "time_utc": "2026-11-25T10:17:00Z",
                "decision": {"model_name": "quant-multifactor-v1"},
            },
            {
                "run_id": 3,
                "time_kst": "2026-11-25 20:17:00 KST",
                "time_utc": "2026-11-25T11:17:00Z",
                "decision": {"model_name": "quant-shortterm-v2"},
            },
            {
                "run_id": 4,
                "time_kst": "2026-11-25 21:17:00 KST",
                "time_utc": "2026-11-25T12:17:00Z",
                "decision": {"model_name": "quant-shortterm-v2"},
            },
        ]
        changes = extract_version_changes(history)
        self.assertEqual(len(changes), 1)
        self.assertEqual(changes[0]["run_id"], 3)
        self.assertEqual(changes[0]["from_model"], "quant-multifactor-v1")
        self.assertEqual(changes[0]["to_model"], "quant-shortterm-v2")
        self.assertEqual(changes[0]["model_name"], "quant-shortterm-v2")
        self.assertEqual(changes[0]["short_version"], "v2")
        self.assertEqual(changes[0]["label"], "v2 전환")

    def test_merge_candles_and_indicator_overlay_series(self) -> None:
        snap1 = _make_synthetic_snapshot(hour_offset=0)
        snap2 = _make_synthetic_snapshot(hour_offset=2)
        merged = merge_candles(snap1.candles_1h, snap2.candles_1h)
        self.assertEqual(len(merged), len(snap1.candles_1h) + 2)
        self.assertEqual(len({c.timestamp_ms for c in merged}), len(merged))

        overlay = compute_candle_indicator_series(merged, limit=120, decimals=1)
        self.assertEqual(len(overlay), 120)
        last = overlay[-1]
        for key in ("ts", "open", "high", "low", "close", "ema5", "ema13", "vwap12", "bb_upper", "bb_lower", "rsi14", "macd_hist"):
            self.assertIn(key, last)
            self.assertIsNotNone(last[key])

    def test_market_hours_crypto_krx_nasdaq(self) -> None:
        # Crypto is always open (even Sunday)
        sun_utc = datetime(2026, 11, 29, 3, 0, tzinfo=timezone.utc)
        self.assertTrue(is_market_open("crypto", sun_utc)[0])
        self.assertFalse(is_market_open("kr_stock", sun_utc)[0])
        self.assertFalse(is_market_open("us_stock", sun_utc)[0])

        # Wednesday 10:17 KST = 01:17 UTC -> KRX open, NASDAQ closed
        krx_open_utc = datetime(2026, 11, 25, 1, 17, tzinfo=timezone.utc)
        self.assertTrue(is_market_open("kr_stock", krx_open_utc)[0])
        self.assertFalse(is_market_open("us_stock", krx_open_utc)[0])

        # Wednesday 11:17 EST (winter) = 16:17 UTC -> NASDAQ open, KRX closed
        us_open_utc = datetime(2026, 11, 25, 16, 17, tzinfo=timezone.utc)
        self.assertFalse(is_market_open("kr_stock", us_open_utc)[0])
        self.assertTrue(is_market_open("us_stock", us_open_utc)[0])

    def test_hynix_integer_shares_and_krx_sell_tax(self) -> None:
        hynix = ASSETS["hynix"]
        snap = _make_synthetic_snapshot(
            base_price=210_000.0,
            trend_per_bar=0.0,
            wave_amp=0.0,
            spot_override=210_000.0,
            market=hynix.symbol,
            source="yahoo",
            market_open=True,
            market_status_label="KRX 정규장 개장",
        )
        state = create_initial_state(snap, asset=hynix)
        buy_dec = TradingDecision(
            action="BUY",
            order_pct=40.0,
            confidence=82,
            stop_loss_pct=2.0,
            take_profit_pct=4.0,
            headline="하이닉스 매수",
            briefing_summary="테스트",
            key_factors=["테스트"],
            risk_notes="테스트",
            next_watch="테스트",
        )
        t_buy, note = execute_decision(state, snap, buy_dec, asset=hynix)
        self.assertIsNotNone(t_buy)
        self.assertIsNone(note)
        # Must buy whole integer shares only
        self.assertEqual(t_buy["sol_qty"], float(int(t_buy["sol_qty"])))
        self.assertEqual(state["sol_qty"], float(int(state["sol_qty"])))
        self.assertAlmostEqual(t_buy["fee_krw"], round(t_buy["krw_amount"] * hynix.buy_fee_rate), delta=2)

        sell_dec = TradingDecision(
            action="SELL",
            order_pct=100.0,
            confidence=80,
            stop_loss_pct=2.0,
            take_profit_pct=4.0,
            headline="하이닉스 전량 매도",
            briefing_summary="테스트",
            key_factors=["테스트"],
            risk_notes="테스트",
            next_watch="테스트",
        )
        t_sell, _ = execute_decision(state, snap, sell_dec, asset=hynix)
        self.assertIsNotNone(t_sell)
        self.assertEqual(state["sol_qty"], 0.0)
        # KRX sell fee + STT (0.165%)
        self.assertAlmostEqual(t_sell["fee_krw"], round(t_sell["krw_amount"] * hynix.sell_fee_rate), delta=2)

    def test_nvda_usd_fractional_shares(self) -> None:
        nvda = ASSETS["nvda"]
        snap = _make_synthetic_snapshot(
            base_price=140.0,
            trend_per_bar=0.0,
            wave_amp=0.0,
            spot_override=140.0,
            market=nvda.symbol,
            source="yahoo",
            market_open=True,
            market_status_label="NASDAQ 정규장 개장",
            bar_range=0.8,
        )
        state = create_initial_state(snap, asset=nvda)
        self.assertEqual(state["initial_capital_krw"], 100_000.0)
        buy_dec = TradingDecision(
            action="BUY",
            order_pct=35.0,
            confidence=80,
            stop_loss_pct=2.0,
            take_profit_pct=4.0,
            headline="NVDA 매수",
            briefing_summary="테스트",
            key_factors=["테스트"],
            risk_notes="테스트",
            next_watch="테스트",
        )
        t_buy, note = execute_decision(state, snap, buy_dec, asset=nvda)
        self.assertIsNotNone(t_buy)
        self.assertIsNone(note)
        self.assertGreater(state["sol_qty"], 200.0)
        self.assertAlmostEqual(t_buy["fee_krw"], round(t_buy["krw_amount"] * nvda.buy_fee_rate, 2), delta=0.05)

    def test_closed_stock_market_initializes_without_phantom_trades(self) -> None:
        hynix = ASSETS["hynix"]
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            data_dir = tmp_path / "data"
            dash_path = tmp_path / "docs" / "data" / "dashboard.json"
            readme_path = tmp_path / "README.md"
            readme_path.write_text("# Test\n<!-- LIVE_SUMMARY_START -->\nold\n<!-- LIVE_SUMMARY_END -->\n", encoding="utf-8")

            closed_snap = _make_synthetic_snapshot(
                base_price=210_000.0,
                trend_per_bar=500.0,
                wave_amp=600.0,
                market=hynix.symbol,
                source="yahoo",
                market_open=False,
                market_status_label="KRX 장 마감 (평일 09:00~15:30 KST)",
            )
            m1 = run_hourly_cycle(
                snapshots_by_asset={"hynix": closed_snap},
                asset_ids=["hynix"],
                data_dir=data_dir,
                dashboard_path=dash_path,
                readme_path=readme_path,
            )
            acc1 = m1["accounts"]["hynix"]
            self.assertEqual(acc1["summary"]["run_count"], 1)
            self.assertEqual(acc1["latest_briefing"]["decision"]["action"], "HOLD")
            self.assertEqual(acc1["summary"]["total_trades"], 0)
            self.assertFalse(acc1["market"]["market_open"])

            # Second closed run must NOT increment run_count or execute trades
            closed_snap2 = _make_synthetic_snapshot(
                base_price=210_000.0,
                trend_per_bar=500.0,
                wave_amp=600.0,
                hour_offset=1,
                market=hynix.symbol,
                source="yahoo",
                market_open=False,
                market_status_label="KRX 장 마감 (평일 09:00~15:30 KST)",
            )
            m2 = run_hourly_cycle(
                snapshots_by_asset={"hynix": closed_snap2},
                asset_ids=["hynix"],
                data_dir=data_dir,
                dashboard_path=dash_path,
                readme_path=readme_path,
            )
            acc2 = m2["accounts"]["hynix"]
            self.assertEqual(acc2["summary"]["run_count"], 1)
            self.assertEqual(len(acc2["series"]), 1)
            self.assertEqual(acc2["summary"]["total_trades"], 0)

    def test_multi_asset_cycle_and_legacy_sol_migration(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            data_dir = tmp_path / "data"
            data_dir.mkdir(parents=True, exist_ok=True)
            dash_path = tmp_path / "docs" / "data" / "dashboard.json"
            readme_path = tmp_path / "README.md"
            readme_path.write_text("# Test\n<!-- LIVE_SUMMARY_START -->\nold\n<!-- LIVE_SUMMARY_END -->\n", encoding="utf-8")

            # Seed legacy SOL data with v1 model_name to verify seamless migration & version change detection
            legacy_sol_snap = _make_synthetic_snapshot(base_price=100_000.0, trend_per_bar=200.0, wave_amp=500.0, hour_offset=0)
            legacy_state = create_initial_state(legacy_sol_snap, asset=ASSETS["sol"])
            legacy_state["run_count"] = 1
            legacy_history = [
                {
                    "run_id": 1,
                    "time_kst": "2026-11-25 18:17:00 KST",
                    "time_utc": "2026-11-25T09:17:00Z",
                    "spot_price": 100_000.0,
                    "change_24h_pct": 1.0,
                    "equity_krw": 10_000_000.0,
                    "benchmark_krw": 10_000_000.0,
                    "return_pct": 0.0,
                    "benchmark_return_pct": 0.0,
                    "cash_krw": 10_000_000.0,
                    "sol_qty": 0.0,
                    "exposure_pct": 0.0,
                    "indicators": {"quant_score": 12.0, "rsi14": 50.0},
                    "decision": {"action": "HOLD", "model_name": "quant-multifactor-v1", "headline": "v1 관망"},
                    "executed_sides": [],
                }
            ]
            (data_dir / "state.json").write_text(json.dumps(legacy_state), encoding="utf-8")
            (data_dir / "history.json").write_text(json.dumps(legacy_history), encoding="utf-8")
            (data_dir / "trades.json").write_text("[]", encoding="utf-8")

            # Seed a stale dashboard with retired entries to verify active pruning
            dash_path.parent.mkdir(parents=True, exist_ok=True)
            dash_path.write_text(
                json.dumps(
                    {
                        "schema_version": 2,
                        "accounts": {
                            "btc": {"meta": {"quote": "KRW"}},
                            "nvda": {"meta": {"quote": "USD"}},
                            "sp500": {"meta": {"quote": "KRW"}},
                            "gold": {"meta": {"quote": "KRW"}},
                            "usdkrw": {"meta": {"quote": "KRW"}},
                        },
                    }
                ),
                encoding="utf-8",
            )

            snaps = {
                "sol": _make_synthetic_snapshot(base_price=102_000.0, trend_per_bar=300.0, wave_amp=500.0, hour_offset=1),
                "hynix": _make_synthetic_snapshot(
                    base_price=215_000.0,
                    trend_per_bar=400.0,
                    wave_amp=800.0,
                    hour_offset=1,
                    market="000660.KS",
                    source="yahoo",
                    market_open=True,
                    market_status_label="KRX 정규장 개장",
                ),
                "sp500_f": _make_synthetic_snapshot(
                    base_price=6_050.0,
                    trend_per_bar=8.0,
                    wave_amp=12.0,
                    hour_offset=1,
                    market="ES=F",
                    source="yahoo",
                    market_open=True,
                    market_status_label="글로벌 선물 23H 개장",
                    bar_range=22.0,
                ),
                "ant": _make_synthetic_snapshot(
                    base_price=118.0,
                    trend_per_bar=0.35,
                    wave_amp=0.55,
                    hour_offset=1,
                    market="ANT",
                    source="yahoo",
                    market_open=True,
                    market_status_label="NASDAQ 정규장 개장",
                    bar_range=0.9,
                ),
                "gold_f": _make_synthetic_snapshot(
                    base_price=2_750.0,
                    trend_per_bar=4.0,
                    wave_amp=7.0,
                    hour_offset=1,
                    market="GC=F",
                    source="yahoo",
                    market_open=True,
                    market_status_label="글로벌 선물 23H 개장",
                    bar_range=11.0,
                ),
                "usdt": _make_synthetic_snapshot(
                    base_price=1_450.0,
                    trend_per_bar=0.8,
                    wave_amp=1.5,
                    hour_offset=1,
                    market="KRW-USDT",
                    source="upbit",
                    market_open=True,
                    market_status_label="24시간 운영 중",
                    bar_range=3.0,
                ),
                "kodex_inv": _make_synthetic_snapshot(
                    base_price=112.0,
                    trend_per_bar=0.4,
                    wave_amp=1.0,
                    hour_offset=1,
                    market="252670.KS",
                    source="yahoo",
                    market_open=True,
                    market_status_label="KRX 정규장 개장",
                    bar_range=2.0,
                ),
                "sqqq": _make_synthetic_snapshot(
                    base_price=32.5,
                    trend_per_bar=0.15,
                    wave_amp=0.35,
                    hour_offset=1,
                    market="SQQQ",
                    source="yahoo",
                    market_open=True,
                    market_status_label="NASDAQ 정규장 개장",
                    bar_range=0.6,
                ),
            }
            multi = run_hourly_cycle(
                snapshots_by_asset=snaps,
                data_dir=data_dir,
                dashboard_path=dash_path,
                readme_path=readme_path,
            )
            active_ids = {"sol", "usdt", "hynix", "kodex_inv", "sp500_f", "gold_f", "ant", "sqqq"}
            self.assertEqual(multi["schema_version"], 2)
            self.assertEqual(set(multi["accounts"].keys()), active_ids)
            self.assertEqual(
                multi["asset_order"],
                ["sol", "usdt", "hynix", "kodex_inv", "sp500_f", "gold_f", "ant", "sqqq"],
            )
            quotes_in_order = [ASSETS[aid].quote_currency for aid in multi["asset_order"]]
            self.assertEqual(quotes_in_order, ["KRW", "KRW", "KRW", "KRW", "USD", "USD", "USD", "USD"])
            for retired in ("btc", "nvda", "sp500", "gold", "usdkrw"):
                self.assertNotIn(retired, multi["accounts"])
            self.assertEqual(multi["portfolio"]["mode"], "currency_split")
            self.assertEqual(multi["portfolio"]["by_currency"]["KRW"]["account_count"], 4)
            self.assertEqual(multi["portfolio"]["by_currency"]["KRW"]["total_initial"], 400_000_000)
            self.assertEqual(multi["portfolio"]["by_currency"]["USD"]["account_count"], 4)
            self.assertEqual(multi["portfolio"]["by_currency"]["USD"]["total_initial"], 400_000.0)

            sol_acc = multi["accounts"]["sol"]
            self.assertEqual(sol_acc["summary"]["run_count"], 2)
            self.assertEqual(len(sol_acc["version_changes"]), 1)
            self.assertEqual(sol_acc["version_changes"][0]["label"], "v4.1 전환")
            self.assertGreater(len(sol_acc["candles_recent"]), 50)
            for aid in active_ids:
                self.assertTrue((data_dir / "accounts" / aid / "candles.json").exists(), f"Missing candles for {aid}")

            readme_txt = readme_path.read_text(encoding="utf-8")
            for expected_name in (
                "솔라나",
                "SK하이닉스",
                "S&P500 선물",
                "앤트로픽",
                "COMEX 금 선물",
                "테더 (USD/KRW)",
                "KODEX 인버스2X",
                "나스닥 인버스3X",
            ):
                self.assertIn(expected_name, readme_txt)

    def test_v3_bear_crash_blocks_falling_knife_and_exits(self) -> None:
        crash_snap = _make_synthetic_snapshot(base_price=320_000.0, trend_per_bar=-700.0, wave_amp=400.0)
        ind = compute_indicators(crash_snap)
        self.assertEqual(ind["adaptive_regime"], "bear_crash")
        self.assertLess(ind["quant_score"], -20.0)

        # Flat account: MUST NOT catch falling knife
        flat_ctx = {
            "exposure_pct": 0.0,
            "sol_qty": 0.0,
            "unrealized_pnl_pct": 0.0,
            "holding_hours": 0.0,
            "daily_circuit_breaker_active": False,
            "sl_cooldown_active": False,
            "same_candle_buy_blocked": False,
            "partial_tp_done": False,
        }
        dec_flat = decide_trade(crash_snap, ind, flat_ctx)
        self.assertEqual(dec_flat.action, "HOLD")

        # Holding account: MUST exit 100% defensively
        held_ctx = {**flat_ctx, "exposure_pct": 50.0, "sol_qty": 20.0, "holding_hours": 5.0}
        dec_held = decide_trade(crash_snap, ind, held_ctx)
        self.assertEqual(dec_held.action, "SELL")
        self.assertEqual(dec_held.order_pct, 100.0)

    def test_v3_partial_tp_fires_at_most_once_per_position(self) -> None:
        bull_snap = _make_synthetic_snapshot(base_price=100_000.0, trend_per_bar=500.0, wave_amp=200.0)
        ind = compute_indicators(bull_snap)
        ind["adaptive_regime"] = "bull_trend"
        ind["rsi14"] = 79.0

        state = create_initial_state(bull_snap)
        buy_dec = TradingDecision(
            action="BUY",
            order_pct=60.0,
            confidence=80,
            stop_loss_pct=3.0,
            take_profit_pct=6.0,
            headline="상승장 진입",
            briefing_summary="테스트",
            key_factors=["테스트"],
            risk_notes="테스트",
            next_watch="테스트",
        )
        execute_decision(state, bull_snap, buy_dec)
        self.assertFalse(state["partial_tp_done"])

        # First extreme overheat (+4.5% unrealized, RSI 79) -> 30% partial TP fires ONCE
        ctx1 = build_portfolio_context(state, bull_snap.spot_price * 1.045, now_kst_str=bull_snap.fetched_at_kst)
        ctx1["unrealized_pnl_pct"] = 4.5
        dec1 = decide_trade(bull_snap, ind, ctx1)
        self.assertEqual(dec1.action, "SELL")
        self.assertEqual(dec1.order_pct, 30.0)
        self.assertTrue(dec1.is_partial_tp)

        t_tp, _ = execute_decision(state, bull_snap, dec1)
        self.assertIsNotNone(t_tp)
        self.assertTrue(state["partial_tp_done"])

        # Next hour still RSI 79 & +5.0% -> MUST NOT slice again!
        ctx2 = build_portfolio_context(state, bull_snap.spot_price * 1.05, now_kst_str=bull_snap.fetched_at_kst)
        ctx2["unrealized_pnl_pct"] = 5.0
        dec2 = decide_trade(bull_snap, ind, ctx2)
        self.assertEqual(dec2.action, "HOLD")

    def test_v3_fair_stock_benchmark_syncs_on_first_open_session(self) -> None:
        hynix = ASSETS["hynix"]
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            data_dir = tmp_path / "data"
            dash_path = tmp_path / "docs" / "data" / "dashboard.json"
            readme_path = tmp_path / "README.md"
            readme_path.write_text("# Test\n<!-- LIVE_SUMMARY_START -->\nold\n<!-- LIVE_SUMMARY_END -->\n", encoding="utf-8")

            # Friday after-hours boot at 1,100,000원 (KRX closed)
            fri_closed = _make_synthetic_snapshot(
                base_price=1_100_000.0,
                trend_per_bar=0.0,
                wave_amp=0.0,
                spot_override=1_100_000.0,
                market=hynix.symbol,
                source="yfinance",
                market_open=False,
                market_status_label="KRX 장 마감",
            )
            run_hourly_cycle(
                snapshots_by_asset={"hynix": fri_closed},
                asset_ids=["hynix"],
                data_dir=data_dir,
                dashboard_path=dash_path,
                readme_path=readme_path,
            )

            # Monday morning open gaps UP +9.1% to 1,200,000원!
            mon_open = _make_synthetic_snapshot(
                base_price=1_200_000.0,
                trend_per_bar=0.0,
                wave_amp=0.0,
                hour_offset=64,
                spot_override=1_200_000.0,
                market=hynix.symbol,
                source="yfinance",
                market_open=True,
                market_status_label="KRX 정규장 개장",
            )
            m2 = run_hourly_cycle(
                snapshots_by_asset={"hynix": mon_open},
                asset_ids=["hynix"],
                data_dir=data_dir,
                dashboard_path=dash_path,
                readme_path=readme_path,
            )
            # Fair benchmark must sync to Monday's open (1,200,000원), NOT show a fake +9.1% gap handicap!
            bm_ret = m2["accounts"]["hynix"]["summary"]["benchmark_return_pct"]
            self.assertAlmostEqual(bm_ret, -0.02, delta=0.05)

    def test_v4_chart_dna_metrics_and_session_phases(self) -> None:
        # 1) Kaufman ER: linear trend -> ~1.0, alternating chop -> ~0.0
        linear = [100.0 + i * 2.0 for i in range(40)]
        zigzag = [100.0 + (2.0 if i % 2 == 0 else -2.0) for i in range(40)]
        self.assertGreater(compute_kaufman_er(linear, 20), 0.95)
        self.assertLess(compute_kaufman_er(zigzag, 20), 0.10)

        # 2) Autocorrelation: alternating zigzag has strongly negative lag-1 AC
        ac1_zig, _ = compute_rolling_autocorr(zigzag, 30)
        self.assertLess(ac1_zig, -0.5)

        # 3) ADX & vol regime on trending synthetic snapshot
        up_snap = _make_synthetic_snapshot(trend_per_bar=750.0, wave_amp=200.0)
        adx, plus_di, minus_di = compute_adx(up_snap.candles_1h, 14)
        self.assertGreater(adx, 20.0)
        self.assertGreater(plus_di, minus_di)
        atr_pctile, bb_z, bucket = compute_vol_regime(up_snap.candles_1h, 120)
        self.assertTrue(0.0 <= atr_pctile <= 100.0)
        self.assertIn(bucket, ("low", "normal", "high"))

        # 4) Session phases across crypto/KRX/NASDAQ
        self.assertEqual(classify_session_phase(ASSETS["sol"], "2026-11-29T03:00:00Z", True)[0], "weekend_thin")
        self.assertEqual(classify_session_phase(ASSETS["sol"], "2026-11-25T03:00:00Z", True)[0], "weekday_active")
        self.assertEqual(classify_session_phase(ASSETS["hynix"], "2026-11-25T00:17:00Z", True)[0], "open_hour")
        self.assertEqual(classify_session_phase(ASSETS["hynix"], "2026-11-25T05:30:00Z", True)[0], "pre_close")
        self.assertEqual(classify_session_phase(ASSETS["nvda"], "2026-11-25T14:45:00Z", True)[0], "open_hour")
        self.assertEqual(classify_session_phase(ASSETS["nvda"], "2026-11-25T20:15:00Z", True)[0], "pre_close")

        # 5) Per-asset trading-day scale calibration
        self.assertEqual(get_asset_profile("sol").bars_per_day, 24)
        self.assertEqual(get_asset_profile("hynix").bars_per_day, 7)
        self.assertEqual(get_asset_profile("nvda").bars_per_day, 7)
        dna_hynix = analyze_chart_dna(up_snap.candles_1h, up_snap.spot_price, asset=ASSETS["hynix"], fetched_at_utc="2026-11-25T02:17:00Z", market_open=True)
        self.assertEqual(dna_hynix["ema_macro_bars"], 42)
        self.assertTrue(0.40 <= dna_hynix["dynamic_max_exposure"] <= 0.88)

    def test_v4_adaptive_meta_blending_bounds_smoothing_and_hard_defense(self) -> None:
        up_snap = _make_synthetic_snapshot(trend_per_bar=600.0, wave_amp=400.0)
        ind_up = compute_indicators(up_snap, asset=ASSETS["sol"])
        meta_up = ind_up["adaptive_meta"]
        w = meta_up["weights"]
        self.assertAlmostEqual(w["trend"] + w["meanrev"] + w["defense"], 1.0, places=2)
        self.assertGreaterEqual(meta_up["walkforward"]["wf_delta"], -0.15)
        self.assertLessEqual(meta_up["walkforward"]["wf_delta"], 0.15)
        self.assertFalse(meta_up["hard_defense"])

        # EMA smoothing slows non-crash weight shifts compared to raw previous weights
        prev = {"trend": 0.10, "meanrev": 0.80, "defense": 0.10}
        ind_smoothed = compute_indicators(up_snap, asset=ASSETS["sol"], prev_weights=prev)
        self.assertLess(ind_smoothed["adaptive_meta"]["weights"]["trend"], w["trend"])

        # Hard Defense Override MUST bypass EMA smoothing immediately during sharp breakdown
        crash_snap = _make_synthetic_snapshot(base_price=320_000.0, trend_per_bar=-850.0, wave_amp=250.0)
        prev_bull = {"trend": 0.85, "meanrev": 0.10, "defense": 0.05}
        ind_crash = compute_indicators(crash_snap, asset=ASSETS["sol"], prev_weights=prev_bull)
        self.assertTrue(ind_crash["adaptive_meta"]["hard_defense"])
        self.assertGreaterEqual(ind_crash["adaptive_meta"]["weights"]["defense"], 0.68)
        self.assertEqual(ind_crash["adaptive_regime"], "bear_crash")

    def test_v4_dynamic_exposure_cap_enforced_in_execution(self) -> None:
        snap = _make_synthetic_snapshot(base_price=250_000.0, trend_per_bar=0.0, wave_amp=0.0, spot_override=250_000.0)
        state = create_initial_state(snap)
        buy_dec = TradingDecision(
            action="BUY",
            order_pct=100.0,
            confidence=85,
            stop_loss_pct=3.0,
            take_profit_pct=6.0,
            headline="고변동 축소 상한 테스트",
            briefing_summary="테스트",
            key_factors=["테스트"],
            risk_notes="테스트",
            next_watch="테스트",
            max_exposure_ratio=0.55,
        )
        trade, note = execute_decision(state, snap, buy_dec)
        self.assertIsNotNone(trade)
        self.assertIsNone(note)
        eq = portfolio_equity(state, snap.spot_price)
        exposure = (state["sol_qty"] * snap.spot_price) / eq
        self.assertLessEqual(exposure, 0.551)
        self.assertGreater(exposure, 0.50)

    def test_v4_candle_indicator_series_includes_regime_tags(self) -> None:
        snap = _make_synthetic_snapshot(trend_per_bar=500.0, wave_amp=400.0)
        series = compute_candle_indicator_series(snap.candles_1h, limit=60, decimals=1, asset=ASSETS["sol"])
        self.assertEqual(len(series), 60)
        for item in series:
            self.assertIn("regime", item)
            self.assertIn(item["regime"], ("trend", "meanrev", "defense"))
            for ema_k in ("ema_fast", "ema_mid", "ema_macro"):
                self.assertIn(ema_k, item)
                self.assertIsNotNone(item[ema_k])

    def test_v4_dashboard_payload_compact_and_blend_series(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            data_dir = tmp_path / "data"
            dash_path = tmp_path / "docs" / "data" / "dashboard.json"
            readme_path = tmp_path / "README.md"
            readme_path.write_text("# Test\n<!-- LIVE_SUMMARY_START -->\nold\n<!-- LIVE_SUMMARY_END -->\n", encoding="utf-8")

            snap = _make_synthetic_snapshot(trend_per_bar=500.0, wave_amp=400.0)
            run_hourly_cycle(snapshot=snap, data_dir=data_dir, dashboard_path=dash_path, readme_path=readme_path)
            raw_txt = dash_path.read_text(encoding="utf-8")
            # Compact JSON must have single line (no pretty-print indentation bloat)
            self.assertEqual(len(raw_txt.strip().splitlines()), 1)
            saved = json.loads(raw_txt)
            sol_acc = saved["accounts"]["sol"]
            self.assertEqual(sol_acc["meta"]["ema_fast_bars"], 12)
            self.assertEqual(sol_acc["meta"]["ema_mid_bars"], 48)
            self.assertEqual(sol_acc["meta"]["ema_macro_bars"], 120)
            pt = sol_acc["series"][-1]
            for k in ("w_trend", "w_meanrev", "w_defense", "kaufman_er", "wf_delta"):
                self.assertIn(k, pt)
            # Archived briefing indicators should be slimmed (no full chart_dna duplicate)
            self.assertNotIn("chart_dna", sol_acc["briefings"][0]["indicators"])
            # Latest briefing & top-level indicators retain full chart_dna
            self.assertIn("chart_dna", sol_acc["indicators"])

    def test_v4_24h_vs_hold_summary_metrics_open_and_closed(self) -> None:
        # 1) Active open session > 24h after history reference
        snap_now = _make_synthetic_snapshot(
            base_price=90_000.0,
            trend_per_bar=0.0,
            wave_amp=0.0,
            hour_offset=30,
            spot_override=90_000.0,
        )
        state = create_initial_state(snap_now, asset=ASSETS["sol"])
        # Benchmark originally bought 100 units at 100,000 -> bm_eq at 90,000 = 9,000,000
        state["benchmark"]["sol_qty"] = 100.0
        # Strategy sits safely in cash at 10,200,000 (+2.0% total vs B&H -10.0%)
        state["cash_krw"] = 10_200_000.0
        state["sol_qty"] = 0.0

        t_ref = datetime.fromisoformat(snap_now.fetched_at_utc.replace("Z", "+00:00")) - timedelta(hours=25)
        t_mid = t_ref + timedelta(hours=10)
        history = [
            {
                "time_utc": t_ref.strftime("%Y-%m-%dT%H:%M:%SZ"),
                "time_kst": t_ref.astimezone(KST).strftime("%Y-%m-%d %H:%M:%S KST"),
                "equity_krw": 10_000_000.0,
                "benchmark_krw": 9_600_000.0,
            },
            {
                "time_utc": t_mid.strftime("%Y-%m-%dT%H:%M:%SZ"),
                "time_kst": t_mid.astimezone(KST).strftime("%Y-%m-%d %H:%M:%S KST"),
                "equity_krw": 10_100_000.0,
                "benchmark_krw": 9_300_000.0,
            },
        ]
        summary_open = finalize_cycle_metrics(state, snap_now, history, asset=ASSETS["sol"], increment_run=True)
        self.assertAlmostEqual(summary_open["vs_hold_pnl_krw"], 1_200_000.0, delta=1.0)
        # Strat 24h: 10.2M / 10.0M = +2.00%; BM 24h: 9.0M / 9.6M = -6.25% -> Alpha = +8.25%p
        self.assertAlmostEqual(summary_open["return_24h_pct"], 2.0, places=2)
        self.assertAlmostEqual(summary_open["benchmark_24h_return_pct"], -6.25, places=2)
        self.assertAlmostEqual(summary_open["alpha_24h_pp"], 8.25, places=2)
        self.assertAlmostEqual(summary_open["vs_hold_24h_pnl_krw"], 825_000.0, delta=1.0)
        self.assertEqual(summary_open["ref_24h_time_kst"], history[0]["time_kst"])

        # 2) Weekend closed stock run (increment_run=False, 48h after last active trade):
        # MUST anchor 24h window to history[-1]'s timestamp so it keeps showing the latest active 24h session!
        weekend_snap = _make_synthetic_snapshot(
            base_price=90_000.0,
            trend_per_bar=0.0,
            wave_amp=0.0,
            hour_offset=78,
            spot_override=90_000.0,
            market=ASSETS["nvda"].symbol,
            source="yahoo",
            market_open=False,
            market_status_label="NASDAQ 장 마감",
        )
        history_with_last = history + [
            {
                "time_utc": snap_now.fetched_at_utc,
                "time_kst": snap_now.fetched_at_kst,
                "equity_krw": 10_200_000.0,
                "benchmark_krw": 9_000_000.0,
            }
        ]
        summary_closed = finalize_cycle_metrics(state, weekend_snap, history_with_last, asset=ASSETS["nvda"], increment_run=False)
        self.assertAlmostEqual(summary_closed["alpha_24h_pp"], 8.25, places=2)
        self.assertEqual(summary_closed["ref_24h_time_kst"], history[0]["time_kst"])

    def test_v4_portfolio_aggregate_krw_conversion(self) -> None:
        accounts = {
            "sol": {
                "meta": {"quote": "KRW", "initial_capital_krw": 10_000_000},
                "summary": {
                    "total_equity_krw": 10_500_000,
                    "benchmark_equity_krw": 9_000_000,
                    "sol_value_krw": 5_000_000,
                    "cash_krw": 5_500_000,
                    "total_trading_cost_krw": 40_000,
                    "return_24h_pct": 1.0,
                    "benchmark_24h_return_pct": -2.0,
                },
            },
            "nvda": {
                "meta": {"quote": "USD", "initial_capital_krw": 10_000},
                "summary": {
                    "total_equity_krw": 10_000,
                    "benchmark_equity_krw": 9_000,
                    "sol_value_krw": 0,
                    "cash_krw": 10_000,
                    "total_trading_cost_krw": 0,
                    "return_24h_pct": 0.0,
                    "benchmark_24h_return_pct": -4.0,
                },
            },
        }
        agg = build_portfolio_aggregate(accounts, usd_krw_rate=1450.0, fx_source="yfinance")
        self.assertEqual(agg["usd_krw_rate"], 1450.0)
        self.assertEqual(agg["fx_source"], "yfinance")
        # Initial: 10,000,000 + 10,000*1450 = 24,500,000
        self.assertEqual(agg["total_initial_krw"], 24_500_000)
        # Equity: 10,500,000 + 14,500,000 = 25,000,000 -> +2.04%
        self.assertEqual(agg["total_equity_krw"], 25_000_000)
        # Benchmark: 9,000,000 + 9,000*1450 = 22,050,000 -> -10.00% -> Alpha +12.04%p, diff +2,950,000
        self.assertEqual(agg["vs_hold_pnl_krw"], 2_950_000)
        self.assertGreater(agg["alpha_pp"], 12.0)
        self.assertGreater(agg["alpha_24h_pp"], 2.0)
        self.assertEqual(agg["exposure_pct"], 20.0)

    def test_v4_trade_post_24h_attribution(self) -> None:
        base_snap = _make_synthetic_snapshot(base_price=100_000.0, trend_per_bar=0.0, wave_amp=0.0)
        candles = list(base_snap.candles_1h)
        # Craft specific candle timestamps for t0, t0+24h, and t0+48h
        c0 = candles[-60]
        c_24 = candles[-36]
        c_48 = candles[-12]
        candles[-36] = Candle(
            timestamp_ms=c0.timestamp_ms + 24 * 3600 * 1000,
            time_utc=c_24.time_utc,
            time_kst=c_24.time_kst,
            open=90_000.0,
            high=91_000.0,
            low=89_000.0,
            close=90_000.0,
            volume=1000.0,
            quote_volume=90_000_000.0,
        )
        candles[-12] = Candle(
            timestamp_ms=candles[-36].timestamp_ms + 24 * 3600 * 1000,
            time_utc=c_48.time_utc,
            time_kst=c_48.time_kst,
            open=110_000.0,
            high=111_000.0,
            low=109_000.0,
            close=110_000.0,
            volume=1000.0,
            quote_volume=110_000_000.0,
        )
        # Update timestamps consistently on time_utc
        t_c0 = datetime.fromtimestamp(c0.timestamp_ms / 1000, tz=timezone.utc)
        t_c36 = t_c0 + timedelta(hours=24)
        t_c12 = t_c0 + timedelta(hours=48)
        candles[-36] = Candle(
            timestamp_ms=int(t_c36.timestamp() * 1000),
            time_utc=t_c36.strftime("%Y-%m-%dT%H:%M:%SZ"),
            time_kst=t_c36.astimezone(KST).strftime("%Y-%m-%d %H:%M:%S KST"),
            open=90_000.0,
            high=91_000.0,
            low=89_000.0,
            close=90_000.0,
            volume=1000.0,
            quote_volume=90_000_000.0,
        )
        candles[-12] = Candle(
            timestamp_ms=int(t_c12.timestamp() * 1000),
            time_utc=t_c12.strftime("%Y-%m-%dT%H:%M:%SZ"),
            time_kst=t_c12.astimezone(KST).strftime("%Y-%m-%d %H:%M:%S KST"),
            open=110_000.0,
            high=111_000.0,
            low=109_000.0,
            close=110_000.0,
            volume=1000.0,
            quote_volume=110_000_000.0,
        )
        t_latest = datetime.fromtimestamp(candles[-1].timestamp_ms / 1000, tz=timezone.utc)
        trades = [
            # SELL @ 100k, +24h close = 90k (-10%) -> good defense (+10% edge)
            {"id": "T1", "time_utc": t_c0.strftime("%Y-%m-%dT%H:%M:%SZ"), "side": "SELL", "exec_price": 100_000.0},
            # SELL @ 90k, +24h close = 110k (+22.2%) -> missed rally (-22.2% edge)
            {"id": "T2", "time_utc": t_c36.strftime("%Y-%m-%dT%H:%M:%SZ"), "side": "SELL", "exec_price": 90_000.0},
            # BUY @ 95k at t_c36, +24h close = 110k (+15.8%) -> good entry (+15.8% edge)
            {"id": "T3", "time_utc": t_c36.strftime("%Y-%m-%dT%H:%M:%SZ"), "side": "BUY", "exec_price": 95_000.0},
            # Latest BUY at last candle -> pending 24H
            {"id": "T4", "time_utc": t_latest.strftime("%Y-%m-%dT%H:%M:%SZ"), "side": "BUY", "exec_price": 100_000.0},
        ]
        enriched = enrich_trades_with_post_24h(trades, candles, price_decimals=0)
        self.assertEqual(enriched[0]["post_24h"]["verdict"], "good")
        self.assertEqual(enriched[0]["post_24h"]["label"], "방어 성공")
        self.assertAlmostEqual(enriched[0]["post_24h"]["edge_pct"], 10.0, places=2)
        self.assertEqual(enriched[1]["post_24h"]["verdict"], "miss")
        self.assertEqual(enriched[1]["post_24h"]["label"], "기회손실")
        self.assertEqual(enriched[2]["post_24h"]["verdict"], "good")
        self.assertEqual(enriched[2]["post_24h"]["label"], "진입 적중")
        self.assertEqual(enriched[3]["post_24h"]["status"], "pending")

    def test_v4_version_performance_segments_include_guardrail_trades(self) -> None:
        t0 = datetime(2026, 12, 1, 0, 10, tzinfo=timezone.utc)
        history = [
            {"run_id": 1, "time_utc": (t0 + timedelta(hours=0)).strftime("%Y-%m-%dT%H:%M:%SZ"), "time_kst": "2026-12-01 09:10:00 KST", "equity_krw": 10_100_000.0, "benchmark_krw": 10_200_000.0, "exposure_pct": 60.0, "decision": {"model_name": "quant-adaptive-v3"}},
            {"run_id": 2, "time_utc": (t0 + timedelta(hours=1)).strftime("%Y-%m-%dT%H:%M:%SZ"), "time_kst": "2026-12-01 10:10:00 KST", "equity_krw": 10_200_000.0, "benchmark_krw": 10_400_000.0, "exposure_pct": 80.0, "decision": {"model_name": "quant-adaptive-v3"}},
            {"run_id": 3, "time_utc": (t0 + timedelta(hours=2)).strftime("%Y-%m-%dT%H:%M:%SZ"), "time_kst": "2026-12-01 11:10:00 KST", "equity_krw": 10_506_000.0, "benchmark_krw": 9_360_000.0, "exposure_pct": 50.0, "decision": {"model_name": "quant-adaptive-v4"}},
            {"run_id": 4, "time_utc": (t0 + timedelta(hours=3)).strftime("%Y-%m-%dT%H:%M:%SZ"), "time_kst": "2026-12-01 12:10:00 KST", "equity_krw": 10_710_000.0, "benchmark_krw": 8_840_000.0, "exposure_pct": 0.0, "decision": {"model_name": "quant-adaptive-v4"}},
        ]
        trades = [
            {"id": "T1", "time_utc": (t0 + timedelta(hours=0)).strftime("%Y-%m-%dT%H:%M:%SZ"), "side": "BUY", "engine": "quant-adaptive-v3", "fee_krw": 3000.0, "slippage_krw": 5000.0, "realized_pnl_krw": None},
            # Intrabar take-profit during v4 segment has engine='risk_guardrail'
            {"id": "T2", "time_utc": (t0 + timedelta(hours=2, minutes=30)).strftime("%Y-%m-%dT%H:%M:%SZ"), "side": "SELL", "engine": "risk_guardrail", "fee_krw": 4000.0, "slippage_krw": 6000.0, "realized_pnl_krw": 510_000.0},
        ]
        perf = compute_version_performance(history, trades, initial_capital=10_000_000.0, price_decimals=0)
        self.assertEqual(len(perf), 2)
        v3, v4 = perf[0], perf[1]
        self.assertEqual(v3["version"], "v3")
        self.assertFalse(v3["is_current"])
        self.assertAlmostEqual(v3["return_pct"], 2.0, places=2)
        self.assertEqual(v3["trades_count"], 1)
        self.assertEqual(v3["closed_trades"], 0)
        self.assertIsNone(v3["win_rate_pct"])

        self.assertEqual(v4["version"], "v4")
        self.assertTrue(v4["is_current"])
        # v4 return from 10.2M -> 10.71M = +5.0%, BM from 10.4M -> 8.84M = -15.0% -> Alpha = +20.0%p
        self.assertAlmostEqual(v4["return_pct"], 5.0, places=2)
        self.assertAlmostEqual(v4["benchmark_return_pct"], -15.0, places=2)
        self.assertAlmostEqual(v4["alpha_pp"], 20.0, places=2)
        # Guardrail SELL MUST be credited to v4 segment
        self.assertEqual(v4["trades_count"], 1)
        self.assertEqual(v4["closed_trades"], 1)
        self.assertEqual(v4["win_rate_pct"], 100.0)
        self.assertEqual(v4["total_cost_krw"], 10_000)

    def test_v4_new_assets_config_etf_zero_stt_and_btc_profile(self) -> None:
        sp500 = ASSETS["sp500"]
        gold = ASSETS["gold"]
        btc = ASSETS["btc"]

        self.assertEqual(sp500.sell_fee_rate, 0.00015)
        self.assertEqual(gold.sell_fee_rate, 0.00015)
        self.assertFalse(sp500.allow_fractional)
        self.assertFalse(gold.allow_fractional)
        self.assertEqual(get_asset_profile("sp500").bars_per_day, 7)
        self.assertEqual(get_asset_profile("gold").bars_per_day, 7)

        # Verify KRX ETF sell charges 0.015% (exempt from 0.15% securities transaction tax)
        snap_etf = _make_synthetic_snapshot(
            base_price=24_000.0,
            trend_per_bar=30.0,
            wave_amp=50.0,
            market=sp500.symbol,
            source="yahoo",
            market_open=True,
            market_status_label="KRX 정규장 개장",
            bar_range=90.0,
        )
        etf_state = create_initial_state(snap_etf, asset=sp500)
        buy_dec = TradingDecision(
            action="BUY",
            order_pct=50.0,
            confidence=75,
            stop_loss_pct=2.5,
            take_profit_pct=4.5,
            headline="ETF 매수 테스트",
            briefing_summary="ETF 매수",
            key_factors=["테스트"],
            risk_notes="-",
            next_watch="-",
        )
        t_buy, _ = execute_decision(etf_state, snap_etf, buy_dec, asset=sp500)
        self.assertIsNotNone(t_buy)
        self.assertEqual(etf_state["sol_qty"], float(int(etf_state["sol_qty"])))
        self.assertAlmostEqual(t_buy["fee_krw"], round(t_buy["krw_amount"] * 0.00015), delta=2)

        etf_state["entry_time_kst"] = "2026-01-01 09:00:00 KST"
        sell_dec = TradingDecision(
            action="SELL",
            order_pct=100.0,
            confidence=75,
            stop_loss_pct=2.5,
            take_profit_pct=4.5,
            headline="ETF 매도 테스트",
            briefing_summary="ETF 매도",
            key_factors=["테스트"],
            risk_notes="-",
            next_watch="-",
        )
        t_sell, _ = execute_decision(etf_state, snap_etf, sell_dec, asset=sp500)
        self.assertIsNotNone(t_sell)
        self.assertAlmostEqual(t_sell["fee_krw"], round(t_sell["krw_amount"] * 0.00015), delta=2)

        # Verify BTC fractional sizing at ~140,000,000 KRW spot
        self.assertEqual(btc.qty_decimals, 5)
        self.assertTrue(btc.allow_fractional)
        self.assertEqual(get_asset_profile("btc").bars_per_day, 24)
        snap_btc = _make_synthetic_snapshot(
            base_price=140_000_000.0,
            trend_per_bar=150_000.0,
            wave_amp=300_000.0,
            market=btc.symbol,
            source="upbit",
            market_open=True,
            bar_range=600_000.0,
        )
        btc_state = create_initial_state(snap_btc, asset=btc)
        t_btc, _ = execute_decision(btc_state, snap_btc, buy_dec, asset=btc)
        self.assertIsNotNone(t_btc)
        self.assertGreater(btc_state["sol_qty"], 0.1)
        self.assertLess(btc_state["sol_qty"], 0.5)

    def test_v4_portfolio_split_by_currency_is_fx_invariant(self) -> None:
        accounts = {
            "sol": {
                "meta": {"quote": "KRW", "initial_capital_krw": 10_000_000},
                "summary": {
                    "total_equity_krw": 10_500_000,
                    "benchmark_equity_krw": 9_000_000,
                    "sol_value_krw": 5_000_000,
                    "cash_krw": 5_500_000,
                    "total_trading_cost_krw": 40_000,
                    "return_24h_pct": 1.0,
                    "benchmark_24h_return_pct": -2.0,
                },
            },
            "sp500": {
                "meta": {"quote": "KRW", "initial_capital_krw": 10_000_000},
                "summary": {
                    "total_equity_krw": 10_100_000,
                    "benchmark_equity_krw": 10_000_000,
                    "sol_value_krw": 4_000_000,
                    "cash_krw": 6_100_000,
                    "total_trading_cost_krw": 10_000,
                    "return_24h_pct": 0.5,
                    "benchmark_24h_return_pct": 0.0,
                },
            },
            "nvda": {
                "meta": {"quote": "USD", "initial_capital_krw": 10_000},
                "summary": {
                    "total_equity_krw": 10_200,
                    "benchmark_equity_krw": 9_500,
                    "sol_value_krw": 2_000,
                    "cash_krw": 8_200,
                    "total_trading_cost_krw": 12.5,
                    "return_24h_pct": 2.0,
                    "benchmark_24h_return_pct": -1.0,
                },
            },
        }
        agg_low_fx = build_portfolio_aggregate(accounts, usd_krw_rate=1300.0, fx_source="yfinance")
        agg_high_fx = build_portfolio_aggregate(accounts, usd_krw_rate=1600.0, fx_source="yfinance")

        self.assertEqual(agg_low_fx["mode"], "currency_split")
        self.assertEqual(agg_low_fx["by_currency"]["KRW"], agg_high_fx["by_currency"]["KRW"])
        self.assertEqual(agg_low_fx["by_currency"]["USD"], agg_high_fx["by_currency"]["USD"])

        krw_b = agg_low_fx["by_currency"]["KRW"]
        usd_b = agg_low_fx["by_currency"]["USD"]
        self.assertEqual(krw_b["account_count"], 2)
        self.assertEqual(krw_b["total_equity"], 20_600_000)
        self.assertEqual(krw_b["vs_hold_pnl"], 1_600_000)
        self.assertEqual(krw_b["total_trading_cost"], 50_000)

        self.assertEqual(usd_b["account_count"], 1)
        self.assertEqual(usd_b["total_equity"], 10_200)
        self.assertEqual(usd_b["vs_hold_pnl"], 700)
        self.assertEqual(usd_b["total_trading_cost"], 12.5)

    def test_bithumb_pair_conversion_for_multi_crypto(self) -> None:
        base_ms = int((datetime.now(timezone.utc) - timedelta(hours=300)).timestamp() * 1000)
        candles_1h = [
            [base_ms + i * 3600 * 1000, "139000000", "140000000", "141000000", "138500000", "12.5"]
            for i in range(250)
        ]
        candles_4h = [
            [base_ms + i * 4 * 3600 * 1000, "139000000", "140000000", "141000000", "138500000", "50.0"]
            for i in range(60)
        ]
        ticker_payload = {
            "data": {
                "closing_price": "140000000",
                "prev_closing_price": "138000000",
                "fluctate_rate_24H": "1.45",
                "max_price": "141500000",
                "min_price": "137500000",
                "units_traded_24H": "1234.5",
                "acc_trade_value_24H": "172830000000",
            }
        }
        called_urls: list[str] = []

        def fake_get(url: str, **kwargs):
            called_urls.append(url)
            if "/1h" in url:
                return {"data": candles_1h}
            if "/4h" in url:
                return {"data": candles_4h}
            return ticker_payload

        with mock.patch("src.market_data._http_get_json", side_effect=fake_get):
            snap = fetch_bithumb_snapshot("KRW-BTC")

        self.assertEqual(len(called_urls), 3)
        for u in called_urls:
            self.assertIn("/BTC_KRW", u)
            self.assertNotIn("SOL_KRW", u)
        self.assertEqual(snap.market, "KRW-BTC")
        self.assertEqual(snap.source, "bithumb")
        self.assertEqual(snap.spot_price, 140_000_000.0)

    def test_v4_eight_asset_reorg_leveraged_inverse_and_usdkrw_etf(self) -> None:
        ant = ASSETS["ant"]
        usdkrw = ASSETS["usdkrw"]
        kodex_inv = ASSETS["kodex_inv"]
        sqqq = ASSETS["sqqq"]

        self.assertEqual(ant.symbol, "ANT")
        self.assertEqual(ant.quote_currency, "USD")
        self.assertTrue(ant.allow_fractional)

        self.assertEqual(usdkrw.symbol, "261240.KS")
        self.assertEqual(usdkrw.sell_fee_rate, 0.00015)
        self.assertFalse(usdkrw.allow_fractional)

        self.assertEqual(kodex_inv.symbol, "252670.KS")
        self.assertEqual(kodex_inv.sell_fee_rate, 0.00015)
        self.assertFalse(kodex_inv.allow_fractional)

        self.assertEqual(sqqq.symbol, "SQQQ")
        self.assertEqual(sqqq.quote_currency, "USD")
        self.assertTrue(sqqq.allow_fractional)

        # Low-priced KRX 2X Inverse ETF (~110 KRW) integer share buy + 0% STT sell
        snap_inv = _make_synthetic_snapshot(
            base_price=110.0,
            trend_per_bar=0.2,
            wave_amp=0.5,
            market=kodex_inv.symbol,
            source="yahoo",
            market_open=True,
            market_status_label="KRX 정규장 개장",
            bar_range=1.0,
        )
        inv_state = create_initial_state(snap_inv, asset=kodex_inv)
        buy_dec = TradingDecision(
            action="BUY",
            order_pct=50.0,
            confidence=75,
            stop_loss_pct=3.0,
            take_profit_pct=6.0,
            headline="곱버스 매수",
            briefing_summary="곱버스 매수",
            key_factors=["테스트"],
            risk_notes="-",
            next_watch="-",
        )
        t_buy, _ = execute_decision(inv_state, snap_inv, buy_dec, asset=kodex_inv)
        self.assertIsNotNone(t_buy)
        self.assertEqual(inv_state["sol_qty"], float(int(inv_state["sol_qty"])))
        self.assertGreater(inv_state["sol_qty"], 10_000)

        inv_state["entry_time_kst"] = "2026-01-01 09:00:00 KST"
        sell_dec = TradingDecision(
            action="SELL",
            order_pct=100.0,
            confidence=75,
            stop_loss_pct=3.0,
            take_profit_pct=6.0,
            headline="곱버스 매도",
            briefing_summary="곱버스 매도",
            key_factors=["테스트"],
            risk_notes="-",
            next_watch="-",
        )
        t_sell, _ = execute_decision(inv_state, snap_inv, sell_dec, asset=kodex_inv)
        self.assertIsNotNone(t_sell)
        self.assertAlmostEqual(t_sell["fee_krw"], round(t_sell["krw_amount"] * 0.00015), delta=2)

        # USD 3X Inverse ETF (SQQQ) fractional execution
        snap_sqqq = _make_synthetic_snapshot(
            base_price=32.0,
            trend_per_bar=0.1,
            wave_amp=0.2,
            market=sqqq.symbol,
            source="yahoo",
            market_open=True,
            market_status_label="NASDAQ 정규장 개장",
            bar_range=0.4,
        )
        sqqq_state = create_initial_state(snap_sqqq, asset=sqqq)
        t_sqqq, _ = execute_decision(sqqq_state, snap_sqqq, buy_dec, asset=sqqq)
        self.assertIsNotNone(t_sqqq)
        self.assertGreater(sqqq_state["sol_qty"], 100.0)

    def test_futures_market_hours_and_24h_23h_assets(self) -> None:
        # 1) CME/COMEX 23/5 schedule in EST (winter: UTC-5)
        # Wednesday 10:00 EST (15:00 UTC) -> Open
        wed_open = datetime(2026, 12, 9, 15, 0, tzinfo=timezone.utc)
        self.assertTrue(is_market_open("futures", wed_open)[0])

        # Wednesday 17:30 EST (22:30 UTC) -> Daily maintenance break (17:05~18:00 ET)
        wed_break = datetime(2026, 12, 9, 22, 30, tzinfo=timezone.utc)
        self.assertFalse(is_market_open("futures", wed_break)[0])

        # Wednesday 18:05 EST (23:05 UTC) -> Reopened
        wed_reopen = datetime(2026, 12, 9, 23, 5, tzinfo=timezone.utc)
        self.assertTrue(is_market_open("futures", wed_reopen)[0])

        # Saturday 12:00 EST (17:00 UTC) -> Weekend closed
        sat_closed = datetime(2026, 12, 12, 17, 0, tzinfo=timezone.utc)
        self.assertFalse(is_market_open("futures", sat_closed)[0])

        # Sunday 15:00 EST (20:00 UTC) -> Still closed (< 18:00 ET)
        sun_closed = datetime(2026, 12, 13, 20, 0, tzinfo=timezone.utc)
        self.assertFalse(is_market_open("futures", sun_closed)[0])

        # Sunday 18:10 EST (23:10 UTC) -> Globex weekly open
        sun_open = datetime(2026, 12, 13, 23, 10, tzinfo=timezone.utc)
        self.assertTrue(is_market_open("futures", sun_open)[0])

        # Friday 17:15 EST (22:15 UTC) -> Closed for weekend (>= 17:05 ET)
        fri_closed = datetime(2026, 12, 11, 22, 15, tzinfo=timezone.utc)
        self.assertFalse(is_market_open("futures", fri_closed)[0])

        # 2) Verify USDT (KRW 24H) + GC=F / ES=F (USD 23H) configs, profiles & fractional execution
        usdt = ASSETS["usdt"]
        gold_f = ASSETS["gold_f"]
        sp500_f = ASSETS["sp500_f"]

        self.assertEqual(usdt.symbol, "KRW-USDT")
        self.assertEqual(usdt.market_type, "crypto")
        self.assertEqual(usdt.quote_currency, "KRW")
        self.assertEqual(get_asset_profile("usdt").bars_per_day, 24)
        self.assertLess(get_asset_profile("usdt").min_atr_cost_mult, 1.2)

        self.assertEqual(gold_f.symbol, "GC=F")
        self.assertEqual(gold_f.market_type, "futures")
        self.assertEqual(gold_f.quote_currency, "USD")
        self.assertEqual(get_asset_profile("gold_f").bars_per_day, 23)

        self.assertEqual(sp500_f.symbol, "ES=F")
        self.assertEqual(sp500_f.market_type, "futures")
        self.assertEqual(sp500_f.quote_currency, "USD")
        self.assertEqual(get_asset_profile("sp500_f").bars_per_day, 23)

        snap_gold = _make_synthetic_snapshot(
            base_price=2_750.0,
            trend_per_bar=3.0,
            wave_amp=6.0,
            market=gold_f.symbol,
            source="yahoo",
            market_open=True,
            market_status_label="글로벌 선물 23H 개장",
            bar_range=10.0,
        )
        g_state = create_initial_state(snap_gold, asset=gold_f)
        buy_dec = TradingDecision(
            action="BUY",
            order_pct=50.0,
            confidence=78,
            stop_loss_pct=2.6,
            take_profit_pct=4.5,
            headline="금 선물 매수",
            briefing_summary="금 선물 매수",
            key_factors=["테스트"],
            risk_notes="-",
            next_watch="-",
        )
        t_gold, _ = execute_decision(g_state, snap_gold, buy_dec, asset=gold_f)
        self.assertIsNotNone(t_gold)
        self.assertGreater(g_state["sol_qty"], 15.0)
        self.assertAlmostEqual(t_gold["fee_krw"], round(t_gold["krw_amount"] * gold_f.buy_fee_rate, 2), delta=0.05)

        for aid, cfg in ASSETS.items():
            expected_cap = 100_000_000.0 if cfg.quote_currency == "KRW" else 100_000.0
            self.assertEqual(cfg.initial_capital, expected_cap, f"Unexpected seed for {aid}")

    def test_v4_split_dashboard_summary_and_account_details(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            data_dir = tmp_path / "data"
            dash_path = tmp_path / "docs" / "data" / "dashboard.json"
            readme_path = tmp_path / "README.md"
            readme_path.write_text("# Test\n<!-- LIVE_SUMMARY_START -->\nold\n<!-- LIVE_SUMMARY_END -->\n", encoding="utf-8")

            snap = _make_synthetic_snapshot(trend_per_bar=400.0, wave_amp=250.0)
            run_hourly_cycle(snapshot=snap, data_dir=data_dir, dashboard_path=dash_path, readme_path=readme_path)

            summary_path = dash_path.parent / "dashboard_summary.json"
            detail_path = dash_path.parent / "accounts" / "sol.json"
            self.assertTrue(summary_path.exists())
            self.assertTrue(detail_path.exists())

            full = json.loads(dash_path.read_text(encoding="utf-8"))
            summary = json.loads(summary_path.read_text(encoding="utf-8"))
            detail = json.loads(detail_path.read_text(encoding="utf-8"))

            self.assertEqual(summary["schema_version"], full["schema_version"])
            self.assertEqual(summary["detail_path_template"], "data/accounts/{asset_id}.json")
            self.assertEqual(summary["asset_order"], full["asset_order"])

            sol_sum = summary["accounts"]["sol"]
            sol_full = full["accounts"]["sol"]
            for heavy_key in ("series", "candles_recent", "briefings", "trades"):
                self.assertNotIn(heavy_key, sol_sum)
                self.assertEqual(detail[heavy_key], sol_full[heavy_key])

            for keep_key in ("meta", "market", "summary", "indicators", "latest_briefing", "version_performance"):
                self.assertIn(keep_key, sol_sum)
                self.assertEqual(sol_sum[keep_key], sol_full[keep_key])

            self.assertEqual(sol_sum["series_count"], len(sol_full["series"]))
            self.assertEqual(sol_sum["candles_count"], len(sol_full["candles_recent"]))
            self.assertEqual(sol_sum["briefings_count"], len(sol_full["briefings"]))
            self.assertEqual(sol_sum["trades_count"], len(sol_full["trades"]))
            self.assertEqual(detail["asset_id"], "sol")

    def test_v41_atr_breakeven_trailing_stop_and_persistent_sl_cooldown(self) -> None:
        # 1) Leveraged inverse ETF exposure cap & gold_f hurdle updated
        self.assertEqual(get_asset_profile("kodex_inv").base_max_exposure, 0.60)
        self.assertEqual(get_asset_profile("sqqq").base_max_exposure, 0.60)
        self.assertEqual(get_asset_profile("gold_f").min_atr_cost_mult, 1.4)

        # 2) ATR-scaled breakeven trigger: high ATR (2.5%) -> needs >= 5.5% gain, not 2.6%
        snap = _make_synthetic_snapshot(base_price=100_000.0, trend_per_bar=0.0, wave_amp=0.0, spot_override=100_000.0)
        state = create_initial_state(snap, asset=ASSETS["sol"])
        buy_dec = TradingDecision(
            action="BUY",
            order_pct=50.0,
            confidence=80,
            stop_loss_pct=4.0,
            take_profit_pct=8.0,
            headline="매수",
            briefing_summary="-",
            key_factors=["-"],
            risk_notes="-",
            next_watch="-",
        )
        t_buy, _ = execute_decision(state, snap, buy_dec, atr14_pct=2.5, asset=ASSETS["sol"])
        self.assertIsNotNone(t_buy)
        avg_entry = float(state["avg_entry_price"])
        initial_sl = float(state["stop_loss_price"])

        hold_dec = TradingDecision(
            action="HOLD",
            order_pct=0.0,
            confidence=60,
            stop_loss_pct=4.0,
            take_profit_pct=8.0,
            headline="보유",
            briefing_summary="-",
            key_factors=["-"],
            risk_notes="-",
            next_watch="-",
            is_bull_trend=True,
        )
        # +2.6% gain should NOT tighten SL under atr14_pct=2.5 (needs 5.5%)
        snap_small = _make_synthetic_snapshot(
            base_price=avg_entry * 1.026, trend_per_bar=0.0, wave_amp=0.0, hour_offset=1, spot_override=avg_entry * 1.026
        )
        execute_decision(state, snap_small, hold_dec, atr14_pct=2.5, asset=ASSETS["sol"])
        self.assertEqual(float(state["stop_loss_price"]), initial_sl)

        # +5.6% gain SHOULD tighten SL above breakeven floor
        snap_big = _make_synthetic_snapshot(
            base_price=avg_entry * 1.056, trend_per_bar=0.0, wave_amp=0.0, hour_offset=2, spot_override=avg_entry * 1.056
        )
        execute_decision(state, snap_big, hold_dec, atr14_pct=2.5, asset=ASSETS["sol"])
        self.assertGreater(float(state["stop_loss_price"]), avg_entry)

        # 3) Profitable SL hit triggers 'trailing_stop' with lower slippage, no SL cooldown, no streak increment
        trail_sl = float(state["stop_loss_price"])
        snap_trail = _make_synthetic_snapshot(
            base_price=trail_sl,
            trend_per_bar=0.0,
            wave_amp=0.0,
            hour_offset=3,
            override_last_low=trail_sl - 500.0,
            spot_override=trail_sl + 100.0,
        )
        t_trail = check_intrabar_triggers(state, snap_trail, atr14_pct=2.5, asset=ASSETS["sol"])
        self.assertIsNotNone(t_trail)
        self.assertEqual(t_trail["trigger"], "trailing_stop")
        self.assertEqual(state["consecutive_sl_count"], 0)
        self.assertIsNone(state["sl_cooldown_until_utc"])

        sl_rate, _ = estimate_execution_slippage(
            side="SELL", ref_price=trail_sl, order_krw=10_000_000.0, spread_bps=5.0, atr14_pct=2.5, trigger="stop_loss"
        )
        tr_rate, _ = estimate_execution_slippage(
            side="SELL", ref_price=trail_sl, order_krw=10_000_000.0, spread_bps=5.0, atr14_pct=2.5, trigger="trailing_stop"
        )
        self.assertLess(tr_rate, sl_rate)

        # 4) Two losing stop-losses persist cooldown (4h crypto) & halve next BUY budget
        for i in range(2):
            s_in = _make_synthetic_snapshot(
                base_price=100_000.0, trend_per_bar=0.0, wave_amp=0.0, hour_offset=10 + i * 6, spot_override=100_000.0
            )
            execute_decision(state, s_in, buy_dec, atr14_pct=1.0, asset=ASSETS["sol"])
            sl_p = float(state["stop_loss_price"])
            s_out = _make_synthetic_snapshot(
                base_price=sl_p,
                trend_per_bar=0.0,
                wave_amp=0.0,
                hour_offset=11 + i * 6,
                override_last_low=sl_p - 500.0,
                spot_override=sl_p + 100.0,
            )
            t_sl = check_intrabar_triggers(state, s_out, atr14_pct=1.0, asset=ASSETS["sol"])
            self.assertEqual(t_sl["trigger"], "stop_loss")

        self.assertEqual(state["consecutive_sl_count"], 2)
        exit_dt = datetime.fromisoformat(state["sl_cooldown_until_utc"].replace("Z", "+00:00"))
        self.assertTrue(is_sl_cooldown_active(state, (exit_dt - timedelta(hours=2)).strftime("%Y-%m-%dT%H:%M:%SZ")))
        self.assertFalse(is_sl_cooldown_active(state, (exit_dt + timedelta(minutes=1)).strftime("%Y-%m-%dT%H:%M:%SZ")))

        cash_before = float(state["cash_krw"])
        s_scaled = _make_synthetic_snapshot(
            base_price=100_000.0, trend_per_bar=0.0, wave_amp=0.0, hour_offset=30, spot_override=100_000.0
        )
        t_scaled, _ = execute_decision(state, s_scaled, buy_dec, atr14_pct=1.0, asset=ASSETS["sol"])
        self.assertIsNotNone(t_scaled)
        # Normal order_pct=50% -> halved by consecutive_sl_count>=2 -> ~25% of cash
        self.assertAlmostEqual(t_scaled["krw_amount"] / cash_before, 0.25, delta=0.02)


if __name__ == "__main__":
    unittest.main()
