from flask import Flask, render_template, jsonify, request
import yfinance as yf
import numpy as np
import pandas as pd
from scipy import stats
from concurrent.futures import ThreadPoolExecutor, as_completed
import time
import threading
import warnings
warnings.filterwarnings('ignore')

app = Flask(__name__)

# ── Simple in-memory cache (5-minute TTL) ────────────────────────────────────
_cache = {}
CACHE_TTL = 600   # 10 min — longer scan needs longer cache

def cache_get(key):
    if key in _cache:
        ts, data = _cache[key]
        if time.time() - ts < CACHE_TTL:
            return data
    return None

def cache_set(key, data):
    _cache[key] = (time.time(), data)

# ── Fallback universe (used if dynamic fetch fails) ───────────────────────────
_FALLBACK_UNIVERSE = {
    'AAPL':('Technology','Consumer Electronics'),'MSFT':('Technology','Software'),
    'GOOGL':('Technology','Internet'),'AMZN':('Consumer Disc.','E-Commerce'),
    'NVDA':('Technology','Semiconductors'),'META':('Technology','Social Media'),
    'TSLA':('Consumer Disc.','Auto / EV'),'AVGO':('Technology','Semiconductors'),
    'ORCL':('Technology','Software'),'CRM':('Technology','Cloud Software'),
    'AMD':('Technology','Semiconductors'),'QCOM':('Technology','Semiconductors'),
    'ADBE':('Technology','Creative Software'),'NFLX':('Technology','Streaming'),
    'INTC':('Technology','Semiconductors'),'CSCO':('Technology','Networking'),
    'IBM':('Technology','IT Services'),'TXN':('Technology','Semiconductors'),
    'AMAT':('Technology','Semiconductor Equip.'),'MU':('Technology','Memory Chips'),
    'NOW':('Technology','Cloud Software'),'PANW':('Technology','Cybersecurity'),
    'CRWD':('Technology','Cybersecurity'),'PLTR':('Technology','Data Analytics'),
    'PYPL':('Technology','Fintech'),'SQ':('Technology','Fintech'),
    'UBER':('Technology','Ride-Sharing'),'SNOW':('Technology','Cloud Data'),
    'JPM':('Financials','Banking'),'BAC':('Financials','Banking'),
    'WFC':('Financials','Banking'),'GS':('Financials','Investment Banking'),
    'MS':('Financials','Investment Banking'),'V':('Financials','Payments'),
    'MA':('Financials','Payments'),'AXP':('Financials','Payments'),
    'BLK':('Financials','Asset Management'),'SCHW':('Financials','Brokerage'),
    'UNH':('Healthcare','Insurance'),'JNJ':('Healthcare','Pharma'),
    'LLY':('Healthcare','Pharma'),'ABBV':('Healthcare','Biopharma'),
    'PFE':('Healthcare','Pharma'),'MRK':('Healthcare','Pharma'),
    'TMO':('Healthcare','Life Sciences'),'ISRG':('Healthcare','Surgical Robotics'),
    'AMGN':('Healthcare','Biopharma'),'VRTX':('Healthcare','Biopharma'),
    'WMT':('Consumer Staples','Retail'),'COST':('Consumer Staples','Retail'),
    'PG':('Consumer Staples','Household Products'),'KO':('Consumer Staples','Beverages'),
    'PEP':('Consumer Staples','Beverages'),'HD':('Consumer Disc.','Home Improvement'),
    'MCD':('Consumer Disc.','Fast Food'),'NKE':('Consumer Disc.','Apparel'),
    'SBUX':('Consumer Disc.','Coffee'),'TGT':('Consumer Disc.','Retail'),
    'XOM':('Energy','Oil & Gas'),'CVX':('Energy','Oil & Gas'),
    'COP':('Energy','Oil & Gas'),'OXY':('Energy','Oil & Gas'),
    'CAT':('Industrials','Machinery'),'BA':('Industrials','Aerospace'),
    'HON':('Industrials','Conglomerate'),'RTX':('Industrials','Defense'),
    'LMT':('Industrials','Defense'),'UPS':('Industrials','Logistics'),
    'NEE':('Utilities','Renewable Energy'),'AMT':('Real Estate','Cell Tower REIT'),
    'LIN':('Materials','Industrial Gases'),'FCX':('Materials','Copper Mining'),
    # International ADRs
    'TSM':('Technology','Semiconductors'),'ASML':('Technology','Semiconductor Equip.'),
    'NVO':('Healthcare','Pharma'),'BABA':('Consumer Disc.','E-Commerce'),
    'SAP':('Technology','Enterprise Software'),'TM':('Consumer Disc.','Automotive'),
    'SHEL':('Energy','Oil & Gas'),'BP':('Energy','Oil & Gas'),
    'HSBC':('Financials','Banking'),'RIO':('Materials','Mining'),
    'BHP':('Materials','Mining'),'SONY':('Technology','Consumer Electronics'),
    'HMC':('Consumer Disc.','Automotive'),'UL':('Consumer Staples','Personal Care'),
}

# ── Dynamic universe cache ────────────────────────────────────────────────────
_universe_data  = {}
_universe_lock  = threading.Lock()
_universe_ts    = 0
_UNIVERSE_TTL   = 86400   # refresh daily

def _fetch_sp500() -> dict:
    """Fetch live S&P 500 components from Wikipedia."""
    import io, urllib.request
    url = 'https://en.wikipedia.org/wiki/List_of_S%26P_500_companies'
    req = urllib.request.Request(url, headers={
        'User-Agent': 'Mozilla/5.0 (compatible; StockAnalysis/1.0)'
    })
    with urllib.request.urlopen(req, timeout=15) as resp:
        html = resp.read()
    tables = pd.read_html(io.BytesIO(html))
    # First table on the page is the S&P 500 constituents
    df = tables[0]
    result = {}
    for _, row in df.iterrows():
        ticker   = str(row.get('Symbol', '')).strip().replace('.', '-')
        sector   = str(row.get('GICS Sector', 'N/A')).strip()
        industry = str(row.get('GICS Sub-Industry', 'N/A')).strip()
        if ticker and ticker != 'nan':
            result[ticker] = (sector, industry)
    return result

def _fetch_intl_adrs() -> dict:
    """Top international ADRs that trade on US exchanges."""
    return {
        'TSM':  ('Technology',       'Semiconductors'),
        'ASML': ('Technology',       'Semiconductor Equip.'),
        'NVO':  ('Healthcare',       'Pharma'),
        'BABA': ('Consumer Disc.',   'E-Commerce'),
        'SAP':  ('Technology',       'Enterprise Software'),
        'TM':   ('Consumer Disc.',   'Automotive'),
        'SHEL': ('Energy',           'Oil & Gas'),
        'BP':   ('Energy',           'Oil & Gas'),
        'HSBC': ('Financials',       'Banking'),
        'RIO':  ('Materials',        'Mining'),
        'BHP':  ('Materials',        'Mining'),
        'SONY': ('Technology',       'Consumer Electronics'),
        'HMC':  ('Consumer Disc.',   'Automotive'),
        'UL':   ('Consumer Staples', 'Personal Care'),
        'BTI':  ('Consumer Staples', 'Tobacco'),
        'DEO':  ('Consumer Staples', 'Beverages'),
        'BCS':  ('Financials',       'Banking'),
        'DB':   ('Financials',       'Banking'),
        'ING':  ('Financials',       'Banking'),
        'SAN':  ('Financials',       'Banking'),
        'PHG':  ('Healthcare',       'Medical Devices'),
        'ERIC': ('Technology',       'Telecom Equip.'),
        'NOK':  ('Technology',       'Telecom Equip.'),
        'INFY': ('Technology',       'IT Services'),
        'WIT':  ('Technology',       'IT Services'),
        'HDB':  ('Financials',       'Banking'),
        'IBN':  ('Financials',       'Banking'),
        'VALE': ('Materials',        'Iron Ore / Mining'),
        'PBR':  ('Energy',           'Oil & Gas'),
        'BIDU': ('Technology',       'Internet'),
        'JD':   ('Consumer Disc.',   'E-Commerce'),
        'PDD':  ('Consumer Disc.',   'E-Commerce'),
    }

def get_universe() -> dict:
    """Return current universe dict, refreshing from Wikipedia if stale."""
    global _universe_data, _universe_ts
    with _universe_lock:
        if _universe_data and (time.time() - _universe_ts) < _UNIVERSE_TTL:
            return _universe_data
    # Fetch outside lock to avoid blocking requests during slow network calls
    try:
        sp500 = _fetch_sp500()
        adrs  = _fetch_intl_adrs()
        fresh = {**sp500, **adrs}
        if len(fresh) > 50:       # sanity check — expect 500+ entries
            with _universe_lock:
                _universe_data = fresh
                _universe_ts   = time.time()
            return fresh
    except Exception:
        pass
    # Fall back to hardcoded list if fetch failed
    with _universe_lock:
        if not _universe_data:
            _universe_data = _FALLBACK_UNIVERSE
            _universe_ts   = time.time()
    return _universe_data

# Kick off background prefetch so first scanner request is fast
threading.Thread(target=get_universe, daemon=True).start()

# ── Math models ───────────────────────────────────────────────────────────────

def kalman_filter(prices):
    n = len(prices)
    F = np.array([[1.0, 1.0], [0.0, 1.0]])
    H = np.array([[1.0, 0.0]])
    Q = np.array([[1e-4, 0.0], [0.0, 1e-5]])
    R = np.array([[0.05]])
    x = np.array([[prices[0]], [0.0]])
    P = np.eye(2) * 1000.0
    filtered, trends = np.zeros(n), np.zeros(n)
    for i in range(n):
        xp = F @ x
        Pp = F @ P @ F.T + Q
        S = H @ Pp @ H.T + R
        K = Pp @ H.T @ np.linalg.inv(S)
        x = xp + K @ (np.array([[prices[i]]]) - H @ xp)
        P = (np.eye(2) - K @ H) @ Pp
        filtered[i] = x[0, 0]
        trends[i] = x[1, 0]
    return filtered, trends


def ornstein_uhlenbeck(log_prices, window=30):
    y = np.diff(log_prices)
    x = log_prices[:-1]
    slope, intercept, r_val, _, _ = stats.linregress(x, y)
    theta = max(-slope, 1e-6)
    mu_log = -intercept / slope if abs(slope) > 1e-10 else np.mean(log_prices)
    # Residual sigma (innovation noise of the OU process)
    y_pred = intercept + slope * x
    sigma_ou = float(max(np.std(y - y_pred), 1e-6))
    residuals = log_prices - mu_log
    rm = pd.Series(residuals).rolling(window, min_periods=1).mean().values
    rs = pd.Series(residuals).rolling(window, min_periods=1).std().fillna(1e-10).values
    rs = np.where(rs < 1e-10, 1e-10, rs)
    z = (residuals - rm) / rs
    half_life = np.log(2) / theta
    return {
        'theta': float(theta),
        'mu': float(np.exp(mu_log)),
        'sigma_ou': sigma_ou,
        'half_life_days': float(min(half_life, 999)),
        'r_squared': float(r_val ** 2),
        'z_scores': [round(float(v), 4) if not np.isnan(v) else 0.0 for v in z],
        'signal': float(-z[-1]) if not np.isnan(z[-1]) else 0.0,
    }


def momentum_signal(prices, windows=(5, 21, 63, 126)):
    log_r = np.diff(np.log(prices))
    stats_dict, score = {}, 0.0
    weights = [0.40, 0.30, 0.20, 0.10]
    for w, wt in zip(windows, weights):
        if w < len(prices):
            ret = float(prices[-1] / prices[-w] - 1) if prices[-w] != 0 else 0.0
            wr = log_r[-w:] if w <= len(log_r) else log_r
            t = (np.mean(wr) / (np.std(wr) / np.sqrt(len(wr)))) if np.std(wr) > 0 else 0.0
            stats_dict[f'{w}d'] = {'return_pct': round(ret * 100, 2), 't_stat': round(float(t), 3)}
            score += wt * float(t)
    return {'windows': stats_dict, 'combined_signal': round(score, 4)}


def detect_regime(prices, window=20):
    r = pd.Series(np.diff(np.log(prices)))
    mu_r = r.rolling(window, min_periods=1).mean()
    sd_r = r.rolling(window, min_periods=1).std()
    regimes = []
    for m, s in zip(mu_r, sd_r):
        if pd.isna(s) or s == 0:
            regimes.append(0)
        elif m > 0.5 * s:
            regimes.append(1)
        elif m < -0.5 * s:
            regimes.append(-1)
        else:
            regimes.append(0)
    regimes = [0] + regimes
    cur = regimes[-1]
    total = len(regimes)
    return {
        'regimes': regimes,
        'current': cur,
        'label': {1: 'BULL', -1: 'BEAR', 0: 'SIDEWAYS'}[cur],
        'bull_pct': round(regimes.count(1) / total * 100, 1),
        'bear_pct': round(regimes.count(-1) / total * 100, 1),
        'sideways_pct': round(regimes.count(0) / total * 100, 1),
    }


def fourier_cycles(prices, top_n=3):
    log_p = np.log(prices)
    n = len(log_p)
    trend = np.linspace(log_p[0], log_p[-1], n)
    detrended = log_p - trend
    fft = np.fft.rfft(detrended)
    freqs = np.fft.rfftfreq(n)
    power = np.abs(fft) ** 2
    results = []
    if len(freqs) > 1:
        for idx in np.argsort(power[1:])[::-1][:top_n] + 1:
            if freqs[idx] > 0:
                results.append({
                    'period_days': round(float(1 / freqs[idx]), 1),
                    'amplitude': round(float(np.abs(fft[idx]) / n * 2), 4),
                })
    return results


def risk_metrics(prices, rf_daily=0.05 / 252):
    r = pd.Series(prices).pct_change().dropna().values
    if len(r) < 2:
        return {}
    ann = 252
    mu, sigma = np.mean(r), np.std(r, ddof=1)
    ann_ret = (1 + mu) ** ann - 1
    ann_vol = sigma * np.sqrt(ann)
    sharpe = ((mu - rf_daily) * ann) / (sigma * np.sqrt(ann)) if sigma > 0 else 0.0
    dn = r[r < 0]
    dn_vol = np.std(dn, ddof=1) * np.sqrt(ann) if len(dn) > 1 else ann_vol
    sortino = (ann_ret - 0.05) / dn_vol if dn_vol > 0 else 0.0
    cum = np.cumprod(1 + r)
    peak = np.maximum.accumulate(cum)
    max_dd = float(np.min((cum - peak) / peak))
    calmar = (ann_ret / abs(max_dd)) if max_dd < 0 else 0.0
    var95 = float(np.percentile(r, 5))
    cvar95 = float(np.mean(r[r <= var95])) if np.any(r <= var95) else var95
    return {
        'annual_return': round(ann_ret * 100, 2),
        'annual_volatility': round(ann_vol * 100, 2),
        'sharpe_ratio': round(float(sharpe), 3),
        'sortino_ratio': round(float(sortino), 3),
        'calmar_ratio': round(float(calmar), 3),
        'max_drawdown': round(max_dd * 100, 2),
        'var_95': round(var95 * 100, 2),
        'cvar_95': round(cvar95 * 100, 2),
        'win_rate': round(float(np.mean(r > 0)) * 100, 1),
        'skewness': round(float(stats.skew(r)), 3),
        'kurtosis': round(float(stats.kurtosis(r)), 3),
    }


def kelly_criterion(prices):
    r = pd.Series(prices).pct_change().dropna().values
    mu, var = np.mean(r), np.var(r, ddof=1)
    kelly = (mu / var) * 0.5 if var > 0 else 0.0
    return round(float(np.clip(kelly * 100, -100, 100)), 2)


# ── INSTITUTIONAL / WHALE TRACKER ─────────────────────────────────────────────

_HEDGE_KW = {
    'citadel', 'renaissance', 'two sigma', 'd.e. shaw', 'jane street',
    'millennium', 'point72', 'tiger global', 'coatue', 'third point',
    'elliott', 'appaloosa', 'lone pine', 'soros', 'greenlight', 'baupost',
    'viking global', 'pershing square', 'duquesne', 'icahn', 'bridgewater',
    'aqr', 'dragoneer', 'glenview', 'eminence', 'durable capital',
    'sculptor', 'maverick', 'egerton', 'dan loeb', 'bill ackman',
    'david einhorn', 'chase coleman', 'sequoia fund', 'greenoaks',
    'partner fund', 'tpg', 'tiger', 'light street', 'steadfast',
}
_INDEX_KW = {
    'vanguard', 'blackrock', 'state street', 'ssga', 'fidelity',
    'invesco', 'dimensional', 'northern trust', 'geode', 'schwab',
    'charles schwab', 'mellon', 'bny mellon', 'ishares', 'spdr',
    'john hancock', 'loomis', 'price associates', 't. rowe',
}

def _inst_type(name: str) -> str:
    n = name.lower()
    if any(k in n for k in _HEDGE_KW): return 'Hedge Fund'
    if any(k in n for k in _INDEX_KW):  return 'Index Fund'
    return 'Institution'


def get_institutional_data(ticker: str, hist_df=None) -> dict | None:
    """Fetch 13F holders, classify them, estimate entry prices, and compute whale signal."""
    try:
        df = yf.Ticker(ticker).institutional_holders
        if df is None or df.empty:
            return None
    except Exception:
        return None

    # Normalise column names
    df = df.copy()
    df.columns = [str(c).strip().lower().replace(' ', '_') for c in df.columns]

    holders, hf_changes = [], []

    for _, row in df.head(15).iterrows():
        try:
            name   = str(row.get('holder', row.get('name', 'Unknown')))
            shares = int(float(row.get('shares', 0)))
            pct    = float(row.get('%_out', row.get('pct_out', 0)))
            if pct < 1:
                pct = pct * 100          # convert 0.08 → 8%
            value  = int(float(row.get('value', 0)))
            date_r = row.get('date_reported', row.get('datereported', None))

            # % change this quarter (may not exist in all yf versions)
            chg_raw = row.get('%_change', row.get('pct_change', row.get('change', None)))
            pct_chg = round(float(chg_raw), 1) if chg_raw is not None else None

            # Estimate avg entry price from 60-day history before filing date
            avg_price = None
            if hist_df is not None and date_r is not None:
                try:
                    dt    = pd.Timestamp(date_r)
                    start = dt - pd.Timedelta(days=75)
                    mask  = (hist_df.index >= start) & (hist_df.index <= dt)
                    sub   = hist_df.loc[mask, 'Close'] if 'Close' in hist_df.columns else pd.Series()
                    if len(sub) >= 5:
                        avg_price = round(float(sub.mean()), 2)
                except Exception:
                    pass

            inst_type = _inst_type(name)
            is_hf     = inst_type == 'Hedge Fund'

            holders.append({
                'name':         name,
                'type':         inst_type,
                'shares':       shares,
                'pct_out':      round(pct, 2),
                'value_usd':    value,
                'pct_change':   pct_chg,
                'avg_price':    avg_price,
                'is_hedge_fund': is_hf,
            })
            if is_hf and pct_chg is not None:
                hf_changes.append(pct_chg)

        except Exception:
            continue

    if not holders:
        return None

    # Whale buy zone from hedge-fund avg prices
    hf_prices = [h['avg_price'] for h in holders if h.get('avg_price') and h['is_hedge_fund']]
    all_prices = [h['avg_price'] for h in holders if h.get('avg_price')]
    zone_src   = hf_prices if hf_prices else all_prices
    zone_low   = round(float(min(zone_src)), 2) if zone_src else None
    zone_high  = round(float(max(zone_src)), 2) if zone_src else None

    # Whale signal
    src = hf_changes if hf_changes else [h['pct_change'] for h in holders if h.get('pct_change') is not None]
    if src:
        net        = float(np.mean(src))
        buy_cnt    = sum(1 for c in src if c > 3)
        sell_cnt   = sum(1 for c in src if c < -3)
    else:
        net = buy_cnt = sell_cnt = 0

    if net > 5 or buy_cnt > sell_cnt + 1:
        sig, col = 'ACCUMULATING', '#34d399'
    elif net < -5 or sell_cnt > buy_cnt + 1:
        sig, col = 'DISTRIBUTING', '#f87171'
    else:
        sig, col = 'NEUTRAL',      '#fbbf24'

    return {
        'whale_signal':       sig,
        'whale_color':        col,
        'whale_score':        round(float(np.clip(net / 20, -1, 1)), 4),
        'hedge_fund_count':   len([h for h in holders if h['is_hedge_fund']]),
        'top_holders':        holders[:10],
        'whale_buy_zone_low': zone_low,
        'whale_buy_zone_high': zone_high,
    }


# ── STOP LOSS / CUT-LOSS ──────────────────────────────────────────────────────

def calculate_stop_loss(prices: np.ndarray, signal_score: float,
                        tech: dict, target_price: float) -> dict:
    """
    Compute cut-loss level using 2×ATR and recent support/resistance.
    Enforces minimum 1.5:1 risk/reward ratio.
    """
    current   = float(prices[-1])
    direction = 1   # always show bullish cut-loss (stop below current)

    atr_vals = [v for v in (tech.get('atr') or []) if v is not None]
    atr = float(atr_vals[-1]) if atr_vals else current * 0.02

    # ATR stop
    atr_stop = current - direction * 2.0 * atr

    # Support / resistance stop (20-day extremes)
    if len(prices) >= 20:
        support = float(np.min(prices[-20:])) * 0.995 if direction == 1 \
                  else float(np.max(prices[-20:])) * 1.005
    else:
        support = atr_stop

    # Use less aggressive of the two
    stop = max(atr_stop, support) if direction == 1 else min(atr_stop, support)

    # Enforce 1.5:1 R/R minimum
    reward   = abs(target_price - current)
    max_risk = reward / 1.5
    if direction == 1:
        stop = max(stop, current - max_risk)
    else:
        stop = min(stop, current + max_risk)

    risk    = abs(current - stop)
    rr      = round(reward / risk, 2) if risk > 0 else 0
    dist    = (stop / current - 1) * 100

    return {
        'price':        round(float(stop), 2),
        'distance_pct': round(float(dist), 2),
        'risk_reward':  rr,
        'atr':          round(float(atr), 2),
    }


# ── TARGET PRICE / WIN PROBABILITY / TIME TO TARGET ───────────────────────────

def _fmt_days(d):
    if d <= 7:   return f"{d} trading days"
    if d <= 30:  return f"~{round(d/5)} week{'s' if round(d/5)!=1 else ''} ({d}d)"
    if d <= 90:  return f"~{round(d/21)} month{'s' if round(d/21)!=1 else ''} ({d}d)"
    return f"~{round(d/21)} months"


def target_analysis(prices, ou, momentum, regime, kf_trend_last, tech, n_sims=3000):
    """
    Full target analysis with Monte Carlo win-probability simulation.

    Target = weighted blend of three estimators:
      • OU long-run mean μ       (mean reversion anchor)
      • Kalman trend projection  (current momentum direction)
      • ATR-scaled price target  (volatility-normalised reach)

    Win probability = 60% Monte Carlo OU paths + 40% analytical Φ(-z).
    Time to target   = OU first-passage time adjusted for Kalman trend.
    """
    current   = float(prices[-1])
    log_cur   = np.log(current)
    theta     = ou['theta']
    mu_log    = np.log(ou['mu'])
    ou_target = ou['mu']
    half_life = ou['half_life_days']
    sigma_ou  = ou.get('sigma_ou', float(np.std(np.diff(np.log(prices)))))
    z         = float(ou['z_scores'][-1]) if ou['z_scores'] else 0.0
    z_abs     = abs(z)

    # ── Upside target (always bullish — show potential price gain) ───────────
    horizon = int(np.clip(half_life * max(0.5, z_abs), 5, 90))

    # Kalman: always project upward using abs of trend
    raw_kalman    = current + abs(float(kf_trend_last)) * horizon
    kalman_target = float(np.clip(raw_kalman, current * 1.005, current * 2.0))

    atr_vals = [v for v in (tech.get('atr') or []) if v is not None]
    atr = float(atr_vals[-1]) if atr_vals else current * 0.02

    # ATR target always above current
    atr_target = current + 2.0 * atr

    # OU target: when price is below OU mean it naturally returns there (upside)
    # When price is already above OU mean, use a small forward estimate
    if ou_target > current:
        # Oversold — OU mean provides natural upside target
        if z_abs >= 1.5:
            ou_w, kal_w, atr_w = 0.50, 0.30, 0.20
        elif z_abs >= 0.5:
            ou_w, kal_w, atr_w = 0.40, 0.35, 0.25
        else:
            ou_w, kal_w, atr_w = 0.30, 0.45, 0.25
    else:
        # Price already above OU mean — rely on Kalman / ATR momentum for upside
        ou_target = current + 0.5 * atr   # minimal OU contribution
        ou_w, kal_w, atr_w = 0.10, 0.55, 0.35

    target = ou_w * ou_target + kal_w * kalman_target + atr_w * atr_target
    target = max(target, current + 0.5 * atr)   # floor: at least 0.5 ATR above

    upside_pct = (target / current - 1) * 100

    # ── Win probability (Monte Carlo OU, always tracking upward path) ─────────
    log_target = np.log(max(target, 1e-6))

    x     = np.full(n_sims, log_cur)
    hit   = np.zeros(n_sims, dtype=bool)
    mom   = momentum.get('combined_signal', 0)
    reg   = regime.get('current', 0)
    d_adj = float(np.tanh(mom)) * 0.0001 + {1: 0.0002, -1: -0.0002, 0: 0.0}.get(reg, 0.0)
    noise = np.random.randn(horizon, n_sims) * sigma_ou

    for t in range(horizon):
        x += theta * (mu_log - x) + d_adj + noise[t]
        hit |= (x >= log_target)           # always track upward crossings

    mc_prob  = float(np.mean(hit))
    ana_prob = float(stats.norm.cdf(-z))   # higher when price is below mean
    win_prob = float(np.clip(0.60 * mc_prob + 0.40 * ana_prob, 0.05, 0.95))

    # ── Time to target (OU first-passage approximation) ───────────────────────
    log_dist_mean   = abs(log_cur - mu_log)
    log_dist_target = abs(log_cur - np.log(max(target, 1e-6)))
    fraction = min(log_dist_target / max(log_dist_mean, 1e-6), 0.97)

    if theta > 1e-6 and fraction < 0.99:
        ou_time = float(np.clip(-np.log(max(1 - fraction, 1e-9)) / theta, 3, 365))
    else:
        ou_time = float(np.clip(half_life * max(1, z_abs), 3, 365))

    trend    = float(kf_trend_last)
    time_adj = 0.75 if trend > 1e-6 else 1.2   # upward trend reaches target faster
    est_days = int(np.clip(ou_time * time_adj, 3, 365))

    return {
        'target_price':    round(float(target), 2),
        'upside_pct':      round(float(upside_pct), 2),
        'ou_mean_target':  round(float(ou_target), 2),
        'kalman_target':   round(float(kalman_target), 2),
        'atr_target':      round(float(atr_target), 2),
        'win_probability': round(float(win_prob * 100), 1),
        'estimated_days':  est_days,
        'time_str':        _fmt_days(est_days),
        'horizon_days':    horizon,
    }


def target_analysis_quick(prices, ou, momentum, regime, kf_trend_last):
    """Analytical-only target analysis for the scanner (no Monte Carlo)."""
    current   = float(prices[-1])
    log_cur   = np.log(current)
    theta     = ou['theta']
    mu_log    = np.log(ou['mu'])
    ou_target = ou['mu']
    half_life = ou['half_life_days']
    z         = float(ou['z_scores'][-1]) if ou['z_scores'] else 0.0
    z_abs     = abs(z)
    horizon   = int(np.clip(half_life * max(0.5, z_abs), 5, 60))

    # Always project upside: use abs of Kalman trend
    raw_kalman    = current + abs(float(kf_trend_last)) * horizon
    kalman_target = float(np.clip(raw_kalman, current * 1.005, current * 2.0))

    atr_fallback = current * 0.02
    if ou_target <= current:
        ou_target = current + 0.5 * atr_fallback  # minimal upside when above OU mean

    target = 0.55 * ou_target + 0.45 * kalman_target
    target = max(target, current + 0.5 * atr_fallback)

    upside_pct = (target / current - 1) * 100

    # Analytical probability
    mom = momentum.get('combined_signal', 0)
    reg = regime.get('current', 0)
    base = float(stats.norm.cdf(-z))
    win_prob = float(np.clip(base + 0.06 * float(np.tanh(mom)) + {1: 0.03, -1: -0.03, 0: 0.0}.get(reg, 0), 0.05, 0.95))

    log_dist_mean   = abs(log_cur - mu_log)
    log_dist_target = abs(log_cur - np.log(max(target, 1e-6)))
    fraction = min(log_dist_target / max(log_dist_mean, 1e-6), 0.97)

    if theta > 1e-6 and fraction < 0.99:
        est_days = int(np.clip(-np.log(max(1 - fraction, 1e-9)) / theta, 3, 365))
    else:
        est_days = int(np.clip(half_life * max(1, z_abs), 3, 365))

    # Short format for table
    if est_days <= 10:  ts = f"~{est_days}d"
    elif est_days <= 30: ts = f"~{round(est_days/5)}w"
    else:               ts = f"~{round(est_days/21)}mo"

    return {
        'target_price':    round(float(target), 2),
        'upside_pct':      round(float(upside_pct), 2),
        'win_probability': round(float(win_prob * 100), 1),
        'estimated_days':  est_days,
        'time_str':        ts,
    }


def technical_indicators(df):
    c = df['Close'].values.astype(float)
    h = df['High'].values.astype(float) if 'High' in df else c
    lo = df['Low'].values.astype(float) if 'Low' in df else c
    v = df['Volume'].values.astype(float) if 'Volume' in df else np.ones(len(c))
    s = lambda a: pd.Series(a)

    sma20 = s(c).rolling(20, min_periods=1).mean().values
    sma50 = s(c).rolling(50, min_periods=1).mean().values
    sma200 = s(c).rolling(200, min_periods=1).mean().values
    bb_std = s(c).rolling(20, min_periods=1).std().values
    bb_u = sma20 + 2 * bb_std
    bb_l = sma20 - 2 * bb_std
    bb_w = bb_u - bb_l
    bb_pct = np.where(bb_w > 0, (c - bb_l) / bb_w, 0.5)

    delta = s(c).diff()
    gain = delta.clip(lower=0).rolling(14, min_periods=1).mean()
    loss = (-delta.clip(upper=0)).rolling(14, min_periods=1).mean()
    rsi = (100 - 100 / (1 + gain / loss.replace(0, np.nan))).fillna(50).values

    ema12 = s(c).ewm(span=12, adjust=False).mean()
    ema26 = s(c).ewm(span=26, adjust=False).mean()
    macd_line = (ema12 - ema26).values
    macd_sig = s(macd_line).ewm(span=9, adjust=False).mean().values
    macd_hist = macd_line - macd_sig

    prev_c = np.roll(c, 1); prev_c[0] = c[0]
    tr = np.maximum(h - lo, np.maximum(abs(h - prev_c), abs(lo - prev_c)))
    atr = s(tr).rolling(14, min_periods=1).mean().values

    lo14 = s(lo).rolling(14, min_periods=1).min().values
    hi14 = s(h).rolling(14, min_periods=1).max().values
    stoch_k = np.where((hi14 - lo14) > 0, (c - lo14) / (hi14 - lo14) * 100, 50)
    stoch_d = s(stoch_k).rolling(3, min_periods=1).mean().values
    will_r = np.where((hi14 - lo14) > 0, (hi14 - c) / (hi14 - lo14) * -100, -50)
    vol_ma = s(v).rolling(20, min_periods=1).mean().values
    vol_ratio = np.where(vol_ma > 0, v / vol_ma, 1.0)

    def fl(arr):
        return [round(float(x), 4) if not np.isnan(x) else None for x in arr]

    return {
        'sma_20': fl(sma20), 'sma_50': fl(sma50), 'sma_200': fl(sma200),
        'bb_upper': fl(bb_u), 'bb_mid': fl(sma20), 'bb_lower': fl(bb_l), 'bb_pct': fl(bb_pct),
        'rsi': fl(rsi),
        'macd_line': fl(macd_line), 'macd_signal': fl(macd_sig), 'macd_hist': fl(macd_hist),
        'atr': fl(atr), 'stoch_k': fl(stoch_k), 'stoch_d': fl(stoch_d),
        'williams_r': fl(will_r), 'vol_ratio': fl(vol_ratio),
    }


def ml_signal(prices: np.ndarray, tech: dict) -> dict | None:
    """ML direction prediction using RandomForestClassifier with walk-forward validation."""
    try:
        from sklearn.ensemble import RandomForestClassifier
        from sklearn.model_selection import TimeSeriesSplit
    except ImportError:
        return None

    n = len(prices)
    if n < 100:
        return None

    def _arr(key, default):
        return np.array([x if x is not None else default for x in tech.get(key, [])], dtype=float)

    rsi       = _arr('rsi',       50.0) / 100.0
    macd_hist = _arr('macd_hist', 0.0)
    bb_pct    = _arr('bb_pct',    0.5)
    vol_ratio = _arr('vol_ratio', 1.0)
    atr       = _arr('atr',       0.0)
    sma20     = _arr('sma_20',    0.0)
    sma50     = _arr('sma_50',    0.0)
    sma200    = _arr('sma_200',   0.0)

    def _mom(p, w):
        m = np.zeros(len(p))
        for i in range(w, len(p)):
            m[i] = float(p[i] / p[i - w] - 1) if p[i - w] != 0 else 0.0
        return m

    mom5  = _mom(prices, 5)
    mom21 = _mom(prices, 21)
    mom63 = _mom(prices, 63)

    eps       = 1e-8
    atr_pct   = np.where(prices > eps, atr / prices, 0.02)
    vs_sma20  = np.where(sma20  > eps, prices / sma20  - 1, 0.0)
    vs_sma50  = np.where(sma50  > eps, prices / sma50  - 1, 0.0)
    vs_sma200 = np.where(sma200 > eps, prices / sma200 - 1, 0.0)

    X = np.column_stack([
        rsi, macd_hist, bb_pct, vol_ratio,
        mom5, mom21, mom63, atr_pct,
        vs_sma20, vs_sma50, vs_sma200,
    ])
    X = np.nan_to_num(X, nan=0.0, posinf=0.0, neginf=0.0)

    feat_names = ['RSI', 'MACD Hist', 'BB%', 'Vol Ratio',
                  'Mom 5d', 'Mom 21d', 'Mom 63d', 'ATR%',
                  'vs SMA20', 'vs SMA50', 'vs SMA200']

    importances_sum = np.zeros(len(feat_names))
    results = {}
    tscv = TimeSeriesSplit(n_splits=3)

    for horizon, label in [(5, '5d'), (10, '10d'), (20, '20d')]:
        valid_n = n - horizon
        if valid_n < 80:
            continue

        y = np.array(
            [1 if prices[i + horizon] > prices[i] else 0 for i in range(valid_n)],
            dtype=int,
        )
        X_v = X[:valid_n]

        # Walk-forward accuracy
        accs = []
        for tr_idx, te_idx in tscv.split(X_v):
            if len(tr_idx) < 50:
                continue
            Xtr, ytr = X_v[tr_idx], y[tr_idx]
            Xte, yte = X_v[te_idx], y[te_idx]
            if len(np.unique(ytr)) < 2:
                continue
            clf = RandomForestClassifier(n_estimators=50, max_depth=4, random_state=42, n_jobs=1)
            clf.fit(Xtr, ytr)
            accs.append(float(np.mean(clf.predict(Xte) == yte)))

        accuracy = round(float(np.mean(accs)) * 100, 1) if accs else 50.0

        # Final model on all valid data
        if len(np.unique(y)) < 2:
            continue
        clf_final = RandomForestClassifier(n_estimators=150, max_depth=5, random_state=42, n_jobs=1)
        clf_final.fit(X_v, y)
        importances_sum += clf_final.feature_importances_

        proba   = clf_final.predict_proba(X[-1].reshape(1, -1))[0]
        up_idx  = int(np.where(clf_final.classes_ == 1)[0][0]) if 1 in clf_final.classes_ else 1
        prob_up = float(proba[up_idx])
        signal  = 'BULLISH' if prob_up > 0.55 else ('BEARISH' if prob_up < 0.45 else 'NEUTRAL')

        results[label] = {
            'prob_up':   round(prob_up * 100, 1),
            'prob_down': round((1 - prob_up) * 100, 1),
            'accuracy':  accuracy,
            'signal':    signal,
        }

    if not results:
        return None

    avg_imp  = importances_sum / len(results)
    feat_imp = sorted(zip(feat_names, avg_imp.tolist()), key=lambda x: x[1], reverse=True)
    avg_prob = float(np.mean([v['prob_up'] for v in results.values()]))

    if   avg_prob >= 65: composite, comp_color = 'BULLISH',        '#059669'
    elif avg_prob >= 55: composite, comp_color = 'LEANING BULLISH','#34d399'
    elif avg_prob <= 35: composite, comp_color = 'BEARISH',        '#dc2626'
    elif avg_prob <= 45: composite, comp_color = 'LEANING BEARISH','#f87171'
    else:                composite, comp_color = 'NEUTRAL',         '#d97706'

    return {
        'composite':           composite,
        'composite_color':     comp_color,
        'avg_prob_up':         round(avg_prob, 1),
        'horizons':            results,
        'feature_importances': [{'name': nm, 'importance': round(float(v), 4)} for nm, v in feat_imp],
    }


def composite_signal(ou_sig, mom_sig, regime, rsi, macd_l, macd_s, bb_pct, kelly_pct):
    ou_n = float(np.clip(ou_sig / 2.0, -1, 1))
    mom_n = float(np.clip(mom_sig / 3.0, -1, 1))

    if rsi is not None and not np.isnan(rsi):
        rsi_n = 1.0 if rsi < 30 else (-1.0 if rsi > 70 else (50 - rsi) / 50)
    else:
        rsi_n = 0.0

    if macd_l is not None and macd_s is not None:
        macd_n = float(np.clip((macd_l - macd_s) / (abs(macd_l) + 1e-8) * 2, -1, 1))
    else:
        macd_n = 0.0

    bb_n = float(np.clip(1.0 - 2.0 * (bb_pct or 0.5), -1, 1))
    regime_mult = {1: 1.2, -1: 0.8, 0: 1.0}.get(regime, 1.0)

    score = float(np.clip(
        (0.30 * ou_n + 0.25 * mom_n + 0.20 * rsi_n + 0.15 * macd_n + 0.10 * bb_n) * regime_mult,
        -1, 1
    ))

    if score >= 0.50:
        action, color = 'STRONG BUY', '#34d399'
    elif score >= 0.20:
        action, color = 'BUY', '#10b981'
    elif score <= -0.50:
        action, color = 'STRONG SELL', '#f43f5e'
    elif score <= -0.20:
        action, color = 'SELL', '#ef4444'
    else:
        action, color = 'HOLD', '#fbbf24'

    return {
        'action': action,
        'score': round(score, 4),
        'color': color,
        'kelly_position_pct': kelly_pct,
        'components': {
            'mean_reversion_ou': round(ou_n, 4),
            'momentum': round(mom_n, 4),
            'rsi_contrarian': round(rsi_n, 4),
            'macd_trend': round(macd_n, 4),
            'bollinger_band': round(bb_n, 4),
        },
    }


def _quick_analyze(ticker, period='3mo'):
    """Run lean analysis for scanner (analytical target, no Monte Carlo)."""
    df = yf.Ticker(ticker).history(period=period, auto_adjust=True)
    if df.empty or len(df) < 20:
        return None

    prices = df['Close'].values.astype(float)
    log_p = np.log(prices)

    _, kf_trends = kalman_filter(prices)
    kf_trend_last = float(kf_trends[-1])

    ou = ornstein_uhlenbeck(log_p)
    mom = momentum_signal(prices)
    regime = detect_regime(prices)
    risk = risk_metrics(prices)
    kelly = kelly_criterion(prices)

    # Quick indicators
    c = pd.Series(prices)
    delta = c.diff()
    gain = delta.clip(lower=0).rolling(14, min_periods=1).mean()
    loss = (-delta.clip(upper=0)).rolling(14, min_periods=1).mean()
    rsi_last = float((100 - 100 / (1 + gain / loss.replace(0, np.nan))).fillna(50).values[-1])

    ema12 = c.ewm(span=12, adjust=False).mean()
    ema26 = c.ewm(span=26, adjust=False).mean()
    macd_l = (ema12 - ema26).values
    macd_s = pd.Series(macd_l).ewm(span=9, adjust=False).mean().values

    sma20 = c.rolling(20, min_periods=1).mean().values
    bb_std = c.rolling(20, min_periods=1).std().values
    bb_u = sma20 + 2 * bb_std
    bb_l = sma20 - 2 * bb_std
    bw = float(bb_u[-1] - bb_l[-1])
    bb_pct = float((prices[-1] - bb_l[-1]) / bw) if bw > 0 else 0.5

    sig = composite_signal(
        ou['signal'], mom['combined_signal'], regime['current'],
        rsi_last, float(macd_l[-1]), float(macd_s[-1]), bb_pct, kelly,
    )

    ta = target_analysis_quick(prices, ou, mom, regime, kf_trend_last)

    sector, industry = get_universe().get(ticker, ('N/A', 'N/A'))
    return {
        'ticker': ticker,
        'sector': sector,
        'industry': industry,
        'price': round(float(prices[-1]), 2),
        'change_pct': round(float(prices[-1] / prices[-2] - 1) * 100, 2) if len(prices) > 1 else 0,
        'signal': sig['action'],
        'score': sig['score'],
        'color': sig['color'],
        'regime': regime['label'],
        'sharpe': risk.get('sharpe_ratio', 0),
        'annual_return': risk.get('annual_return', 0),
        'max_dd': risk.get('max_drawdown', 0),
        'rsi': round(rsi_last, 1),
        'kelly': kelly,
        'ou_zscore': round(ou['z_scores'][-1], 2) if ou['z_scores'] else 0,
        'half_life': round(ou['half_life_days'], 1),
        'target': ta,
    }


# ── Routes ────────────────────────────────────────────────────────────────────
@app.route('/')
def index():
    return render_template('index.html')


@app.route('/api/analyze')
def analyze():
    ticker = request.args.get('ticker', 'AAPL').upper().strip()
    period = request.args.get('period', '1y')
    if period not in ('1mo', '3mo', '6mo', '1y', '2y', '5y'):
        period = '1y'

    try:
        stock = yf.Ticker(ticker)
        df = stock.history(period=period, auto_adjust=True)
        if df.empty or len(df) < 20:
            return jsonify({'error': f'No data for "{ticker}". Check the symbol.'}), 404

        info = {}
        try:
            info = stock.info or {}
        except Exception:
            pass

        prices = df['Close'].values.astype(float)
        log_p = np.log(prices)
        dates = [str(d.date()) for d in df.index]
        volumes = [int(v) for v in df['Volume'].values]

        kf_prices, kf_trends = kalman_filter(prices)
        ou = ornstein_uhlenbeck(log_p)
        mom = momentum_signal(prices)
        regime = detect_regime(prices)
        cycles = fourier_cycles(prices)
        risk = risk_metrics(prices)
        kelly = kelly_criterion(prices)
        tech = technical_indicators(df)

        rsi_last = tech['rsi'][-1]
        macd_l_last = tech['macd_line'][-1]
        macd_s_last = tech['macd_signal'][-1]
        bb_pct_last = tech['bb_pct'][-1]

        sig = composite_signal(
            ou['signal'], mom['combined_signal'], regime['current'],
            rsi_last, macd_l_last, macd_s_last, bb_pct_last, kelly,
        )

        ta         = target_analysis(prices, ou, mom, regime, float(kf_trends[-1]), tech)
        stop       = calculate_stop_loss(prices, sig['score'], tech, ta['target_price'])
        inst       = get_institutional_data(ticker, df)
        ml         = ml_signal(prices, tech)

        return jsonify({
            'ticker': ticker,
            'company_name': info.get('longName', ticker),
            'sector': info.get('sector', 'N/A'),
            'industry': info.get('industry', 'N/A'),
            'market_cap': info.get('marketCap', 0),
            'pe_ratio': info.get('trailingPE'),
            'current_price': round(float(prices[-1]), 2),
            'prev_price': round(float(prices[-2]), 2) if len(prices) > 1 else None,
            'price_change_pct': round(float(prices[-1] / prices[-2] - 1) * 100, 2) if len(prices) > 1 else 0,
            'dates': dates,
            'prices': [round(float(p), 2) for p in prices],
            'volumes': volumes,
            'kalman_prices': [round(float(p), 2) for p in kf_prices],
            'kalman_trends': [round(float(t), 6) for t in kf_trends],
            'ou': ou,
            'momentum': mom,
            'regime': regime,
            'fourier_cycles': cycles,
            'risk_metrics': risk,
            'kelly_position': kelly,
            'technical': tech,
            'signal': sig,
            'target': ta,
            'stop_loss': stop,
            'institutional': inst,
            'ml': ml,
        })

    except Exception as e:
        import traceback
        return jsonify({'error': str(e), 'trace': traceback.format_exc()}), 500


@app.route('/api/universe-count')
def universe_count():
    return jsonify({'count': len(get_universe())})


@app.route('/api/scanner')
def scanner():
    """Scan all stocks in universe, return sorted by score."""
    cached = cache_get('scanner')
    if cached:
        return jsonify(cached)

    results = []
    with ThreadPoolExecutor(max_workers=20) as pool:
        futures = {pool.submit(_quick_analyze, t): t for t in get_universe()}
        for future in as_completed(futures):
            r = future.result()
            if r:
                results.append(r)

    results.sort(key=lambda x: x['score'], reverse=True)
    cache_set('scanner', results)
    return jsonify(results)


@app.route('/api/buy-scan')
def buy_scan():
    """Return only BUY and STRONG BUY signals, ranked by score."""
    cached = cache_get('buy_scan')
    if cached:
        return jsonify(cached)

    results = []
    with ThreadPoolExecutor(max_workers=20) as pool:
        futures = {pool.submit(_quick_analyze, t): t for t in get_universe()}
        for future in as_completed(futures):
            r = future.result()
            if r and r['signal'] in ('BUY', 'STRONG BUY'):
                results.append(r)

    results.sort(key=lambda x: x['score'], reverse=True)
    cache_set('buy_scan', results)
    return jsonify(results)


def _parse_news_item(item):
    """Handle both old flat format and new nested-content yfinance format."""
    if not isinstance(item, dict):
        return None
    c = item.get('content') or {}
    if c:
        # New format: item = {'id': ..., 'content': {...}}
        url = (
            (c.get('canonicalUrl') or {}).get('url', '') or
            c.get('url', '') or
            (c.get('clickThroughUrl') or {}).get('url', '')
        )
        return {
            'title':     c.get('title', ''),
            'publisher': (c.get('provider') or {}).get('displayName', ''),
            'link':      url,
            'published': c.get('pubDate', ''),
            'summary':   c.get('summary', '') or c.get('description', ''),
        }
    # Old flat format
    title = item.get('title', '')
    if not title:
        return None
    return {
        'title':     title,
        'publisher': item.get('publisher', ''),
        'link':      item.get('link', ''),
        'published': item.get('providerPublishTime', 0),
        'summary':   '',
    }


@app.route('/api/news')
def get_news():
    ticker = request.args.get('ticker', 'AAPL').upper().strip()
    cached = cache_get(f'news_{ticker}')
    if cached:
        return jsonify(cached)
    try:
        raw = yf.Ticker(ticker).news or []
        articles = [a for a in (_parse_news_item(i) for i in raw[:15]) if a and a['title']]
        result = {'ticker': ticker, 'articles': articles[:12]}
        cache_set(f'news_{ticker}', result)
        return jsonify(result)
    except Exception as e:
        return jsonify({'error': str(e), 'articles': []}), 200


if __name__ == '__main__':
    app.run(debug=True, port=5000, host='0.0.0.0')
