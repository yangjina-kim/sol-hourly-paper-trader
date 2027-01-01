"""Multi-asset persistence, strategy version change detection, dashboard JSON compiler, and Markdown summaries."""

from __future__ import annotations

import json
import os
import re
from datetime import datetime
from pathlib import Path
from typing import Any

from .config import (
    ASSET_ORDER,
    ASSETS,
    DAILY_LOSS_LIMIT_PCT,
    DASHBOARD_BRIEFINGS_LIMIT,
    DASHBOARD_CANDLES_LIMIT,
    DASHBOARD_DATA_PATH,
    DASHBOARD_SERIES_LIMIT,
    DASHBOARD_TRADES_LIMIT,
    DEFAULT_ASSET_ID,
    MAX_POSITION_RATIO,
    MAX_STOP_LOSS_PCT,
    MAX_TAKE_PROFIT_PCT,
    MIN_STOP_LOSS_PCT,
    MIN_TAKE_PROFIT_PCT,
    README_PATH,
    AssetConfig,
    get_asset_profile,
)
from .indicators import compute_candle_indicator_series
from .market_data import Candle, MarketSnapshot
from .strategy import format_price


def load_json_file(path: Path, default: Any) -> Any:
    if not path.exists():
        return default
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, OSError):
        return default


def save_json_atomic(path: Path, payload: Any, *, compact: bool = False) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_suffix(path.suffix + ".tmp")
    if compact:
        encoded = json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n"
    else:
        encoded = json.dumps(payload, ensure_ascii=False, indent=2) + "\n"
    tmp_path.write_text(encoded, encoding="utf-8")
    tmp_path.replace(path)


def _compact_briefing_entry(entry: dict[str, Any]) -> dict[str, Any]:
    """Slim archived briefing items for dashboard.json without dropping UI-rendered fields."""
    ind = entry.get("indicators") or {}
    meta_w = ((ind.get("adaptive_meta") or {}).get("weights_pct")) or None
    slim_ind: dict[str, Any] = {
        "quant_score": ind.get("quant_score"),
        "rsi14": ind.get("rsi14"),
        "regime_kr": ind.get("regime_kr"),
        "atr14_pct": ind.get("atr14_pct"),
    }
    if meta_w:
        slim_ind["weights_pct"] = meta_w
    return {
        "run_id": entry.get("run_id"),
        "time_kst": entry.get("time_kst"),
        "time_utc": entry.get("time_utc"),
        "spot_price": entry.get("spot_price"),
        "equity_krw": entry.get("equity_krw"),
        "return_pct": entry.get("return_pct"),
        "exposure_pct": entry.get("exposure_pct"),
        "indicators": slim_ind,
        "decision": entry.get("decision"),
        "executed_sides": entry.get("executed_sides", []),
        "executed_trades": entry.get("executed_trades", []),
        "guardrail_note": entry.get("guardrail_note"),
    }


def _short_version_tag(model_name: str) -> str:
    match = re.search(r"v\d+(?:\.\d+)?", model_name, flags=re.IGNORECASE)
    return match.group(0).lower() if match else model_name


def _short_version_label(model_name: str) -> str:
    match = re.search(r"v\d+(?:\.\d+)?", model_name, flags=re.IGNORECASE)
    if match:
        return f"{match.group(0).lower()} 전환"
    return f"{model_name} 전환"


def extract_version_changes(history: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Detect every timestamp where decision.model_name changed so charts can mark strategy upgrades."""
    changes: list[dict[str, Any]] = []
    prev_model: str | None = None
    for h in history:
        model = str((h.get("decision") or {}).get("model_name") or "").strip()
        if not model:
            continue
        if prev_model is not None and model != prev_model:
            changes.append(
                {
                    "run_id": h.get("run_id"),
                    "time_kst": h.get("time_kst"),
                    "time_utc": h.get("time_utc"),
                    "from_model": prev_model,
                    "to_model": model,
                    "model_name": model,
                    "short_version": _short_version_tag(model),
                    "label": _short_version_label(model),
                }
            )
        prev_model = model
    return changes


def _parse_utc_ms(ts_str: str) -> int | None:
    if not ts_str:
        return None
    try:
        return int(datetime.fromisoformat(str(ts_str).replace("Z", "+00:00")).timestamp() * 1000)
    except ValueError:
        return None


def enrich_trades_with_post_24h(
    trades: list[dict[str, Any]],
    accumulated_candles: list[Candle],
    price_decimals: int = 0,
) -> list[dict[str, Any]]:
    """Evaluate every executed trade against the realized close +24h later (never mutates persisted ledger)."""
    sorted_candles = sorted(accumulated_candles, key=lambda c: c.timestamp_ms)
    out: list[dict[str, Any]] = []
    for t in trades:
        row = dict(t)
        exec_price = float(t.get("exec_price") or 0.0)
        t_ms = _parse_utc_ms(str(t.get("time_utc") or ""))
        if t_ms is None or exec_price <= 0 or not sorted_candles:
            row["post_24h"] = {"status": "pending", "label": "24H 대기"}
            out.append(row)
            continue

        target_ms = t_ms + 24 * 3600 * 1000
        after_candle = next((c for c in sorted_candles if c.timestamp_ms >= target_ms), None)
        if after_candle is None:
            row["post_24h"] = {"status": "pending", "label": "24H 대기"}
            out.append(row)
            continue

        move_pct = ((after_candle.close / exec_price) - 1.0) * 100.0
        side = str(t.get("side") or "").upper()
        # SELL benefits when price later drops (-move_pct > 0); BUY benefits when price later rises (+move_pct > 0)
        edge_pct = -move_pct if side == "SELL" else move_pct
        if edge_pct >= 0.5:
            verdict = "good"
            label = "방어 성공" if side == "SELL" else "진입 적중"
        elif edge_pct <= -0.5:
            verdict = "miss"
            label = "기회손실" if side == "SELL" else "역행 진입"
        else:
            verdict = "neutral"
            label = "적정 청산" if side == "SELL" else "보합 진입"

        row["post_24h"] = {
            "status": "evaluated",
            "price_24h": round(after_candle.close, max(2, price_decimals)),
            "time_kst": after_candle.time_kst,
            "move_pct": round(move_pct, 2),
            "edge_pct": round(edge_pct, 2),
            "verdict": verdict,
            "label": label,
        }
        out.append(row)
    return out


def compute_version_performance(
    history: list[dict[str, Any]],
    trades: list[dict[str, Any]],
    initial_capital: float,
    price_decimals: int = 0,
) -> list[dict[str, Any]]:
    """Aggregate compounding segment return, Alpha, MDD, win rate, and cost by strategy version."""
    if not history:
        return []

    segments: list[tuple[str, list[dict[str, Any]]]] = []
    cur_model: str | None = None
    cur_list: list[dict[str, Any]] = []
    for h in history:
        model = str(((h.get("decision") or {}).get("model_name")) or "unknown").strip() or "unknown"
        if cur_model is None or model == cur_model:
            cur_model = model
            cur_list.append(h)
        else:
            segments.append((cur_model, cur_list))
            cur_model = model
            cur_list = [h]
    if cur_model is not None and cur_list:
        segments.append((cur_model, cur_list))

    results: list[dict[str, Any]] = []
    base_eq = float(initial_capital) if initial_capital > 0 else float(history[0].get("equity_krw") or 1.0)
    base_bm = float(initial_capital) if initial_capital > 0 else float(history[0].get("benchmark_krw") or 1.0)
    prev_end_ms: int | None = None

    for idx, (model_name, seg) in enumerate(segments):
        end_eq = float(seg[-1].get("equity_krw") or base_eq)
        end_bm = float(seg[-1].get("benchmark_krw") or base_bm)
        ret_pct = ((end_eq / base_eq) - 1.0) * 100.0 if base_eq > 0 else 0.0
        bm_ret_pct = ((end_bm / base_bm) - 1.0) * 100.0 if base_bm > 0 else 0.0
        alpha_pp = ret_pct - bm_ret_pct

        peak_eq = base_eq
        mdd_pct = 0.0
        peak_bm = base_bm
        bh_mdd_pct = 0.0
        for h in seg:
            eq_i = float(h.get("equity_krw") or peak_eq)
            bm_i = float(h.get("benchmark_krw") or peak_bm)
            if eq_i > peak_eq:
                peak_eq = eq_i
            dd = ((eq_i / peak_eq) - 1.0) * 100.0 if peak_eq > 0 else 0.0
            if dd < mdd_pct:
                mdd_pct = dd

            if bm_i > peak_bm:
                peak_bm = bm_i
            b_dd = ((bm_i / peak_bm) - 1.0) * 100.0 if peak_bm > 0 else 0.0
            if b_dd < bh_mdd_pct:
                bh_mdd_pct = b_dd

        avg_exp = sum(float(h.get("exposure_pct") or 0.0) for h in seg) / max(1, len(seg))
        seg_end_ms = _parse_utc_ms(str(seg[-1].get("time_utc") or ""))

        # Assign trades (including engine='risk_guardrail' intrabar SL/TP) by segment timestamp window
        seg_trades: list[dict[str, Any]] = []
        is_last = idx == len(segments) - 1
        for t in trades:
            t_ms = _parse_utc_ms(str(t.get("time_utc") or ""))
            if t_ms is None:
                continue
            after_prev = prev_end_ms is None or t_ms > prev_end_ms
            before_end = is_last or seg_end_ms is None or t_ms <= seg_end_ms
            if after_prev and before_end:
                seg_trades.append(t)

        buy_trades = sum(1 for t in seg_trades if str(t.get("side") or "").upper() == "BUY")
        sell_trades = sum(1 for t in seg_trades if str(t.get("side") or "").upper() == "SELL")
        closed = [t for t in seg_trades if t.get("realized_pnl_krw") is not None]
        wins = sum(1 for t in closed if float(t.get("realized_pnl_krw") or 0.0) > 0)
        win_rate = round((wins / len(closed)) * 100.0, 1) if closed else None
        total_cost = sum(float(t.get("fee_krw") or 0.0) + float(t.get("slippage_krw") or 0.0) for t in seg_trades)
        cost_pct = (total_cost / initial_capital) * 100.0 if initial_capital > 0 else 0.0

        m_ver = re.search(r"v\d+(?:\.\d+)?", model_name, flags=re.IGNORECASE)
        short_version = m_ver.group(0).lower() if m_ver else model_name

        results.append(
            {
                "version": short_version,
                "model_name": model_name,
                "is_current": is_last,
                "runs": len(seg),
                "start_kst": str(seg[0].get("time_kst") or ""),
                "end_kst": str(seg[-1].get("time_kst") or ""),
                "return_pct": round(ret_pct, 2),
                "benchmark_return_pct": round(bm_ret_pct, 2),
                "alpha_pp": round(alpha_pp, 2),
                "mdd_pct": round(mdd_pct, 2),
                "bh_mdd_pct": round(bh_mdd_pct, 2),
                "avg_exposure_pct": round(avg_exp, 1),
                "trades_count": len(seg_trades),
                "buy_trades": buy_trades,
                "sell_trades": sell_trades,
                "closed_trades": len(closed),
                "winning_trades": wins,
                "win_rate_pct": win_rate,
                "total_cost_krw": round(total_cost, price_decimals),
                "cost_pct": round(cost_pct, 2),
            }
        )

        base_eq = end_eq
        base_bm = end_bm
        if seg_end_ms is not None:
            prev_end_ms = seg_end_ms

    return results


def _aggregate_currency_bucket(accounts: dict[str, dict[str, Any]], quote: str) -> dict[str, Any] | None:
    """Aggregate accounts denominated in a single currency with zero FX conversion."""
    target = quote.upper()
    ordered_ids = [aid for aid in ASSET_ORDER if aid in accounts]
    for aid in accounts:
        if aid not in ordered_ids:
            ordered_ids.append(aid)

    matched: list[tuple[str, dict[str, Any]]] = []
    for aid in ordered_ids:
        acc = accounts[aid]
        meta = acc.get("meta") or {}
        if str(meta.get("quote") or "KRW").upper() == target:
            matched.append((aid, acc))

    if not matched:
        return None

    tot_initial = 0.0
    tot_equity = 0.0
    tot_bm_eq = 0.0
    tot_invested = 0.0
    tot_cash = 0.0
    tot_cost = 0.0
    tot_eq_ref_24h = 0.0
    tot_eq_now_24h = 0.0
    tot_bm_proj_24h = 0.0

    for _aid, acc in matched:
        meta = acc.get("meta") or {}
        s = acc.get("summary") or {}

        init_val = float(meta.get("initial_capital_krw") or 0.0)
        eq_now = float(s["total_equity_krw"]) if s.get("total_equity_krw") is not None else init_val
        bm_now = float(s["benchmark_equity_krw"]) if s.get("benchmark_equity_krw") is not None else init_val
        inv_now = float(s.get("sol_value_krw") or 0.0)
        cash_now = float(s.get("cash_krw") or 0.0)
        if s.get("total_trading_cost_krw") is not None:
            cost_now = float(s["total_trading_cost_krw"])
        else:
            cost_now = float(s.get("cumulative_fees_krw") or 0.0) + float(s.get("cumulative_slippage_krw") or 0.0)

        tot_initial += init_val
        tot_equity += eq_now
        tot_bm_eq += bm_now
        tot_invested += inv_now
        tot_cash += cash_now
        tot_cost += cost_now

        r24 = float(s.get("return_24h_pct") or 0.0)
        bm24 = float(s.get("benchmark_24h_return_pct") or 0.0)
        eq_ref = eq_now / (1.0 + r24 / 100.0) if (1.0 + r24 / 100.0) > 1e-6 else eq_now
        bm_proj = eq_ref * (1.0 + bm24 / 100.0)
        tot_eq_ref_24h += eq_ref
        tot_eq_now_24h += eq_now
        tot_bm_proj_24h += bm_proj

    tot_pnl = tot_equity - tot_initial
    tot_ret_pct = ((tot_equity / tot_initial) - 1.0) * 100.0 if tot_initial > 0 else 0.0
    bm_ret_pct = ((tot_bm_eq / tot_initial) - 1.0) * 100.0 if tot_initial > 0 else 0.0
    alpha_pp = tot_ret_pct - bm_ret_pct
    vs_hold_pnl = tot_equity - tot_bm_eq

    ret_24h = ((tot_eq_now_24h / tot_eq_ref_24h) - 1.0) * 100.0 if tot_eq_ref_24h > 0 else 0.0
    bm_ret_24h = ((tot_bm_proj_24h / tot_eq_ref_24h) - 1.0) * 100.0 if tot_eq_ref_24h > 0 else 0.0
    alpha_24h_pp = ret_24h - bm_ret_24h
    vs_hold_24h_pnl = tot_eq_now_24h - tot_bm_proj_24h

    exp_pct = (tot_invested / tot_equity) * 100.0 if tot_equity > 0 else 0.0
    cash_pct = max(0.0, 100.0 - exp_pct)

    dec = 2 if target == "USD" else 0
    rnd = (lambda v: round(v)) if dec == 0 else (lambda v: round(v, dec))

    return {
        "quote": target,
        "account_count": len(matched),
        "asset_ids": [aid for aid, _ in matched],
        "total_initial": rnd(tot_initial),
        "total_equity": rnd(tot_equity),
        "total_pnl": rnd(tot_pnl),
        "total_return_pct": round(tot_ret_pct, 2),
        "benchmark_equity": rnd(tot_bm_eq),
        "benchmark_return_pct": round(bm_ret_pct, 2),
        "alpha_pp": round(alpha_pp, 2),
        "vs_hold_pnl": rnd(vs_hold_pnl),
        "return_24h_pct": round(ret_24h, 2),
        "benchmark_24h_return_pct": round(bm_ret_24h, 2),
        "alpha_24h_pp": round(alpha_24h_pp, 2),
        "vs_hold_24h_pnl": rnd(vs_hold_24h_pnl),
        "invested_value": rnd(tot_invested),
        "cash": rnd(tot_cash),
        "exposure_pct": round(exp_pct, 1),
        "cash_pct": round(cash_pct, 1),
        "total_trading_cost": rnd(tot_cost),
    }


def build_portfolio_aggregate(
    accounts: dict[str, dict[str, Any]],
    *,
    usd_krw_rate: float = 1400.0,
    fx_source: str = "fallback",
) -> dict[str, Any]:
    """Combine accounts into FX-free per-currency buckets plus backward-compatible KRW aggregate fields."""
    by_currency: dict[str, dict[str, Any]] = {}
    for q in ("KRW", "USD"):
        bucket = _aggregate_currency_bucket(accounts, q)
        if bucket is not None:
            by_currency[q] = bucket

    tot_initial = 0.0
    tot_equity = 0.0
    tot_bm_eq = 0.0
    tot_invested = 0.0
    tot_cash = 0.0
    tot_cost = 0.0
    tot_eq_ref_24h = 0.0
    tot_eq_now_24h = 0.0
    tot_bm_proj_24h = 0.0

    for acc in accounts.values():
        meta = acc.get("meta") or {}
        s = acc.get("summary") or {}
        mult = float(usd_krw_rate) if str(meta.get("quote") or "KRW") == "USD" else 1.0

        init_val = float(meta.get("initial_capital_krw") or 0.0) * mult
        eq_now = (float(s["total_equity_krw"]) if s.get("total_equity_krw") is not None else float(meta.get("initial_capital_krw") or 0.0)) * mult
        bm_now = (float(s["benchmark_equity_krw"]) if s.get("benchmark_equity_krw") is not None else float(meta.get("initial_capital_krw") or 0.0)) * mult
        inv_now = float(s.get("sol_value_krw") or 0.0) * mult
        cash_now = float(s.get("cash_krw") or 0.0) * mult
        cost_now = float(s.get("total_trading_cost_krw") if s.get("total_trading_cost_krw") is not None else (float(s.get("cumulative_fees_krw") or 0.0) + float(s.get("cumulative_slippage_krw") or 0.0))) * mult

        tot_initial += init_val
        tot_equity += eq_now
        tot_bm_eq += bm_now
        tot_invested += inv_now
        tot_cash += cash_now
        tot_cost += cost_now

        r24 = float(s.get("return_24h_pct") or 0.0)
        bm24 = float(s.get("benchmark_24h_return_pct") or 0.0)
        eq_ref = eq_now / (1.0 + r24 / 100.0) if (1.0 + r24 / 100.0) > 1e-6 else eq_now
        bm_proj = eq_ref * (1.0 + bm24 / 100.0)
        tot_eq_ref_24h += eq_ref
        tot_eq_now_24h += eq_now
        tot_bm_proj_24h += bm_proj

    tot_pnl = tot_equity - tot_initial
    tot_ret_pct = ((tot_equity / tot_initial) - 1.0) * 100.0 if tot_initial > 0 else 0.0
    bm_ret_pct = ((tot_bm_eq / tot_initial) - 1.0) * 100.0 if tot_initial > 0 else 0.0
    alpha_pp = tot_ret_pct - bm_ret_pct
    vs_hold_pnl = tot_equity - tot_bm_eq

    ret_24h = ((tot_eq_now_24h / tot_eq_ref_24h) - 1.0) * 100.0 if tot_eq_ref_24h > 0 else 0.0
    bm_ret_24h = ((tot_bm_proj_24h / tot_eq_ref_24h) - 1.0) * 100.0 if tot_eq_ref_24h > 0 else 0.0
    alpha_24h_pp = ret_24h - bm_ret_24h
    vs_hold_24h_pnl = tot_eq_now_24h - tot_bm_proj_24h

    exp_pct = (tot_invested / tot_equity) * 100.0 if tot_equity > 0 else 0.0
    cash_pct = max(0.0, 100.0 - exp_pct)

    return {
        "mode": "currency_split",
        "by_currency": by_currency,
        "usd_krw_rate": round(float(usd_krw_rate), 2),
        "fx_source": fx_source,
        "account_count": len(accounts),
        "total_initial_krw": round(tot_initial),
        "total_equity_krw": round(tot_equity),
        "total_pnl_krw": round(tot_pnl),
        "total_return_pct": round(tot_ret_pct, 2),
        "benchmark_equity_krw": round(tot_bm_eq),
        "benchmark_return_pct": round(bm_ret_pct, 2),
        "alpha_pp": round(alpha_pp, 2),
        "vs_hold_pnl_krw": round(vs_hold_pnl),
        "return_24h_pct": round(ret_24h, 2),
        "benchmark_24h_return_pct": round(bm_ret_24h, 2),
        "alpha_24h_pp": round(alpha_24h_pp, 2),
        "vs_hold_24h_pnl_krw": round(vs_hold_24h_pnl),
        "invested_value_krw": round(tot_invested),
        "cash_krw": round(tot_cash),
        "exposure_pct": round(exp_pct, 1),
        "cash_pct": round(cash_pct, 1),
        "total_trading_cost_krw": round(tot_cost),
    }


def build_asset_payload(
    *,
    asset: AssetConfig,
    snapshot: MarketSnapshot,
    indicators: dict[str, Any],
    summary: dict[str, Any],
    latest_entry: dict[str, Any],
    history: list[dict[str, Any]],
    trades: list[dict[str, Any]],
    accumulated_candles: list[Candle],
) -> dict[str, Any]:
    profile = get_asset_profile(asset.asset_id)
    series = []
    for h in history[-DASHBOARD_SERIES_LIMIT:]:
        h_ind = h.get("indicators") or {}
        h_dna = h_ind.get("chart_dna") or {}
        h_meta = h_ind.get("adaptive_meta") or {}
        h_wp = h_meta.get("weights_pct") or {}
        h_wf = h_meta.get("walkforward") or {}
        pt: dict[str, Any] = {
            "run_id": h.get("run_id"),
            "time_kst": h["time_kst"],
            "time_utc": h["time_utc"],
            "spot_price": h["spot_price"],
            "equity_krw": h["equity_krw"],
            "benchmark_krw": h["benchmark_krw"],
            "return_pct": h["return_pct"],
            "benchmark_return_pct": h["benchmark_return_pct"],
            "exposure_pct": h["exposure_pct"],
            "rsi14": h_ind.get("rsi14"),
            "quant_score": h_ind.get("quant_score"),
            "action": h["decision"]["action"],
            "model_name": h["decision"].get("model_name", ""),
            "executed_sides": h.get("executed_sides", []),
        }
        if h_wp:
            pt["w_trend"] = h_wp.get("trend")
            pt["w_meanrev"] = h_wp.get("meanrev")
            pt["w_defense"] = h_wp.get("defense")
            pt["kaufman_er"] = h_dna.get("kaufman_er")
            pt["wf_delta"] = h_wf.get("wf_delta")
        series.append(pt)

    briefings = [_compact_briefing_entry(h) for h in reversed(history[-DASHBOARD_BRIEFINGS_LIMIT:])]
    recent_trades = enrich_trades_with_post_24h(
        list(reversed(trades[-DASHBOARD_TRADES_LIMIT:])),
        accumulated_candles,
        price_decimals=asset.price_decimals,
    )
    candle_decimals = max(1, asset.price_decimals)
    candles_with_indicators = compute_candle_indicator_series(
        accumulated_candles,
        limit=DASHBOARD_CANDLES_LIMIT,
        decimals=candle_decimals,
        asset=asset,
    )
    version_changes = extract_version_changes(history[-DASHBOARD_SERIES_LIMIT:])
    version_performance = compute_version_performance(
        history,
        trades,
        asset.initial_capital,
        price_decimals=asset.price_decimals,
    )
    reset_time_kst = str(
        summary.get("reset_at_kst")
        or summary.get("started_at_kst")
        or (history[0].get("time_kst") if history else "")
        or snapshot.fetched_at_kst
    )
    reset_time_utc = str(
        summary.get("reset_at_utc")
        or (history[0].get("time_utc") if history else "")
        or snapshot.fetched_at_utc
    )
    initial_model = str(
        (((history[0].get("decision") or {}) if history else (latest_entry.get("decision") or {})).get("model_name"))
        or "quant-adaptive-v4"
    )
    current_model = str(((latest_entry.get("decision") or {}).get("model_name")) or initial_model)
    summary["current_model"] = current_model
    reset_info = {
        "time_kst": reset_time_kst,
        "time_utc": reset_time_utc,
        "model_name": initial_model,
        "short_version": _short_version_tag(initial_model),
        "label": f"리셋 · {initial_model}",
    }

    return {
        "generated_at_kst": snapshot.fetched_at_kst,
        "generated_at_utc": snapshot.fetched_at_utc,
        "meta": {
            "asset_id": asset.asset_id,
            "name": asset.name,
            "short_name": asset.short_name,
            "market": asset.symbol,
            "market_type": asset.market_type,
            "market_label": asset.market_label,
            "badge_label": asset.badge_label or ("코인" if asset.market_type == "crypto" else "국내주식" if asset.market_type == "kr_stock" else "미국주식"),
            "pill_name": asset.pill_name or asset.name,
            "asset": asset.short_name,
            "quote": asset.quote_currency,
            "currency_symbol": asset.currency_symbol,
            "price_decimals": asset.price_decimals,
            "qty_decimals": asset.qty_decimals,
            "allow_fractional": asset.allow_fractional,
            "exchange_source": snapshot.source,
            "market_open": snapshot.market_open,
            "market_status_label": snapshot.market_status_label,
            "initial_capital_krw": asset.initial_capital,
            "fee_rate_pct": round(asset.buy_fee_rate * 100.0, 4),
            "sell_fee_rate_pct": round(asset.sell_fee_rate * 100.0, 4),
            "base_slippage_bps": round(asset.base_slippage_rate * 10_000.0, 1),
            "max_position_ratio_pct": round(MAX_POSITION_RATIO * 100.0, 1),
            "min_order_krw": asset.min_order_value,
            "daily_loss_limit_pct": DAILY_LOSS_LIMIT_PCT,
            "stop_loss_range_pct": [MIN_STOP_LOSS_PCT, MAX_STOP_LOSS_PCT],
            "take_profit_range_pct": [MIN_TAKE_PROFIT_PCT, MAX_TAKE_PROFIT_PCT],
            "candles_accumulated": len(accumulated_candles),
            "bars_per_day": profile.bars_per_day,
            "ema_fast_bars": profile.ema_fast_bars,
            "ema_mid_bars": profile.ema_mid_bars,
            "ema_macro_bars": profile.ema_macro_bars,
        },
        "market": {
            "spot_price": snapshot.spot_price,
            "change_24h_pct": snapshot.change_24h_pct,
            "change_24h_krw": snapshot.change_24h_krw,
            "high_24h": snapshot.high_24h,
            "low_24h": snapshot.low_24h,
            "volume_24h_sol": snapshot.volume_24h_sol,
            "turnover_24h_krw": snapshot.turnover_24h_krw,
            "spread_bps": snapshot.spread_bps,
            "orderbook_imbalance": snapshot.orderbook_imbalance,
            "market_open": snapshot.market_open,
            "market_status_label": snapshot.market_status_label,
        },
        "indicators": indicators,
        "summary": summary,
        "latest_briefing": latest_entry,
        "current_model": current_model,
        "reset_info": reset_info,
        "version_changes": version_changes,
        "version_performance": version_performance,
        "series": series,
        "candles_recent": candles_with_indicators,
        "briefings": briefings,
        "trades": recent_trades,
    }


def build_multi_dashboard_payload(
    *,
    generated_at_kst: str,
    generated_at_utc: str,
    accounts: dict[str, dict[str, Any]],
    usd_krw_rate: float = 1400.0,
    fx_source: str = "fallback",
) -> dict[str, Any]:
    ordered_ids = [aid for aid in ASSET_ORDER if aid in accounts]
    default_id = DEFAULT_ASSET_ID if DEFAULT_ASSET_ID in accounts else (ordered_ids[0] if ordered_ids else "sol")
    return {
        "schema_version": 2,
        "generated_at_kst": generated_at_kst,
        "generated_at_utc": generated_at_utc,
        "default_asset": default_id,
        "asset_order": ordered_ids,
        "portfolio": build_portfolio_aggregate(accounts, usd_krw_rate=usd_krw_rate, fx_source=fx_source),
        "accounts": accounts,
    }


HEAVY_ACCOUNT_KEYS: tuple[str, ...] = ("series", "candles_recent", "briefings", "trades")


def build_dashboard_summary_payload(multi_payload: dict[str, Any]) -> dict[str, Any]:
    """Strip heavy arrays from each account payload for fast initial dashboard load."""
    summary_accounts: dict[str, dict[str, Any]] = {}
    for aid, acc in (multi_payload.get("accounts") or {}).items():
        if not isinstance(acc, dict):
            continue
        slim = {k: v for k, v in acc.items() if k not in HEAVY_ACCOUNT_KEYS}
        slim["series_count"] = len(acc.get("series") or [])
        slim["candles_count"] = len(acc.get("candles_recent") or [])
        slim["briefings_count"] = len(acc.get("briefings") or [])
        slim["trades_count"] = len(acc.get("trades") or [])
        summary_accounts[aid] = slim

    out: dict[str, Any] = {
        "schema_version": multi_payload.get("schema_version", 2),
        "generated_at_kst": multi_payload.get("generated_at_kst"),
        "generated_at_utc": multi_payload.get("generated_at_utc"),
        "default_asset": multi_payload.get("default_asset"),
        "asset_order": multi_payload.get("asset_order") or list(summary_accounts.keys()),
        "detail_path_template": "data/accounts/{asset_id}.json",
        "portfolio": multi_payload.get("portfolio") or {},
        "accounts": summary_accounts,
    }
    return out


def build_account_detail_payload(asset_id: str, asset_payload: dict[str, Any]) -> dict[str, Any]:
    """Extract heavy per-account arrays for on-demand dashboard fetching."""
    return {
        "asset_id": asset_id,
        "generated_at_kst": asset_payload.get("generated_at_kst"),
        "generated_at_utc": asset_payload.get("generated_at_utc"),
        "series": asset_payload.get("series") or [],
        "candles_recent": asset_payload.get("candles_recent") or [],
        "briefings": asset_payload.get("briefings") or [],
        "trades": asset_payload.get("trades") or [],
    }


def save_split_dashboard_files(
    multi_payload: dict[str, Any],
    *,
    dashboard_path: Path = DASHBOARD_DATA_PATH,
) -> tuple[Path, list[Path]]:
    """Write dashboard_summary.json and per-account detail JSON files atomically."""
    summary_path = dashboard_path.parent / "dashboard_summary.json"
    accounts_dir = dashboard_path.parent / "accounts"

    summary_payload = build_dashboard_summary_payload(multi_payload)
    save_json_atomic(summary_path, summary_payload, compact=True)

    written: list[Path] = []
    for aid, acc in (multi_payload.get("accounts") or {}).items():
        if not isinstance(acc, dict):
            continue
        detail_path = accounts_dir / f"{aid}.json"
        save_json_atomic(detail_path, build_account_detail_payload(aid, acc), compact=True)
        written.append(detail_path)

    return summary_path, written


def persist_account_files(
    *,
    account_path: Path,
    state: dict[str, Any],
    history: list[dict[str, Any]],
    trades: list[dict[str, Any]],
    candles: list[Candle],
) -> None:
    save_json_atomic(account_path / "state.json", state)
    save_json_atomic(account_path / "history.json", history)
    save_json_atomic(account_path / "trades.json", trades)
    save_json_atomic(account_path / "candles.json", [c.to_dict() for c in candles])


def _format_signed_pct(val: float) -> str:
    return f"{val:+.2f}%"


def render_multi_markdown_briefing(multi_payload: dict[str, Any]) -> str:
    accounts = multi_payload.get("accounts") or {}
    gen_kst = multi_payload.get("generated_at_kst", "-")

    lines = [
        f"### 최신 정각 멀티 계좌 브리핑 ({gen_kst})",
        "",
        "| 종목 (계좌) | 상태 | 현재가 | 퀀트 점수 | 결정 | 총 평가자산 | 누적 수익률 | B&H 대비 |",
        "| --- | --- | ---: | ---: | :---: | ---: | ---: | ---: |",
    ]
    for aid in multi_payload.get("asset_order") or list(accounts.keys()):
        acc = accounts.get(aid)
        if not acc:
            continue
        cfg = ASSETS.get(aid) or ASSETS["sol"]
        m = acc["market"]
        s = acc["summary"]
        ind = acc["indicators"]
        dec = acc["latest_briefing"]["decision"]
        status_txt = "개장" if m.get("market_open", True) else "장마감"
        lines.append(
            f"| **{cfg.name}** (`{cfg.short_name}`) | {status_txt} | {format_price(m['spot_price'], cfg)} ({_format_signed_pct(m['change_24h_pct'])}) "
            f"| `{ind['quant_score']:+.1f}점` | `{dec['action']}` | {format_price(s['total_equity_krw'], cfg)} "
            f"| {_format_signed_pct(s['total_return_pct'])} | `{s['alpha_pp']:+.2f}%p` |"
        )

    by_currency = (multi_payload.get("portfolio") or {}).get("by_currency") or {}
    split_parts: list[str] = []
    if "KRW" in by_currency:
        krw_b = by_currency["KRW"]
        split_parts.append(
            f"원화({krw_b['account_count']}계좌): `{round(krw_b['total_equity']):,}원` "
            f"({_format_signed_pct(krw_b['total_return_pct'])}, B&H 대비 `{krw_b['alpha_pp']:+.2f}%p`)"
        )
    if "USD" in by_currency:
        usd_b = by_currency["USD"]
        split_parts.append(
            f"달러({usd_b['account_count']}계좌): `${usd_b['total_equity']:,.2f}` "
            f"({_format_signed_pct(usd_b['total_return_pct'])}, B&H 대비 `{usd_b['alpha_pp']:+.2f}%p`)"
        )
    if split_parts:
        lines.append("")
        lines.append(f"> **통화별 통합 평가 (환율 무관)** — {' | '.join(split_parts)}")

    lines.append("")
    for aid in multi_payload.get("asset_order") or list(accounts.keys()):
        acc = accounts.get(aid)
        if not acc:
            continue
        cfg = ASSETS.get(aid) or ASSETS["sol"]
        dec = acc["latest_briefing"]["decision"]
        lines.append(f"- **{cfg.name} ({cfg.short_name})**: {dec['headline']} — {dec['briefing_summary']}")

    return "\n".join(lines)


def update_readme_summary(multi_payload: dict[str, Any], readme_path: Path = README_PATH) -> None:
    if not readme_path.exists():
        return
    start_marker = "<!-- LIVE_SUMMARY_START -->"
    end_marker = "<!-- LIVE_SUMMARY_END -->"
    text = readme_path.read_text(encoding="utf-8")
    if start_marker not in text or end_marker not in text:
        return
    summary_md = render_multi_markdown_briefing(multi_payload)
    pattern = re.compile(rf"{re.escape(start_marker)}.*?{re.escape(end_marker)}", flags=re.DOTALL)
    replacement = f"{start_marker}\n{summary_md}\n{end_marker}"
    updated = pattern.sub(replacement, text, count=1)
    readme_path.write_text(updated, encoding="utf-8")


def write_github_step_summary(multi_payload: dict[str, Any]) -> None:
    summary_file = os.environ.get("GITHUB_STEP_SUMMARY", "").strip()
    if not summary_file:
        return
    try:
        with open(summary_file, "a", encoding="utf-8") as fh:
            fh.write(render_multi_markdown_briefing(multi_payload) + "\n")
    except OSError:
        pass
