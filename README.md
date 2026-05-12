# 📊 Simons Quant Lab — US Stock Analysis

A beautiful, easy-to-use stock analysis web app inspired by Jim Simons' Medallion Fund. Enter any US stock ticker and get a full mathematical breakdown of where the price might go, how confident the model is, and what big institutions are doing.

---

## 🚀 How to Run

**Requirements:** Python 3.9 or later

1. Install dependencies:
   ```
   pip install flask yfinance numpy pandas scipy
   ```

2. Start the app:
   ```
   python app.py
   ```

3. Open your browser and go to: **http://localhost:5000**

---

## 🧭 How to Use

1. **Type a US stock ticker** in the search box at the top (e.g. `AAPL`, `TSLA`, `NVDA`, `MSFT`)
2. **Choose a time period** (1 month to 5 years of historical data)
3. Click **Analyze** — results appear in about 3-5 seconds

You can also click:
- **🔍 Buy Signals** — dynamically scans the full S&P 500 + top global ADRs (~535 stocks) and shows which ones have bullish signals right now
- **Market Scan** — a full table view of all live stocks with their scores, targets, and win probabilities

---

## 📋 What Each Section Means

### 📊 Signal Tab
**Model Signal** — The app's overall verdict: `STRONG BUY`, `BUY`, `HOLD`, `SELL`, or `STRONG SELL`.

- The **score** goes from −1 (very bearish) to +1 (very bullish)
- The **Kelly %** tells you how much of your portfolio the math suggests sizing this trade (use with care)
- **Market Conditions** shows whether the stock is currently in a Bull 🟢, Sideways 🟡, or Bear 🔴 market regime
- **What's Driving the Signal** breaks down the five model components:
  - *OU Mean Rev* — Is the price stretched too far from its average?
  - *Momentum* — Has it been trending strongly?
  - *RSI Contrarian* — Is it oversold (likely to bounce) or overbought?
  - *MACD Trend* — Short-term momentum crossover signal
  - *Bollinger Band* — Is the price at an extreme relative to recent volatility?

### 🎯 Targets Tab
**Target Price** — Where the model thinks the stock could go (upside estimate).

- The **green badge** shows the % gain from today's price
- **Cut Loss If Wrong** — Where to exit if the trade goes against you (risk management)
  - The red badge shows how far below current price the stop is
- **Risk / Reward bar** — Green = potential reward, Red = potential risk. A good trade has more green than red
- **Chance price hits target** — Monte Carlo simulation: the app runs thousands of simulated price paths to estimate probability
- **Estimated time** — How long the model expects it to take to reach the target

### 🐋 Whales Tab
Shows what big institutions (hedge funds, index funds, pension funds) are doing.

- **ACCUMULATING** 🟢 — Big money is buying more. This is a bullish signal.
- **NEUTRAL** 🟡 — No clear trend in institutional activity
- **DISTRIBUTING** 🔴 — Big money is selling. Be cautious.
- **Avg Buy Zone** — The estimated average price range where institutions recently accumulated shares
- Each row shows:
  - 🦈 Hedge Fund · 📊 Index Fund · 🏦 Institution
  - How many shares they hold and the total value
  - Their estimated average entry price and whether they are currently **in profit** or not

### 🔬 Details Tab
Deep mathematical stats for advanced users:
- **OU Model** — Ornstein-Uhlenbeck mean-reversion: how fast price snaps back to its average
- **Momentum** — Statistical momentum tests across 4 time horizons (T-stat > 1.96 = significant)
- **Fourier Cycles** — Repeating price cycles found by spectral analysis
- **Risk Metrics** — Sharpe ratio, max drawdown, VaR, annualised return, etc.

---

## 📈 Charts Explained

| Chart | What it shows |
|-------|---------------|
| **Price + Kalman + Bollinger** | Main price chart. Cyan dashed line = Kalman filter (smoothed trend). Shaded area = Bollinger Bands (volatility range). |
| **Volume** | Green bars = price went up that day. Red bars = price went down. |
| **RSI (14)** | 0–100 scale. Below 30 = oversold (potential buy). Above 70 = overbought (potential sell). |
| **MACD** | Momentum oscillator. When the blue line crosses above the orange signal line = bullish. |
| **OU Z-Score** | How many standard deviations the price is from its statistical mean. Below −2 = very oversold. |
| **Stochastic** | Another momentum indicator. Below 20 = oversold. Above 80 = overbought. |

---

## ⚠️ Disclaimer

This app is for **educational and research purposes only**. It is not financial advice. All models are mathematical estimates based on historical data — they do not guarantee future results. Always do your own research before making any investment decisions.

---

## 🛠️ Technical Stack

- **Backend:** Python · Flask · yfinance
- **Math:** NumPy · SciPy · Pandas
- **Frontend:** Chart.js · Vanilla JavaScript · CSS3
- **Models:** Kalman Filter · Ornstein-Uhlenbeck · HMM Regime Detection · Fourier FFT · Kelly Criterion
