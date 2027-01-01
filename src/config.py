"""Multi-asset configuration and risk guardrails for 8 active accounts (KRW: SOL, USDT, SK Hynix, KODEX 2X Inverse | USD: S&P500 Futures, COMEX Gold Futures, Anthropic, SQQQ)."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import timedelta, timezone
from pathlib import Path

# Project paths
ROOT_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT_DIR / "data"
ACCOUNTS_DIR = DATA_DIR / "accounts"
DOCS_DIR = ROOT_DIR / "docs"
DASHBOARD_DATA_PATH = DOCS_DIR / "data" / "dashboard.json"
DASHBOARD_SUMMARY_PATH = DOCS_DIR / "data" / "dashboard_summary.json"
DASHBOARD_ACCOUNTS_DIR = DOCS_DIR / "data" / "accounts"
README_PATH = ROOT_DIR / "README.md"

# Legacy single-asset paths (auto-migrated into data/accounts/sol/ on first run)
STATE_PATH = DATA_DIR / "state.json"
HISTORY_PATH = DATA_DIR / "history.json"
TRADES_PATH = DATA_DIR / "trades.json"

# Timezone
KST = timezone(timedelta(hours=9), name="KST")


@dataclass(frozen=True)
class AssetConfig:
    asset_id: str
    name: str
    short_name: str
    symbol: str
    yahoo_symbol: str | None
    market_type: str  # "crypto" | "kr_stock" | "us_stock"
    market_label: str
    quote_currency: str  # "KRW" | "USD"
    currency_symbol: str  # "원" | "$"
    price_decimals: int
    qty_decimals: int
    allow_fractional: bool
    initial_capital: float
    min_order_value: float
    buy_fee_rate: float
    sell_fee_rate: float
    base_slippage_rate: float
    badge_label: str = ""
    pill_name: str = ""


ASSETS: dict[str, AssetConfig] = {
    "sol": AssetConfig(
        asset_id="sol",
        name="솔라나",
        short_name="SOL",
        symbol="KRW-SOL",
        yahoo_symbol=None,
        market_type="crypto",
        market_label="가상화폐 · Upbit",
        quote_currency="KRW",
        currency_symbol="원",
        price_decimals=0,
        qty_decimals=4,
        allow_fractional=True,
        initial_capital=100_000_000.0,  # 1억 원
        min_order_value=100_000.0,
        buy_fee_rate=0.0005,  # 0.05% Upbit KRW market
        sell_fee_rate=0.0005,
        base_slippage_rate=0.0005,  # 5 bps floor + Upbit 15-level OB walk
        badge_label="코인",
        pill_name="솔라나",
    ),
    "hynix": AssetConfig(
        asset_id="hynix",
        name="SK하이닉스",
        short_name="000660",
        symbol="000660.KS",
        yahoo_symbol="000660.KS",
        market_type="kr_stock",
        market_label="국내주식 · KRX",
        quote_currency="KRW",
        currency_symbol="원",
        price_decimals=0,
        qty_decimals=0,
        allow_fractional=False,  # KRX 1주 정수 단위
        initial_capital=100_000_000.0,  # 1억 원
        min_order_value=100_000.0,
        buy_fee_rate=0.00015,  # 0.015% 국내 온라인 수수료
        sell_fee_rate=0.00165,  # 0.015% 수수료 + 0.15% 증권거래세
        base_slippage_rate=0.0006,  # 6 bps KRX 호가 스프레드
        badge_label="국내주식",
        pill_name="SK하이닉스",
    ),
    "nvda": AssetConfig(
        asset_id="nvda",
        name="엔비디아",
        short_name="NVDA",
        symbol="NVDA",
        yahoo_symbol="NVDA",
        market_type="us_stock",
        market_label="미국주식 · NASDAQ",
        quote_currency="USD",
        currency_symbol="$",
        price_decimals=2,
        qty_decimals=2,
        allow_fractional=True,  # 소수점 0.01주 매매 지원
        initial_capital=100_000.0,  # $100,000 USD
        min_order_value=100.0,
        buy_fee_rate=0.0007,  # 0.07% 해외주식 온라인 수수료
        sell_fee_rate=0.0007,
        base_slippage_rate=0.0004,  # 4 bps NASDAQ 유동성 스프레드
        badge_label="미국주식",
        pill_name="엔비디아",
    ),
    "btc": AssetConfig(
        asset_id="btc",
        name="비트코인",
        short_name="BTC",
        symbol="KRW-BTC",
        yahoo_symbol=None,
        market_type="crypto",
        market_label="가상화폐 · Upbit",
        quote_currency="KRW",
        currency_symbol="원",
        price_decimals=0,
        qty_decimals=5,
        allow_fractional=True,
        initial_capital=100_000_000.0,  # 1억 원
        min_order_value=100_000.0,
        buy_fee_rate=0.0005,  # 0.05% Upbit KRW market
        sell_fee_rate=0.0005,
        base_slippage_rate=0.0004,  # 4 bps floor + Upbit 15-level OB walk
        badge_label="코인",
        pill_name="비트코인",
    ),
    "sp500": AssetConfig(
        asset_id="sp500",
        name="TIGER 미국S&P500",
        short_name="360750",
        symbol="360750.KS",
        yahoo_symbol="360750.KS",
        market_type="kr_stock",
        market_label="국내 ETF · KRX",
        quote_currency="KRW",
        currency_symbol="원",
        price_decimals=0,
        qty_decimals=0,
        allow_fractional=False,
        initial_capital=100_000_000.0,  # 1억 원
        min_order_value=100_000.0,
        buy_fee_rate=0.00015,
        sell_fee_rate=0.00015,  # KRX ETF STT 0% exempt
        base_slippage_rate=0.0004,
        badge_label="국내 ETF",
        pill_name="S&P500",
    ),
    "gold": AssetConfig(
        asset_id="gold",
        name="ACE KRX금현물",
        short_name="411060",
        symbol="411060.KS",
        yahoo_symbol="411060.KS",
        market_type="kr_stock",
        market_label="국내 ETF · KRX",
        quote_currency="KRW",
        currency_symbol="원",
        price_decimals=0,
        qty_decimals=0,
        allow_fractional=False,
        initial_capital=100_000_000.0,  # 1억 원
        min_order_value=100_000.0,
        buy_fee_rate=0.00015,
        sell_fee_rate=0.00015,  # KRX ETF STT 0% exempt
        base_slippage_rate=0.0005,
        badge_label="금현물 ETF",
        pill_name="금현물",
    ),
    "ant": AssetConfig(
        asset_id="ant",
        name="앤트로픽",
        short_name="ANT",
        symbol="ANT",
        yahoo_symbol="ANT",
        market_type="us_stock",
        market_label="미국주식 · NASDAQ",
        quote_currency="USD",
        currency_symbol="$",
        price_decimals=2,
        qty_decimals=2,
        allow_fractional=True,  # 소수점 0.01주 매매 지원
        initial_capital=100_000.0,  # $100,000 USD
        min_order_value=100.0,
        buy_fee_rate=0.0007,  # 0.07% 해외주식 온라인 수수료
        sell_fee_rate=0.0007,
        base_slippage_rate=0.0005,  # 5 bps 신규 IPO 유동성 스프레드
        badge_label="미국주식",
        pill_name="앤트로픽",
    ),
    "usdkrw": AssetConfig(
        asset_id="usdkrw",
        name="KODEX 미국달러선물",
        short_name="261240",
        symbol="261240.KS",
        yahoo_symbol="261240.KS",
        market_type="kr_stock",
        market_label="국내 ETF · KRX",
        quote_currency="KRW",
        currency_symbol="원",
        price_decimals=0,
        qty_decimals=0,
        allow_fractional=False,
        initial_capital=100_000_000.0,  # 1억 원
        min_order_value=100_000.0,
        buy_fee_rate=0.00015,
        sell_fee_rate=0.00015,  # KRX ETF STT 0% exempt
        base_slippage_rate=0.0004,
        badge_label="달러 ETF",
        pill_name="달러선물",
    ),
    "kodex_inv": AssetConfig(
        asset_id="kodex_inv",
        name="KODEX 인버스2X",
        short_name="252670",
        symbol="252670.KS",
        yahoo_symbol="252670.KS",
        market_type="kr_stock",
        market_label="국내 ETF · KRX",
        quote_currency="KRW",
        currency_symbol="원",
        price_decimals=0,
        qty_decimals=0,
        allow_fractional=False,
        initial_capital=100_000_000.0,  # 1억 원
        min_order_value=100_000.0,
        buy_fee_rate=0.00015,
        sell_fee_rate=0.00015,  # KRX ETF STT 0% exempt
        base_slippage_rate=0.0008,  # 8 bps (저가 1원 호가 단위 반영)
        badge_label="곱버스 2X",
        pill_name="곱버스2X",
    ),
    "sqqq": AssetConfig(
        asset_id="sqqq",
        name="나스닥 인버스3X",
        short_name="SQQQ",
        symbol="SQQQ",
        yahoo_symbol="SQQQ",
        market_type="us_stock",
        market_label="미국 ETF · NASDAQ",
        quote_currency="USD",
        currency_symbol="$",
        price_decimals=2,
        qty_decimals=2,
        allow_fractional=True,  # 소수점 0.01주 매매 지원
        initial_capital=100_000.0,  # $100,000 USD
        min_order_value=100.0,
        buy_fee_rate=0.0007,  # 0.07% 해외주식 온라인 수수료
        sell_fee_rate=0.0007,
        base_slippage_rate=0.0005,  # 5 bps NASDAQ 레버리지 ETF 스프레드
        badge_label="인버스 3X",
        pill_name="SQQQ",
    ),
    "usdt": AssetConfig(
        asset_id="usdt",
        name="테더 (USD/KRW)",
        short_name="USDT",
        symbol="KRW-USDT",
        yahoo_symbol=None,
        market_type="crypto",
        market_label="스테이블 · Upbit 24H",
        quote_currency="KRW",
        currency_symbol="원",
        price_decimals=0,
        qty_decimals=2,
        allow_fractional=True,
        initial_capital=100_000_000.0,  # 1억 원
        min_order_value=100_000.0,
        buy_fee_rate=0.0005,  # 0.05% Upbit KRW market
        sell_fee_rate=0.0005,
        base_slippage_rate=0.0003,  # 3 bps floor + Upbit 15-level OB walk
        badge_label="달러 24H",
        pill_name="테더USDT",
    ),
    "gold_f": AssetConfig(
        asset_id="gold_f",
        name="COMEX 금 선물",
        short_name="GC=F",
        symbol="GC=F",
        yahoo_symbol="GC=F",
        market_type="futures",
        market_label="금 선물 · COMEX 23H",
        quote_currency="USD",
        currency_symbol="$",
        price_decimals=2,
        qty_decimals=4,
        allow_fractional=True,
        initial_capital=100_000.0,  # $100,000 USD
        min_order_value=100.0,
        buy_fee_rate=0.0002,  # 0.02% 글로벌 선물/CFD 기준
        sell_fee_rate=0.0002,
        base_slippage_rate=0.0003,  # 3 bps COMEX 유동성 스프레드
        badge_label="금 선물",
        pill_name="금선물",
    ),
    "sp500_f": AssetConfig(
        asset_id="sp500_f",
        name="S&P500 선물",
        short_name="ES=F",
        symbol="ES=F",
        yahoo_symbol="ES=F",
        market_type="futures",
        market_label="지수 선물 · CME 23H",
        quote_currency="USD",
        currency_symbol="$",
        price_decimals=2,
        qty_decimals=4,
        allow_fractional=True,
        initial_capital=100_000.0,  # $100,000 USD
        min_order_value=100.0,
        buy_fee_rate=0.0002,  # 0.02% 글로벌 선물/CFD 기준
        sell_fee_rate=0.0002,
        base_slippage_rate=0.0003,  # 3 bps CME E-Mini 스프레드
        badge_label="지수 선물",
        pill_name="S&P선물",
    ),
}

@dataclass(frozen=True)
class AssetProfile:
    """Asset-specific time-scale, volatility-targeting, and cost-hurdle profile for quant-adaptive-v4."""

    bars_per_day: int
    ema_fast_bars: int
    ema_mid_bars: int
    ema_macro_bars: int
    er_window: int
    ac_window: int
    vol_window: int
    wf_window: int
    target_bar_vol_pct: float
    min_atr_cost_mult: float
    min_hold_bars: int
    base_max_exposure: float = 0.88


ASSET_PROFILES: dict[str, AssetProfile] = {
    "sol": AssetProfile(
        bars_per_day=24,
        ema_fast_bars=12,  # 0.5 day
        ema_mid_bars=48,  # 2.0 days
        ema_macro_bars=120,  # 5.0 days
        er_window=20,
        ac_window=96,  # 4 days rolling autocorrelation
        vol_window=168,  # 7 days ATR percentile window
        wf_window=120,  # 5 days rolling walk-forward validation
        target_bar_vol_pct=1.15,
        min_atr_cost_mult=3.2,
        min_hold_bars=4,
        base_max_exposure=0.88,
    ),
    "hynix": AssetProfile(
        bars_per_day=7,
        ema_fast_bars=7,  # 1.0 trading day
        ema_mid_bars=18,  # ~2.5 trading days
        ema_macro_bars=42,  # 6.0 trading days
        er_window=14,
        ac_window=56,  # ~8 trading days
        vol_window=105,  # 15 trading days
        wf_window=70,  # 10 trading days
        target_bar_vol_pct=2.20,
        min_atr_cost_mult=3.8,  # Higher hurdle due to KRX 0.165% STT + integer share size
        min_hold_bars=3,
        base_max_exposure=0.88,
    ),
    "nvda": AssetProfile(
        bars_per_day=7,
        ema_fast_bars=7,  # 1.0 trading day
        ema_mid_bars=18,  # ~2.5 trading days
        ema_macro_bars=42,  # 6.0 trading days
        er_window=14,
        ac_window=56,  # ~8 trading days
        vol_window=105,  # 15 trading days
        wf_window=70,  # 10 trading days
        target_bar_vol_pct=2.40,
        min_atr_cost_mult=3.4,
        min_hold_bars=3,
        base_max_exposure=0.88,
    ),
    "btc": AssetProfile(
        bars_per_day=24,
        ema_fast_bars=12,  # 0.5 day
        ema_mid_bars=48,  # 2.0 days
        ema_macro_bars=120,  # 5.0 days
        er_window=20,
        ac_window=96,  # 4 days rolling autocorrelation
        vol_window=168,  # 7 days ATR percentile window
        wf_window=120,  # 5 days rolling walk-forward validation
        target_bar_vol_pct=0.85,
        min_atr_cost_mult=2.5,
        min_hold_bars=4,
        base_max_exposure=0.88,
    ),
    "sp500": AssetProfile(
        bars_per_day=7,
        ema_fast_bars=7,  # 1.0 trading day
        ema_mid_bars=18,  # ~2.5 trading days
        ema_macro_bars=42,  # 6.0 trading days
        er_window=14,
        ac_window=56,  # ~8 trading days
        vol_window=105,  # 15 trading days
        wf_window=70,  # 10 trading days
        target_bar_vol_pct=0.80,
        min_atr_cost_mult=2.2,
        min_hold_bars=3,
        base_max_exposure=0.88,
    ),
    "gold": AssetProfile(
        bars_per_day=7,
        ema_fast_bars=7,  # 1.0 trading day
        ema_mid_bars=18,  # ~2.5 trading days
        ema_macro_bars=42,  # 6.0 trading days
        er_window=14,
        ac_window=56,  # ~8 trading days
        vol_window=105,  # 15 trading days
        wf_window=70,  # 10 trading days
        target_bar_vol_pct=0.90,
        min_atr_cost_mult=2.2,
        min_hold_bars=3,
        base_max_exposure=0.88,
    ),
    "ant": AssetProfile(
        bars_per_day=7,
        ema_fast_bars=7,  # 1.0 trading day
        ema_mid_bars=18,  # ~2.5 trading days
        ema_macro_bars=42,  # 6.0 trading days
        er_window=14,
        ac_window=56,  # ~8 trading days
        vol_window=105,  # 15 trading days
        wf_window=70,  # 10 trading days
        target_bar_vol_pct=2.60,
        min_atr_cost_mult=3.2,
        min_hold_bars=3,
        base_max_exposure=0.88,
    ),
    "usdkrw": AssetProfile(
        bars_per_day=7,
        ema_fast_bars=7,  # 1.0 trading day
        ema_mid_bars=18,  # ~2.5 trading days
        ema_macro_bars=42,  # 6.0 trading days
        er_window=14,
        ac_window=56,  # ~8 trading days
        vol_window=105,  # 15 trading days
        wf_window=70,  # 10 trading days
        target_bar_vol_pct=0.55,
        min_atr_cost_mult=1.8,
        min_hold_bars=3,
        base_max_exposure=0.88,
    ),
    "kodex_inv": AssetProfile(
        bars_per_day=7,
        ema_fast_bars=7,  # 1.0 trading day
        ema_mid_bars=18,  # ~2.5 trading days
        ema_macro_bars=42,  # 6.0 trading days
        er_window=14,
        ac_window=56,  # ~8 trading days
        vol_window=105,  # 15 trading days
        wf_window=70,  # 10 trading days
        target_bar_vol_pct=2.40,
        min_atr_cost_mult=2.6,
        min_hold_bars=3,
        base_max_exposure=0.60,
    ),
    "sqqq": AssetProfile(
        bars_per_day=7,
        ema_fast_bars=7,  # 1.0 trading day
        ema_mid_bars=18,  # ~2.5 trading days
        ema_macro_bars=42,  # 6.0 trading days
        er_window=14,
        ac_window=56,  # ~8 trading days
        vol_window=105,  # 15 trading days
        wf_window=70,  # 10 trading days
        target_bar_vol_pct=2.80,
        min_atr_cost_mult=2.8,
        min_hold_bars=3,
        base_max_exposure=0.60,
    ),
    "usdt": AssetProfile(
        bars_per_day=24,
        ema_fast_bars=12,  # 0.5 day
        ema_mid_bars=48,  # 2.0 days
        ema_macro_bars=120,  # 5.0 days
        er_window=20,
        ac_window=96,  # 4 days rolling autocorrelation
        vol_window=168,  # 7 days ATR percentile window
        wf_window=120,  # 5 days rolling walk-forward validation
        target_bar_vol_pct=0.25,
        min_atr_cost_mult=0.9,  # Low-vol KRW/USD stablecoin: filter dead flat 1-KRW noise while permitting FX trend moves
        min_hold_bars=4,
        base_max_exposure=0.88,
    ),
    "gold_f": AssetProfile(
        bars_per_day=23,
        ema_fast_bars=12,  # ~0.5 trading day (23h CME/COMEX)
        ema_mid_bars=46,  # 2.0 trading days
        ema_macro_bars=115,  # 5.0 trading days
        er_window=20,
        ac_window=92,  # 4 trading days
        vol_window=161,  # 7 trading days
        wf_window=115,  # 5 trading days
        target_bar_vol_pct=0.45,
        min_atr_cost_mult=1.4,
        min_hold_bars=4,
        base_max_exposure=0.88,
    ),
    "sp500_f": AssetProfile(
        bars_per_day=23,
        ema_fast_bars=12,  # ~0.5 trading day (23h CME)
        ema_mid_bars=46,  # 2.0 trading days
        ema_macro_bars=115,  # 5.0 trading days
        er_window=20,
        ac_window=92,  # 4 trading days
        vol_window=161,  # 7 trading days
        wf_window=115,  # 5 trading days
        target_bar_vol_pct=0.40,
        min_atr_cost_mult=1.8,
        min_hold_bars=4,
        base_max_exposure=0.88,
    ),
}


def get_asset_profile(asset_id: str) -> AssetProfile:
    return ASSET_PROFILES.get(asset_id, ASSET_PROFILES["sol"])


ASSET_ORDER: tuple[str, ...] = ("sol", "usdt", "hynix", "kodex_inv", "sp500_f", "gold_f", "ant", "sqqq")
DEFAULT_ASSET_ID = "sol"

# Backward-compatible default constants (SOL)
MARKET = ASSETS["sol"].symbol
ASSET_SYMBOL = ASSETS["sol"].short_name
QUOTE_CURRENCY = ASSETS["sol"].quote_currency
INITIAL_CAPITAL_KRW = ASSETS["sol"].initial_capital
FEE_RATE = ASSETS["sol"].buy_fee_rate
BASE_SLIPPAGE_RATE = ASSETS["sol"].base_slippage_rate

# Dynamic Slippage Calibration
VOL_SLIPPAGE_ATR_THRESHOLD_PCT = 0.8  # Apply extra drift slippage when 1h ATR(14) > 0.8%
VOL_SLIPPAGE_PER_ATR_PCT = 0.0004  # +4 bps per +1.0%p ATR above threshold
MAX_VOL_SLIPPAGE_RATE = 0.0015  # Cap volatility surcharge at 15 bps (0.15%)
STOP_LOSS_EXTRA_SLIPPAGE_RATE = 0.0012  # +12 bps (0.12%) panic-sweep surcharge on intrabar SL
TAKE_PROFIT_SLIPPAGE_RATE = 0.0001  # 1 bp (0.01%) minimal slippage on limit-style intrabar TP
MAX_TOTAL_SLIPPAGE_RATE = 0.0060  # Hard cap at 60 bps (0.60%) per fill

# Regime-Adaptive Short-Term / Swing Risk Guardrails (quant-adaptive-v3)
MAX_POSITION_RATIO = 0.88  # Max 88% of total equity in asset (reduces bull cash drag & KRX integer-share friction)
MIN_ORDER_KRW = 100_000.0
MIN_ORDER_PCT = 5.0  # Ignore tiny orders below 5% to prevent fee churn
DEFAULT_STOP_LOSS_PCT = 2.6
MIN_STOP_LOSS_PCT = 2.2
MAX_STOP_LOSS_PCT = 5.5
DEFAULT_TAKE_PROFIT_PCT = 4.5
MIN_TAKE_PROFIT_PCT = 3.2
MAX_TAKE_PROFIT_PCT = 9.0
BREAKEVEN_TRIGGER_PCT = 2.5  # Minimum gain floor before breakeven+cost SL locks
BREAKEVEN_ATR_MULT = 2.2  # ATR-adaptive breakeven trigger: max(BREAKEVEN_TRIGGER_PCT, atr14_pct * BREAKEVEN_ATR_MULT)
TRAILING_STOP_SLIPPAGE_RATE = 0.0004  # +4 bps surcharge for profitable trailing stops (vs +12 bps panic SL)
SL_COOLDOWN_HOURS_CRYPTO = 4  # Persistent post-SL re-entry cooldown for 24h crypto
SL_COOLDOWN_HOURS_DEFAULT = 3  # Persistent post-SL re-entry cooldown for stocks/ETF/futures
CONSECUTIVE_SL_SIZE_SCALE = 0.5  # Halve next BUY budget after >= 2 consecutive stop-losses
MIN_HOLDING_HOURS = 4.0  # Minimum hold hysteresis to suppress 1h noise whipsaw churn
TIME_STOP_HOURS = 24.0  # Exit stagnant range positions after 24h flat stagnation
DAILY_LOSS_LIMIT_PCT = 5.0  # Block new BUYs if daily drawdown exceeds -5.0%

# Cumulative Storage & Dashboard Payload Caps
CANDLE_STORE_LIMIT = 1500  # Keep up to 1,500 accumulated 1h candles per asset
DASHBOARD_CANDLES_LIMIT = 240  # Send up to 240 candles + strategy overlays to dashboard
DASHBOARD_SERIES_LIMIT = 720  # 30 days of hourly points
DASHBOARD_BRIEFINGS_LIMIT = 96  # 4 days of hourly briefings (compact payload across 8 accounts)
DASHBOARD_TRADES_LIMIT = 200

HTTP_TIMEOUT_SECONDS = 25


def account_dir(asset_id: str, base_data_dir: Path = DATA_DIR) -> Path:
    return base_data_dir / "accounts" / asset_id
