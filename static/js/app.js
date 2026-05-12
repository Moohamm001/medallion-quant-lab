'use strict';

// ── Chart registry ────────────────────────────────────────────────────────────
const charts = {};

// ── Palette (light / white theme) ────────────────────────────────────────────
const C = {
  price:    '#0f172a',
  kalman:   '#0891b2',
  sma20:    '#7c3aed',
  sma50:    '#d97706',
  bbBorder: 'rgba(91,94,244,0.28)',
  bbFill:   'rgba(91,94,244,0.05)',
  volUp:    'rgba(5,150,105,0.40)',
  volDn:    'rgba(220,38,38,0.40)',
  rsi:      '#7c3aed',
  rsiOB:    'rgba(220,38,38,0.07)',
  rsiOS:    'rgba(5,150,105,0.07)',
  macd:     '#2563eb',
  macdSig:  '#ea580c',
  macdUp:   'rgba(5,150,105,0.50)',
  macdDn:   'rgba(220,38,38,0.50)',
  zscore:   '#059669',
  stochK:   '#a21caf',
  stochD:   '#d97706',
  grid:     'rgba(60,100,200,0.06)',
  tick:     '#94a3b8',
};

// ── Chart.js defaults ─────────────────────────────────────────────────────────
Chart.defaults.font.family = "'JetBrains Mono', 'Fira Code', monospace";
Chart.defaults.font.size = 10;
Chart.defaults.color = '#94a3b8';

const baseOpts = (labels) => ({
  responsive: true,
  maintainAspectRatio: false,
  animation: { duration: 350 },
  interaction: { mode: 'index', intersect: false },
  plugins: {
    legend: { display: false },
    tooltip: {
      backgroundColor: 'rgba(255,255,255,0.97)',
      borderColor: 'rgba(60,100,200,0.15)',
      borderWidth: 1,
      titleColor: '#475569',
      bodyColor: '#0f172a',
      padding: 10,
      cornerRadius: 8,
      boxShadow: '0 4px 16px rgba(60,100,200,0.12)',
    },
  },
  scales: {
    x: {
      labels,
      type: 'category',
      ticks: { maxTicksLimit: 7, maxRotation: 0, color: C.tick },
      grid: { color: C.grid },
      border: { color: 'rgba(100,150,200,0.1)' },
    },
  },
});

const rightYAxis = (extra = {}) => ({
  position: 'right',
  grid: { color: C.grid },
  ticks: { color: C.tick, ...extra },
  border: { color: 'rgba(100,150,200,0.1)' },
});

function destroyChart(id) {
  if (charts[id]) { charts[id].destroy(); charts[id] = null; }
}

// decimation helper (keep ≤ 500 pts)
const decimate = (arr, n) => {
  if (!arr) return [];
  const step = n > 500 ? Math.ceil(n / 500) : 1;
  return arr.filter((_, i) => i % step === 0);
};

// ── API helpers ───────────────────────────────────────────────────────────────
let _buyScanData = [];
let _scanData    = [];

// ── Navigation history ────────────────────────────────────────────────────────
let _currentView   = null;
let _currentTicker = null;
const _navHistory  = [];

function pushHistory() {
  if (_currentView) {
    _navHistory.push({ view: _currentView, ticker: _currentTicker });
    updateBackBtn();
  }
}

function goBack() {
  if (!_navHistory.length) return;
  const prev = _navHistory.pop();
  updateBackBtn();
  if (prev.view === 'home') {
    goHome(false);
  } else if (prev.view === 'main' && prev.ticker) {
    runAnalysis(prev.ticker, false);
  } else if (prev.view === 'buyScan') {
    _restoreBuyScan();
  } else if (prev.view === 'scanner') {
    _restoreScanner();
  }
}

function goHome(nav = true) {
  if (nav) pushHistory();
  _currentView = 'home'; _currentTicker = null;
  hide('mainContent'); hide('buyScanEl'); hide('scannerEl'); hide('infoBar');
  show('homePage');
  _navHistory.length = 0;
  updateBackBtn();
}

function runAnalysisFromHome(ticker) {
  const t = ticker || document.getElementById('homeTickerInput')?.value.trim().toUpperCase();
  if (!t) return;
  document.getElementById('tickerInput').value = t;
  hide('homePage');
  runAnalysis(t, true);
}

function updateBackBtn() {
  document.getElementById('backBtn')?.classList.toggle('hidden', _navHistory.length === 0);
}

function _restoreBuyScan() {
  setError(''); hide('mainContent'); hide('scannerEl'); show('buyScanEl');
  if (_buyScanData.length) applyBuyFilters();
}

function _restoreScanner() {
  setError(''); hide('mainContent'); hide('buyScanEl'); show('scannerEl');
  if (_scanData.length) { renderScannerTable(getFilteredScanData()); updateScanFilterCount(getFilteredScanData().length); }
}

// ── Scanner sort / filter state ────────────────────────────────────────────────
let _scanSortCol      = 'score';
let _scanSortDir      = -1;
let _scanSectorFilter = '';
let _scanSignalFilter = '';
let _scanTickerSearch = '';

const SCAN_SORT_MAP = {
  ticker:   r => r.ticker,
  price:    r => r.price,
  change:   r => r.change_pct,
  signal:   r => ({ 'STRONG BUY': 5, 'BUY': 4, 'HOLD': 3, 'SELL': 2, 'STRONG SELL': 1 }[r.signal] || 3),
  score:    r => r.score,
  target:   r => (r.target?.target_price) || 0,
  win_prob: r => (r.target?.win_probability) || 0,
  time:     r => (r.target?.estimated_days) || 999,
  regime:   r => ({ 'BULL': 3, 'SIDEWAYS': 2, 'BEAR': 1 }[r.regime] || 2),
  sharpe:   r => r.sharpe,
  rsi:      r => r.rsi,
  kelly:    r => r.kelly,
};

function getFilteredScanData() {
  let data = [..._scanData];
  if (_scanSectorFilter) data = data.filter(r => r.sector === _scanSectorFilter);
  if (_scanSignalFilter) data = data.filter(r => r.signal === _scanSignalFilter);
  if (_scanTickerSearch) { const q = _scanTickerSearch.toUpperCase(); data = data.filter(r => r.ticker.includes(q)); }
  const fn = SCAN_SORT_MAP[_scanSortCol] || (r => r.score);
  data.sort((a, b) => _scanSortDir * (fn(a) > fn(b) ? 1 : fn(a) < fn(b) ? -1 : 0));
  return data;
}

function sortScanner(col) {
  if (_scanSortCol === col) _scanSortDir *= -1; else { _scanSortCol = col; _scanSortDir = -1; }
  const data = getFilteredScanData();
  renderScannerTable(data);
  updateScanFilterCount(data.length);
}

function applyScanFilters() {
  _scanSectorFilter = document.getElementById('scanSectorFilter')?.value || '';
  _scanSignalFilter = document.getElementById('scanSignalFilter')?.value || '';
  _scanTickerSearch = document.getElementById('scanTickerSearch')?.value || '';
  const data = getFilteredScanData();
  renderScannerTable(data);
  updateScanFilterCount(data.length);
}

function updateScanFilterCount(n) {
  const el = document.getElementById('scanFilterCount');
  if (el) el.textContent = `${n} of ${_scanData.length} stocks`;
}

function populateScanSectors(data) {
  const sel = document.getElementById('scanSectorFilter');
  if (!sel) return;
  const sectors = [...new Set(data.map(r => r.sector).filter(Boolean))].sort();
  const cur = sel.value;
  sel.innerHTML = '<option value="">All Sectors</option>' +
    sectors.map(s => `<option value="${s}"${s === cur ? ' selected' : ''}>${s}</option>`).join('');
}

// ── Buy scan sort / filter state ───────────────────────────────────────────────
let _buySortField    = 'score';
let _buySectorFilter = '';

const BUY_SORT_MAP = {
  score:      d => d.score,
  upside:     d => (d.target?.upside_pct)      || 0,
  win_prob:   d => (d.target?.win_probability) || 0,
  sharpe:     d => d.sharpe,
  change_pct: d => d.change_pct,
};

function applyBuySort() {
  _buySortField = document.getElementById('buySortSelect')?.value || 'score';
  applyBuyFilters();
}

function applyBuyFilters() {
  _buySectorFilter = document.getElementById('buySectorFilter')?.value || '';
  const signalFilter = document.querySelector('.filter-tab.active')?.dataset.filter || 'all';
  let data = [..._buyScanData];
  if (signalFilter !== 'all') data = data.filter(d => d.signal === signalFilter);
  if (_buySectorFilter) data = data.filter(d => d.sector === _buySectorFilter);
  const fn = BUY_SORT_MAP[_buySortField] || (d => d.score);
  data.sort((a, b) => fn(b) - fn(a));
  renderBuyScan(data);
}

function populateBuySectors(data) {
  const sel = document.getElementById('buySectorFilter');
  if (!sel) return;
  const sectors = [...new Set(data.map(d => d.sector).filter(Boolean))].sort();
  const cur = sel.value;
  sel.innerHTML = '<option value="">All Sectors</option>' +
    sectors.map(s => `<option value="${s}"${s === cur ? ' selected' : ''}>${s}</option>`).join('');
}

async function runAnalysis(ticker, nav = true) {
  ticker = ticker || document.getElementById('tickerInput').value.trim().toUpperCase();
  if (!ticker) return;
  document.getElementById('tickerInput').value = ticker;
  const period = document.getElementById('periodSelect').value;

  if (nav) pushHistory();
  _currentView = 'main'; _currentTicker = ticker;

  setLoading(true, 'Running quantitative models…');
  setError('');
  hide('homePage'); hide('mainContent'); hide('buyScanEl'); hide('scannerEl');

  try {
    const res = await fetch(`/api/analyze?ticker=${encodeURIComponent(ticker)}&period=${period}`);
    const data = await res.json();
    if (!res.ok || data.error) throw new Error(data.error || 'Analysis failed');
    renderAll(data);
    loadNews(ticker);
    show('mainContent');
  } catch (e) {
    setError(e.message);
  } finally {
    setLoading(false);
  }
}

async function openBuyScan(nav = true) {
  if (nav) pushHistory();
  _currentView = 'buyScan'; _currentTicker = null;

  setLoading(true, 'Scanning for buy signals…');
  setError('');
  hide('homePage'); hide('mainContent'); hide('scannerEl');
  show('buyScanEl');
  setText('buyScanMeta', 'Scanning…');
  document.getElementById('buyScanGrid').innerHTML = '';

  try {
    const res = await fetch('/api/buy-scan');
    const data = await res.json();
    if (!res.ok) throw new Error('Buy scan failed');
    _buyScanData = data;
    populateBuySectors(data);
    document.querySelectorAll('.filter-tab').forEach(t => t.classList.remove('active'));
    document.querySelector('.filter-tab[data-filter="all"]').classList.add('active');
    applyBuyFilters();
    const cnt = data.length;
    const strong = data.filter(d => d.signal === 'STRONG BUY').length;
    setText('buyScanMeta', `${cnt} opportunities · ${strong} Strong Buy · ${new Date().toLocaleTimeString()}`);
  } catch (e) {
    setError(e.message);
  } finally {
    setLoading(false);
  }
}

async function refreshBuyScan() {
  setLoading(true, 'Refreshing buy signals…');
  try {
    const res = await fetch('/api/buy-scan?nocache=' + Date.now());
    const data = await res.json();
    _buyScanData = data;
    populateBuySectors(data);
    applyBuyFilters();
    setText('buyScanMeta', `${data.length} opportunities · ${new Date().toLocaleTimeString()}`);
  } catch (e) {
    setError(e.message);
  } finally {
    setLoading(false);
  }
}

function closeBuyScan() { hide('buyScanEl'); }

function filterBuyCards(filter, btn) {
  document.querySelectorAll('.filter-tab').forEach(t => t.classList.remove('active'));
  if (btn) btn.classList.add('active');
  applyBuyFilters();
}

async function openScanner(nav = true) {
  if (nav) pushHistory();
  _currentView = 'scanner'; _currentTicker = null;

  setLoading(true, 'Scanning market…');
  setError('');
  hide('homePage'); hide('mainContent'); hide('buyScanEl');
  show('scannerEl');
  setText('scanStatus', 'Loading…');
  document.getElementById('scannerTable').innerHTML = '';

  try {
    const res = await fetch('/api/scanner');
    const data = await res.json();
    if (!res.ok) throw new Error('Scanner failed');
    _scanData = data;
    populateScanSectors(data);
    renderScannerTable(getFilteredScanData());
    updateScanFilterCount(getFilteredScanData().length);
    setText('scanStatus', `${data.length} stocks · ${new Date().toLocaleTimeString()}`);
  } catch (e) {
    setError(e.message);
  } finally {
    setLoading(false);
  }
}

function closeScanner() { hide('scannerEl'); }

// ── NEWS ──────────────────────────────────────────────────────────────────────
async function loadNews(ticker) {
  const listEl    = document.getElementById('newsList');
  const loadingEl = document.getElementById('newsLoading');
  if (!listEl) return;
  listEl.innerHTML = '';
  loadingEl?.classList.remove('hidden');
  try {
    const res  = await fetch(`/api/news?ticker=${encodeURIComponent(ticker)}`);
    const data = await res.json();
    loadingEl?.classList.add('hidden');
    renderNews(data.articles || [], ticker);
  } catch {
    loadingEl?.classList.add('hidden');
    if (listEl) listEl.innerHTML = '<div class="news-empty">Could not load news.</div>';
  }
}

function renderNews(articles, ticker) {
  const listEl = document.getElementById('newsList');
  if (!listEl) return;
  if (!articles.length) {
    listEl.innerHTML = '<div class="news-empty">No recent news found for this ticker.</div>';
    return;
  }
  listEl.innerHTML = articles.map(a => {
    const sent     = _newsSentiment(a.title);
    const sentCol  = sent === 'bear' ? 'var(--red)' : sent === 'bull' ? 'var(--green)' : 'var(--text3)';
    const sentIcon = sent === 'bear' ? '↓' : sent === 'bull' ? '↑' : '→';
    const dateStr  = _fmtNewsDate(a.published);
    const href     = _safeUrl(a.link);
    return `<a href="${_esc(href)}" target="_blank" rel="noopener noreferrer" class="news-item">
      <div class="news-item-top">
        <span class="news-sentiment" style="color:${sentCol}">${sentIcon}</span>
        <span class="news-title">${_esc(a.title)}</span>
      </div>
      <div class="news-meta">
        <span class="news-source">${_esc(a.publisher || '')}</span>
        ${dateStr ? `<span class="news-date">${dateStr}</span>` : ''}
      </div>
      ${a.summary ? `<div class="news-summary">${_esc(a.summary)}</div>` : ''}
    </a>`;
  }).join('');
}

function _fmtNewsDate(pub) {
  if (!pub) return '';
  const d = typeof pub === 'number' ? new Date(pub * 1000) : new Date(pub);
  if (isNaN(d)) return '';
  const diffH = Math.floor((Date.now() - d) / 3600000);
  if (diffH < 1)  return 'Just now';
  if (diffH < 24) return `${diffH}h ago`;
  const diffD = Math.floor(diffH / 24);
  if (diffD === 1) return 'Yesterday';
  if (diffD < 7)   return `${diffD}d ago`;
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function _newsSentiment(title) {
  const t    = (title || '').toLowerCase();
  const bear = ['drop','fell','fall','decline','plunge','crash','warn','cut','miss','disappoint','loss','sink','slump','tumble','halt','suspend','probe','sue','downgrade','layoff','bankrupt','recall','slide','tank'];
  const bull  = ['rise','jump','surge','gain','beat','exceed','growth','profit','record','rally','boost','expand','upgrade','soar','climb','lift','positive','strong','outperform'];
  if (bear.some(w => t.includes(w))) return 'bear';
  if (bull.some(w => t.includes(w))) return 'bull';
  return 'neutral';
}

function _esc(s) {
  return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

function _safeUrl(url) {
  return url && /^https?:\/\//i.test(url) ? url : '#';
}

// ── BUY SCAN RENDERER ─────────────────────────────────────────────────────────
function renderBuyScan(rows) {
  const grid = document.getElementById('buyScanGrid');
  if (!rows.length) {
    grid.innerHTML = `<div style="padding:40px;text-align:center;color:var(--text3)">
      No buy signals found at this time.</div>`;
    return;
  }

  grid.innerHTML = rows.map(r => {
    const isStrong = r.signal === 'STRONG BUY';
    const score01 = Math.max(0, Math.min(1, (r.score + 1) / 2));
    const barW = Math.round(score01 * 100);
    const chgSign = r.change_pct >= 0 ? '+' : '';
    const chgCls = r.change_pct >= 0 ? 'pos' : 'neg';
    const regColor = r.regime === 'BULL' ? 'var(--green)' : r.regime === 'BEAR' ? 'var(--red)' : 'var(--yellow)';
    const rsiColor = r.rsi < 35 ? 'var(--green)' : r.rsi > 65 ? 'var(--red)' : 'var(--text)';
    const kellySign = r.kelly >= 0 ? '+' : '';

    return `
    <div class="buy-card${isStrong ? ' strong' : ''}" style="--sig-color:${r.color}">
      <div class="bc-top">
        <span class="bc-ticker">${r.ticker}</span>
        <span class="bc-signal" style="color:${r.color};border-color:${r.color};background:${r.color}18">
          ${r.signal}
        </span>
      </div>

      <div style="font-size:0.65rem;color:var(--text3);margin-bottom:8px">
        ${r.sector} · ${r.industry}
      </div>

      <div class="bc-price-row">
        <span class="bc-price">$${r.price.toFixed(2)}</span>
        <span class="bc-change ${chgCls}">${chgSign}${r.change_pct.toFixed(2)}%</span>
      </div>

      <div class="bc-score-wrap">
        <div class="bc-score-row">
          <span class="bc-score-label">SCORE</span>
          <span class="bc-score-val" style="color:${r.color}">
            ${r.score >= 0 ? '+' : ''}${r.score.toFixed(3)}
          </span>
        </div>
        <div class="bc-score-bar">
          <div class="bc-score-fill" style="width:${barW}%;background:${r.color}"></div>
        </div>
      </div>

      <!-- Target / Win / Time highlight strip -->
      ${r.target ? (() => {
        const ta = r.target;
        const upsign = ta.upside_pct >= 0 ? '+' : '';
        const upCol = ta.upside_pct >= 0 ? 'var(--green)' : 'var(--red)';
        const prob = ta.win_probability;
        const probCol = prob >= 70 ? 'var(--green)' : prob >= 50 ? '#86efac' : prob >= 35 ? 'var(--yellow)' : 'var(--red)';
        return `<div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:6px;margin-bottom:10px;
                            padding:8px;border-radius:8px;background:rgba(255,255,255,0.03);border:1px solid var(--border)">
          <div style="text-align:center">
            <div style="font-size:0.55rem;color:var(--text3);letter-spacing:1px;margin-bottom:2px">TARGET</div>
            <div style="font-family:var(--font-mono);font-size:0.85rem;font-weight:700;color:var(--yellow)">$${ta.target_price.toFixed(2)}</div>
            <div style="font-size:0.7rem;font-family:var(--font-mono);color:${upCol}">${upsign}${ta.upside_pct.toFixed(1)}%</div>
          </div>
          <div style="text-align:center;border-left:1px solid var(--border);border-right:1px solid var(--border)">
            <div style="font-size:0.55rem;color:var(--text3);letter-spacing:1px;margin-bottom:2px">WIN PROB</div>
            <div style="font-family:var(--font-mono);font-size:1rem;font-weight:700;color:${probCol}">${prob}%</div>
            <div style="height:4px;background:rgba(0,0,0,.3);border-radius:2px;margin:2px 8px 0">
              <div style="height:100%;width:${prob}%;background:${probCol};border-radius:2px"></div>
            </div>
          </div>
          <div style="text-align:center">
            <div style="font-size:0.55rem;color:var(--text3);letter-spacing:1px;margin-bottom:2px">TIME</div>
            <div style="font-family:var(--font-mono);font-size:0.78rem;font-weight:600;color:var(--yellow)">${ta.time_str}</div>
          </div>
        </div>`;
      })() : ''}

      <div class="bc-stats">
        <div class="bc-stat">
          <span class="bc-stat-label">REGIME</span>
          <span class="bc-stat-value" style="color:${regColor}">${r.regime}</span>
        </div>
        <div class="bc-stat">
          <span class="bc-stat-label">SHARPE</span>
          <span class="bc-stat-value" style="color:${r.sharpe >= 1 ? 'var(--green)' : r.sharpe >= 0 ? 'var(--text)' : 'var(--red)'}">
            ${r.sharpe.toFixed(2)}
          </span>
        </div>
        <div class="bc-stat">
          <span class="bc-stat-label">RSI (14)</span>
          <span class="bc-stat-value" style="color:${rsiColor}">${r.rsi}</span>
        </div>
        <div class="bc-stat">
          <span class="bc-stat-label">KELLY</span>
          <span class="bc-stat-value" style="color:${r.kelly >= 0 ? 'var(--green)' : 'var(--red)'}">
            ${kellySign}${r.kelly}%
          </span>
        </div>
        <div class="bc-stat">
          <span class="bc-stat-label">OU Z-SCORE</span>
          <span class="bc-stat-value" style="color:${r.ou_zscore < -1 ? 'var(--green)' : r.ou_zscore > 1 ? 'var(--red)' : 'var(--text)'}">
            ${r.ou_zscore >= 0 ? '+' : ''}${r.ou_zscore}
          </span>
        </div>
        <div class="bc-stat">
          <span class="bc-stat-label">ANN. RET.</span>
          <span class="bc-stat-value" style="color:${r.annual_return >= 0 ? 'var(--green)' : 'var(--red)'}">
            ${r.annual_return >= 0 ? '+' : ''}${r.annual_return}%
          </span>
        </div>
      </div>

      <button class="bc-btn" style="color:${r.color};border-color:${r.color};background:${r.color}14"
              onclick="runAnalysis('${r.ticker}')">
        Deep Analysis →
      </button>
    </div>`;
  }).join('');
}

// ── SCANNER TABLE ─────────────────────────────────────────────────────────────
function _th(label, col) {
  const arrow = _scanSortCol === col ? (_scanSortDir === -1 ? ' ▼' : ' ▲') : '';
  return `<th onclick="sortScanner('${col}')" style="cursor:pointer;user-select:none;white-space:nowrap">${label}<span style="color:var(--indigo);font-size:0.65rem">${arrow}</span></th>`;
}

function renderScannerTable(rows) {
  document.getElementById('scannerTable').innerHTML = `
    <table>
      <thead><tr>
        ${_th('Ticker','ticker')}${_th('Price','price')}${_th('Change','change')}
        ${_th('Signal','signal')}${_th('Score','score')}${_th('Target','target')}
        ${_th('Win %','win_prob')}${_th('Time','time')}
        ${_th('Regime','regime')}${_th('Sharpe','sharpe')}${_th('RSI','rsi')}${_th('Kelly %','kelly')}
      </tr></thead>
      <tbody>
        ${rows.map(r => {
          const chgCls = r.change_pct >= 0 ? 'pos' : 'neg';
          const score01 = Math.max(0, Math.min(1, (r.score + 1) / 2));
          const barW = Math.round(score01 * 50);
          const regColor = r.regime === 'BULL' ? 'var(--green)' : r.regime === 'BEAR' ? 'var(--red)' : 'var(--yellow)';
          const sharpeCls = r.sharpe >= 1 ? 'pos' : r.sharpe < 0 ? 'neg' : '';
          const rsiColor = r.rsi < 35 ? 'var(--green)' : r.rsi > 65 ? 'var(--red)' : '';
          const ta = r.target || {};
          const upSign = (ta.upside_pct || 0) >= 0 ? '+' : '';
          const upCol = (ta.upside_pct || 0) >= 0 ? 'var(--green)' : 'var(--red)';
          const prob = ta.win_probability || 0;
          const probCol = prob >= 70 ? 'var(--green)' : prob >= 50 ? '#86efac' : prob >= 35 ? 'var(--yellow)' : 'var(--red)';
          return `<tr>
            <td><span class="tick-link" onclick="runAnalysis('${r.ticker}')">${r.ticker}</span>
                <div style="font-size:0.62rem;color:var(--text3)">${r.sector}</div></td>
            <td style="font-family:var(--font-mono)">$${r.price.toFixed(2)}</td>
            <td class="${chgCls}" style="font-family:var(--font-mono)">
              ${r.change_pct >= 0 ? '+' : ''}${r.change_pct.toFixed(2)}%
            </td>
            <td><span class="sig-badge" style="color:${r.color};border-color:${r.color};background:${r.color}18">
              ${r.signal}
            </span></td>
            <td>
              <span style="font-family:var(--font-mono);color:${r.color}">
                ${r.score >= 0 ? '+' : ''}${r.score.toFixed(3)}
              </span>
              <span class="tbl-score-bg"><span class="tbl-score-fill" style="width:${barW}px;background:${r.color}"></span></span>
            </td>
            <td style="font-family:var(--font-mono)">
              <span style="color:var(--yellow);font-weight:600">$${(ta.target_price||0).toFixed(2)}</span>
              <span style="color:${upCol};font-size:0.7rem;margin-left:3px">${upSign}${(ta.upside_pct||0).toFixed(1)}%</span>
            </td>
            <td>
              <span style="font-family:var(--font-mono);font-weight:700;color:${probCol}">${prob}%</span>
              <div style="height:4px;background:rgba(0,0,0,.3);border-radius:2px;margin-top:3px;width:44px">
                <div style="height:100%;width:${prob}%;background:${probCol};border-radius:2px"></div>
              </div>
            </td>
            <td style="font-family:var(--font-mono);font-size:0.75rem;color:var(--yellow)">${ta.time_str || '—'}</td>
            <td style="color:${regColor};font-weight:600">${r.regime}</td>
            <td class="${sharpeCls}" style="font-family:var(--font-mono)">${r.sharpe.toFixed(2)}</td>
            <td style="color:${rsiColor || 'var(--text)'};font-family:var(--font-mono)">${r.rsi}</td>
            <td style="color:${r.kelly >= 0 ? 'var(--green)' : 'var(--red)'};font-family:var(--font-mono)">
              ${r.kelly >= 0 ? '+' : ''}${r.kelly}%
            </td>
          </tr>`;
        }).join('')}
      </tbody>
    </table>`;
}

// ── TARGET ANALYSIS ───────────────────────────────────────────────────────────
function renderTargetAnalysis(ta, stop) {
  if (!ta) return;

  // Target price
  setText('taPrice', `$${ta.target_price.toFixed(2)}`);

  // Upside badge
  const upsideEl = document.getElementById('taUpside');
  const sign = ta.upside_pct >= 0 ? '+' : '';
  upsideEl.textContent = `${sign}${ta.upside_pct.toFixed(2)}%`;
  upsideEl.className = `tcl-badge${ta.upside_pct < 0 ? ' red-badge' : ''}`;

  // Cut-loss
  if (stop) {
    setText('slPrice', `$${stop.price.toFixed(2)}`);
    const distSign = stop.distance_pct >= 0 ? '+' : '';
    setText('slDist', `${distSign}${stop.distance_pct.toFixed(1)}%`);

    if (stop.risk_reward > 0) {
      const rrEl = document.getElementById('rrRow');
      rrEl.classList.remove('hidden');
      const total = 1 + stop.risk_reward;
      document.getElementById('rrRisk').style.width   = `${(1 / total) * 100}%`;
      document.getElementById('rrReward').style.width = `${(stop.risk_reward / total) * 100}%`;
      setText('rrRatio', `1 : ${stop.risk_reward.toFixed(1)}`);
    }
  }

  // Win probability bar
  const prob = ta.win_probability;
  const probEl = document.getElementById('taProbPct');
  probEl.textContent = `${prob}%`;
  const probColor = prob >= 70 ? 'var(--green)' : prob >= 50 ? '#86efac' : prob >= 35 ? 'var(--yellow)' : 'var(--red)';
  probEl.style.color = probColor;
  const bar = document.getElementById('taProbBar');
  bar.style.width = `${prob}%`;
  bar.style.background = `linear-gradient(90deg, ${probColor}88, ${probColor})`;
  bar.style.color = probColor;

  // Time to target
  setText('taTime', ta.time_str);

  // Breakdown sub-targets
  document.getElementById('taBreakdown').innerHTML = [
    ['OU Mean',  `$${(ta.ou_mean_target||0).toFixed(2)}`],
    ['Kalman',   `$${(ta.kalman_target||0).toFixed(2)}`],
    ['ATR Tgt',  `$${(ta.atr_target||0).toFixed(2)}`],
  ].map(([lbl, val]) => `
    <div class="ta-bd-item">
      <div class="ta-bd-label">${lbl}</div>
      <div class="ta-bd-val">${val}</div>
    </div>`).join('');
}

// ── ML RENDERER ───────────────────────────────────────────────────────────────
function renderML(ml) {
  const signalCard = document.getElementById('mlSignalCard');
  if (!ml) {
    if (signalCard) signalCard.innerHTML = `
      <div class="section-label">🤖 ML Price Direction</div>
      <div style="color:var(--text3);font-size:0.75rem;padding:20px 0;text-align:center">
        Insufficient data for ML analysis (need 100+ data points).
      </div>`;
    return;
  }

  const compEl = document.getElementById('mlComposite');
  if (compEl) { compEl.textContent = ml.composite; compEl.style.color = ml.composite_color; }

  const avgProbEl = document.getElementById('mlAvgProb');
  if (avgProbEl) avgProbEl.textContent = `Avg probability up across horizons: ${ml.avg_prob_up}%`;

  const horizonsEl = document.getElementById('mlHorizons');
  if (horizonsEl && ml.horizons) {
    horizonsEl.innerHTML = Object.entries(ml.horizons).map(([period, h]) => {
      const upCol = h.prob_up >= 60 ? 'var(--green)' : h.prob_up <= 40 ? 'var(--red)' : 'var(--yellow)';
      const dnCol = h.prob_down >= 60 ? 'var(--red)' : h.prob_down <= 40 ? 'var(--green)' : 'var(--yellow)';
      const sigCol = h.signal === 'BULLISH' ? 'var(--green)' : h.signal === 'BEARISH' ? 'var(--red)' : 'var(--yellow)';
      return `<div class="ml-horizon">
        <div class="ml-horizon-header">
          <span class="ml-horizon-label">${period} Horizon</span>
          <span class="ml-horizon-sig" style="color:${sigCol}">${h.signal}</span>
          <span class="ml-horizon-acc">CV acc ${h.accuracy}%</span>
        </div>
        <div class="ml-prob-row">
          <span class="ml-prob-label">UP</span>
          <div class="ml-prob-track"><div class="ml-prob-fill" style="width:${h.prob_up}%;background:${upCol}"></div></div>
          <span class="ml-prob-val" style="color:${upCol}">${h.prob_up}%</span>
        </div>
        <div class="ml-prob-row">
          <span class="ml-prob-label">DOWN</span>
          <div class="ml-prob-track"><div class="ml-prob-fill" style="width:${h.prob_down}%;background:${dnCol}"></div></div>
          <span class="ml-prob-val" style="color:${dnCol}">${h.prob_down}%</span>
        </div>
      </div>`;
    }).join('');
  }

  const featEl = document.getElementById('mlFeatures');
  if (featEl && ml.feature_importances) {
    const maxImp = Math.max(...ml.feature_importances.map(f => f.importance), 1e-6);
    featEl.innerHTML = ml.feature_importances.map(f => {
      const barW = Math.round((f.importance / maxImp) * 100);
      return `<div class="ml-feat-row">
        <span class="ml-feat-name">${f.name}</span>
        <div class="ml-feat-bar-bg"><div class="ml-feat-bar-fill" style="width:${barW}%"></div></div>
        <span class="ml-feat-val">${(f.importance * 100).toFixed(1)}%</span>
      </div>`;
    }).join('');
  }
}

// ── TAB SWITCHER ──────────────────────────────────────────────────────────────
function switchTab(tabName, btn) {
  document.querySelectorAll('.ptab').forEach(t => t.classList.remove('active'));
  document.querySelectorAll('.tab-pane').forEach(p => p.classList.add('hidden'));
  if (btn) btn.classList.add('active');
  const pane = document.getElementById(`tab-${tabName}`);
  if (pane) pane.classList.remove('hidden');
}

// ── FORMAT HELPERS ────────────────────────────────────────────────────────────
function fmtShares(n) {
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B shs`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M shs`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(0)}K shs`;
  return `${n} shs`;
}

// ── SUMMARY CARD ──────────────────────────────────────────────────────────────
function renderSummary(d) {
  const sig  = d.signal;
  const ta   = d.target;
  const inst = d.institutional;

  setText('sumTicker', d.ticker);

  const badgeEl = document.getElementById('sumBadge');
  badgeEl.textContent       = sig.action;
  badgeEl.style.color       = sig.color;
  badgeEl.style.borderColor = sig.color;
  badgeEl.style.background  = sig.color + '18';

  const chgSign = d.price_change_pct >= 0 ? '+' : '';
  const parts = [
    `${d.company_name || d.ticker} is trading at $${d.current_price.toFixed(2)} (${chgSign}${d.price_change_pct.toFixed(2)}% today) in a ${d.regime.label} market.`,
  ];

  if (ta) {
    const upSign = ta.upside_pct >= 0 ? '+' : '';
    parts.push(`Target ${upSign}${ta.upside_pct.toFixed(1)}% → $${ta.target_price.toFixed(2)} with ${ta.win_probability}% win probability (${ta.time_str}).`);
  }

  if (d.stop_loss) {
    const sl = d.stop_loss;
    parts.push(`Cut-loss at $${sl.price.toFixed(2)} (${sl.distance_pct.toFixed(1)}%) — R/R ${sl.risk_reward.toFixed(1)}:1.`);
  }

  if (inst) {
    const wSig = inst.whale_signal;
    if (wSig && wSig !== 'NEUTRAL') {
      parts.push(`Institutional whales are ${wSig.toLowerCase()} — ${inst.hedge_fund_count} hedge fund${inst.hedge_fund_count !== 1 ? 's' : ''} tracked.`);
    }
  }

  const z = d.ou.z_scores[d.ou.z_scores.length - 1] ?? 0;
  if (Math.abs(z) > 1.5) {
    parts.push(`OU z-score ${z >= 0 ? '+' : ''}${z.toFixed(2)}: ${z < 0 ? 'oversold — below mean, reversion likely upward' : 'overbought — above statistical mean'}.`);
  }

  setText('sumText', parts.join(' '));
}

// ── WHALE TRACKER ─────────────────────────────────────────────────────────────
function renderWhaleTracker(inst, currentPrice) {
  const sigEl     = document.getElementById('whaleSig');
  const holdersEl = document.getElementById('holdersTable');

  if (!inst) {
    sigEl.textContent = 'NO DATA';
    sigEl.style.cssText = 'color:var(--text3);border-color:var(--border);background:transparent';
    holdersEl.innerHTML = '<div style="font-size:0.72rem;color:var(--text3);padding:10px 0">Institutional holder data unavailable.</div>';
    return;
  }

  const sig    = inst.whale_signal || 'NEUTRAL';
  const sigCol = sig === 'ACCUMULATING' ? 'var(--green)' : sig === 'DISTRIBUTING' ? 'var(--red)' : 'var(--yellow)';
  const sigBg  = sig === 'ACCUMULATING' ? 'var(--green-dim)' : sig === 'DISTRIBUTING' ? 'var(--red-dim)' : 'var(--yellow-dim)';
  const sigBdr = sig === 'ACCUMULATING' ? 'rgba(52,211,153,0.3)' : sig === 'DISTRIBUTING' ? 'rgba(248,113,113,0.3)' : 'rgba(251,191,36,0.3)';
  sigEl.textContent       = sig;
  sigEl.style.color       = sigCol;
  sigEl.style.background  = sigBg;
  sigEl.style.borderColor = sigBdr;

  const countEl = document.getElementById('whaleHFCount');
  countEl.textContent = inst.hedge_fund_count
    ? `${inst.hedge_fund_count} hedge fund${inst.hedge_fund_count !== 1 ? 's' : ''} tracked`
    : '';

  // Buy zone
  const zoneEl = document.getElementById('whaleZone');
  if (inst.whale_buy_zone_low && inst.whale_buy_zone_high) {
    setText('whaleZoneVal',
      inst.whale_buy_zone_low === inst.whale_buy_zone_high
        ? `$${inst.whale_buy_zone_low.toFixed(2)}`
        : `$${inst.whale_buy_zone_low.toFixed(2)} – $${inst.whale_buy_zone_high.toFixed(2)}`
    );
    zoneEl.classList.remove('hidden');
  } else {
    zoneEl.classList.add('hidden');
  }

  // Holders table
  const holders = inst.top_holders || [];
  if (!holders.length) {
    holdersEl.innerHTML = '<div style="font-size:0.72rem;color:var(--text3);padding:8px 0">No holder data found.</div>';
    return;
  }

  holdersEl.innerHTML = holders.map(h => {
    const icon = h.type === 'Hedge Fund' ? '🦈' : h.type === 'Index Fund' ? '📊' : '🏦';

    let chgHtml = '';
    if (h.pct_change !== null && h.pct_change !== undefined) {
      const cs = h.pct_change >= 0 ? '+' : '';
      const cc  = h.pct_change > 5  ? 'var(--green)' : h.pct_change < -5 ? 'var(--red)' : 'var(--text3)';
      const cbg = h.pct_change > 5  ? 'var(--green-dim)' : h.pct_change < -5 ? 'var(--red-dim)' : 'rgba(255,255,255,0.04)';
      const cbd = h.pct_change > 5  ? 'rgba(52,211,153,0.25)' : h.pct_change < -5 ? 'rgba(248,113,113,0.25)' : 'var(--border)';
      chgHtml = `<span class="holder-chg" style="color:${cc};background:${cbg};border-color:${cbd}">${cs}${h.pct_change.toFixed(1)}%</span>`;
    }

    let entryHtml = '';
    if (h.avg_price && currentPrice) {
      const ep    = ((h.avg_price / currentPrice) - 1) * 100;
      const eps   = ep >= 0 ? '+' : '';
      // If they bought lower than current, they're in profit (green for us — confirms value)
      const epcol = ep <= 0 ? 'var(--green)' : 'var(--red)';
      const epLabel = ep <= 0 ? '✓ in profit' : '↑ above their cost';
      entryHtml = `
        <div class="holder-avg-price">avg $${h.avg_price.toFixed(2)}</div>
        <div class="holder-entry" style="color:${epcol}">${eps}${ep.toFixed(1)}% vs now · ${epLabel}</div>`;
    }

    return `<div class="holder-row">
      <div class="holder-icon">${icon}</div>
      <div class="holder-info">
        <div class="holder-name">${h.name}</div>
        <div class="holder-type">${h.type}${chgHtml}</div>
      </div>
      <div class="holder-right">
        <div class="holder-shares">${fmtShares(h.shares)}</div>
        ${h.value_usd ? `<div class="holder-entry">${fmtCap(h.value_usd)}</div>` : ''}
        ${entryHtml}
      </div>
    </div>`;
  }).join('');
}

// ── RENDER ALL ────────────────────────────────────────────────────────────────
function renderAll(d) {
  // Reset to Signal tab
  switchTab('signal', document.querySelector('.ptab[data-tab="signal"]'));

  renderInfoBar(d);
  renderSummary(d);
  renderSignal(d.signal);
  renderTargetAnalysis(d.target, d.stop_loss);
  renderWhaleTracker(d.institutional, d.current_price);
  renderRegime(d.regime);
  renderComponents(d.signal.components);
  renderOU(d.ou);
  renderMomentum(d.momentum);
  renderCycles(d.fourier_cycles);
  renderRiskMetrics(d.risk_metrics);
  renderML(d.ml || null);
  renderPriceChart(d);
  renderVolumeChart(d);
  renderRSI(d.dates, d.technical.rsi);
  renderMACD(d.dates, d.technical.macd_line, d.technical.macd_signal, d.technical.macd_hist);
  renderZScore(d.dates, d.ou.z_scores);
  renderStochastic(d.dates, d.technical.stoch_k, d.technical.stoch_d);
}

// ── INFO BAR ──────────────────────────────────────────────────────────────────
function renderInfoBar(d) {
  setText('iCompany', d.company_name || d.ticker);
  setText('iPrice', `$${d.current_price.toFixed(2)}`);
  const chgEl = document.getElementById('iChange');
  const sign = d.price_change_pct >= 0 ? '+' : '';
  chgEl.textContent = `${sign}${d.price_change_pct.toFixed(2)}%`;
  chgEl.className = `info-val mono ${d.price_change_pct >= 0 ? 'pos' : 'neg'}`;
  setText('iSector', d.sector || '—');
  setText('iIndustry', d.industry || '—');
  setText('iMktCap', fmtCap(d.market_cap));
  setText('iPE', d.pe_ratio ? d.pe_ratio.toFixed(1) : '—');
  show('infoBar');
}

// ── SIGNAL CARD ───────────────────────────────────────────────────────────────
function renderSignal(sig) {
  const card = document.getElementById('signalCard');
  card.className = 'card signal-card';
  const cls = sig.action.toLowerCase().replace(/ /g, '-');
  card.classList.add(`sig-${cls}`);

  const el = document.getElementById('signalAction');
  el.textContent = sig.action;
  el.style.color = sig.color;
  el.style.textShadow = `0 0 20px ${sig.color}66`;

  document.getElementById('signalScore').textContent =
    `Score: ${sig.score >= 0 ? '+' : ''}${sig.score.toFixed(4)}`;
  document.getElementById('signalScore').style.color = sig.color;

  document.getElementById('signalKelly').textContent =
    `Kelly position: ${sig.kelly_position_pct >= 0 ? '+' : ''}${sig.kelly_position_pct}%`;

  const pct = ((sig.score + 1) / 2) * 100;
  const bar = document.getElementById('signalBar');
  bar.style.width = `${pct}%`;
  bar.style.background = `linear-gradient(90deg, ${sig.color}80, ${sig.color})`;
  bar.style.boxShadow = `0 0 10px ${sig.color}60`;
}

// ── REGIME ────────────────────────────────────────────────────────────────────
function renderRegime(r) {
  const el = document.getElementById('regimeLabel');
  el.textContent = r.label;
  el.style.color = r.current === 1 ? 'var(--green)' : r.current === -1 ? 'var(--red)' : 'var(--yellow)';

  document.getElementById('regimeBars').innerHTML = [
    ['BULL',     r.bull_pct,     'var(--green)'],
    ['SIDEWAYS', r.sideways_pct, 'var(--yellow)'],
    ['BEAR',     r.bear_pct,     'var(--red)'],
  ].map(([lbl, pct, col]) => `
    <div class="regime-row">
      <span class="regime-row-label" style="color:${col}">${lbl}</span>
      <div class="regime-bar-bg">
        <div class="regime-bar-fill" style="width:${pct}%;background:${col}"></div>
      </div>
      <span class="regime-row-pct" style="color:${col}">${pct}%</span>
    </div>`).join('');
}

// ── COMPONENTS ────────────────────────────────────────────────────────────────
function renderComponents(comps) {
  const NAMES = {
    mean_reversion_ou: 'OU Mean Rev',
    momentum:          'Momentum',
    rsi_contrarian:    'RSI Contrarian',
    macd_trend:        'MACD Trend',
    bollinger_band:    'Bollinger Band',
  };
  document.getElementById('components').innerHTML = Object.entries(comps).map(([k, v]) => {
    const pct = Math.abs(v) * 50;
    const left = v >= 0 ? 50 : 50 - pct;
    const col = v >= 0 ? 'var(--green)' : 'var(--red)';
    return `<div class="comp-row">
      <span class="comp-name">${NAMES[k] || k}</span>
      <div class="comp-bar-bg">
        <div class="comp-mid"></div>
        <div class="comp-bar-fill" style="left:${left}%;width:${pct}%;background:${col}"></div>
      </div>
      <span class="comp-val" style="color:${col}">${v >= 0 ? '+' : ''}${v.toFixed(3)}</span>
    </div>`;
  }).join('');
}

// ── OU STATS ──────────────────────────────────────────────────────────────────
function renderOU(ou) {
  const z = ou.z_scores[ou.z_scores.length - 1] ?? 0;
  document.getElementById('ouStats').innerHTML = statGrid([
    ['Mean Rev. Speed θ', ou.theta.toFixed(4)],
    ['Long-Run Mean μ',   `$${ou.mu.toFixed(2)}`],
    ['Half-Life (days)',  ou.half_life_days.toFixed(1)],
    ['R² Fit',           ou.r_squared.toFixed(3)],
    ['Z-Score',          (z >= 0 ? '+' : '') + z.toFixed(2)],
    ['OU Signal',        (ou.signal >= 0 ? '+' : '') + ou.signal.toFixed(4)],
  ], [null, 'cyan', null, null,
    z < -1.5 ? 'green' : z > 1.5 ? 'red' : null,
    ou.signal > 0 ? 'green' : ou.signal < 0 ? 'red' : null,
  ]);
}

// ── MOMENTUM ──────────────────────────────────────────────────────────────────
function renderMomentum(mom) {
  const items = [], cols = [];
  for (const [k, v] of Object.entries(mom.windows)) {
    items.push([`${k} Return`, `${v.return_pct >= 0 ? '+' : ''}${v.return_pct}%`]);
    cols.push(v.return_pct >= 0 ? 'green' : 'red');
    items.push([`${k} T-Stat`, v.t_stat.toFixed(3)]);
    cols.push(v.t_stat >= 1.96 ? 'green' : v.t_stat <= -1.96 ? 'red' : null);
  }
  items.push(['Combined Signal', (mom.combined_signal >= 0 ? '+' : '') + mom.combined_signal.toFixed(4)]);
  cols.push(mom.combined_signal > 0 ? 'green' : mom.combined_signal < 0 ? 'red' : null);
  document.getElementById('momentumStats').innerHTML = statGrid(items, cols);
}

// ── FOURIER CYCLES ────────────────────────────────────────────────────────────
function renderCycles(cycles) {
  const el = document.getElementById('cyclesStats');
  if (!cycles?.length) {
    el.innerHTML = '<div style="color:var(--text3);font-size:0.72rem;padding:6px 0">Insufficient data</div>';
    return;
  }
  el.innerHTML = cycles.map((c, i) => `
    <div class="cycle-row">
      <span class="cycle-n">CYCLE ${i + 1}</span>
      <span class="cycle-period">${c.period_days}d</span>
      <span class="cycle-amp">amp ${c.amplitude.toFixed(4)}</span>
    </div>`).join('');
}

// ── RISK METRICS ──────────────────────────────────────────────────────────────
function renderRiskMetrics(r) {
  if (!r || !Object.keys(r).length) {
    document.getElementById('riskStats').innerHTML = '<span style="color:var(--text3)">—</span>';
    return;
  }
  document.getElementById('riskStats').innerHTML = statGrid([
    ['Ann. Return',     `${r.annual_return >= 0 ? '+' : ''}${r.annual_return}%`],
    ['Ann. Volatility', `${r.annual_volatility}%`],
    ['Sharpe Ratio',    r.sharpe_ratio.toFixed(3)],
    ['Sortino Ratio',   r.sortino_ratio.toFixed(3)],
    ['Calmar Ratio',    r.calmar_ratio.toFixed(3)],
    ['Max Drawdown',    `${r.max_drawdown}%`],
    ['VaR 95%',         `${r.var_95}%`],
    ['CVaR 95%',        `${r.cvar_95}%`],
    ['Win Rate',        `${r.win_rate}%`],
    ['Skewness',        r.skewness.toFixed(3)],
    ['Kurtosis',        r.kurtosis.toFixed(3)],
  ], [
    r.annual_return >= 0 ? 'green' : 'red',
    'cyan',
    r.sharpe_ratio >= 1 ? 'green' : r.sharpe_ratio >= 0 ? null : 'red',
    r.sortino_ratio >= 1 ? 'green' : r.sortino_ratio >= 0 ? null : 'red',
    r.calmar_ratio >= 1 ? 'green' : r.calmar_ratio >= 0 ? null : 'red',
    'red', 'red', 'red',
    r.win_rate >= 50 ? 'green' : 'red',
    null, null,
  ]);
}

function statGrid(items, colors) {
  return items.map(([lbl, val], i) => {
    const cls = colors?.[i] ? ` ${colors[i]}` : '';
    return `<div class="stat-item">
      <span class="stat-label">${lbl}</span>
      <span class="stat-value${cls}">${val}</span>
    </div>`;
  }).join('');
}

// ── PRICE CHART ───────────────────────────────────────────────────────────────
function renderPriceChart(d) {
  destroyChart('price');
  const n = d.dates.length;
  const dec = arr => decimate(arr, n);
  const decL = arr => decimate(arr, n);
  const labels = decL(d.dates);

  const opts = baseOpts(labels);
  opts.scales.y = { ...rightYAxis({ callback: v => '$' + v.toFixed(0) }) };

  charts.price = new Chart(document.getElementById('priceChart').getContext('2d'), {
    type: 'line',
    data: {
      labels,
      datasets: [
        {
          label: 'BB Upper', data: dec(d.technical.bb_upper),
          borderColor: C.bbBorder, borderWidth: 1, pointRadius: 0,
          fill: '+1', backgroundColor: C.bbFill, tension: 0.2, order: 6,
        },
        {
          label: 'BB Lower', data: dec(d.technical.bb_lower),
          borderColor: C.bbBorder, borderWidth: 1, pointRadius: 0,
          fill: false, backgroundColor: 'transparent', tension: 0.2, order: 6,
        },
        {
          label: 'SMA 50', data: dec(d.technical.sma_50),
          borderColor: C.sma50, borderWidth: 1.2, pointRadius: 0,
          fill: false, tension: 0.2, borderDash: [5, 3], order: 5,
        },
        {
          label: 'SMA 20', data: dec(d.technical.sma_20),
          borderColor: C.sma20, borderWidth: 1.3, pointRadius: 0,
          fill: false, tension: 0.2, order: 4,
        },
        {
          label: 'Kalman', data: dec(d.kalman_prices),
          borderColor: C.kalman, borderWidth: 1.8, pointRadius: 0,
          fill: false, tension: 0.3, borderDash: [7, 3], order: 2,
        },
        {
          label: 'Price', data: dec(d.prices),
          borderColor: C.price, borderWidth: 1.5, pointRadius: 0,
          fill: false, tension: 0.1, order: 1,
        },
      ],
    },
    options: {
      ...opts,
      plugins: {
        ...opts.plugins,
        tooltip: {
          ...opts.plugins.tooltip,
          callbacks: {
            label: ctx => ctx.parsed.y !== null
              ? `${ctx.dataset.label}: $${ctx.parsed.y.toFixed(2)}`
              : null,
          },
        },
      },
    },
  });
}

// ── VOLUME CHART ──────────────────────────────────────────────────────────────
function renderVolumeChart(d) {
  destroyChart('volume');
  const n = d.dates.length;
  const step = n > 500 ? Math.ceil(n / 500) : 1;
  const decL = arr => arr.filter((_, i) => i % step === 0);
  const labels = decL(d.dates);
  const prices = d.prices;
  const colors = d.volumes
    .filter((_, i) => i % step === 0)
    .map((_, j) => (j > 0 && prices[j * step] >= prices[j * step - 1]) ? C.volUp : C.volDn);

  const opts = baseOpts(labels);
  opts.scales.y = rightYAxis({ maxTicksLimit: 3, callback: v => v >= 1e9 ? (v/1e9).toFixed(1)+'B' : v >= 1e6 ? (v/1e6).toFixed(0)+'M' : v });

  charts.volume = new Chart(document.getElementById('volumeChart').getContext('2d'), {
    type: 'bar',
    data: { labels, datasets: [{ label: 'Volume', data: decL(d.volumes), backgroundColor: colors, borderWidth: 0 }] },
    options: opts,
  });
}

// ── RSI ───────────────────────────────────────────────────────────────────────
function renderRSI(dates, rsi) {
  destroyChart('rsi');
  const n = dates.length;
  const dec = arr => decimate(arr, n);
  const decL = arr => decimate(arr, n);
  const labels = decL(dates);
  const opts = baseOpts(labels);
  opts.scales.y = { ...rightYAxis({ stepSize: 25 }), min: 0, max: 100 };

  charts.rsi = new Chart(document.getElementById('rsiChart').getContext('2d'), {
    type: 'line',
    data: {
      labels,
      datasets: [
        { label: 'OB fill', data: labels.map(() => 100), fill: '-1', backgroundColor: C.rsiOB, borderWidth: 0, pointRadius: 0, order: 4 },
        { label: 'OB', data: labels.map(() => 70), borderColor: 'rgba(248,113,113,0.35)', borderWidth: 1, borderDash: [4, 3], pointRadius: 0, fill: false, order: 3 },
        { label: 'OS', data: labels.map(() => 30), borderColor: 'rgba(52,211,153,0.35)', borderWidth: 1, borderDash: [4, 3], pointRadius: 0, fill: '+1', backgroundColor: C.rsiOS, order: 3 },
        { label: 'RSI(14)', data: dec(rsi), borderColor: C.rsi, borderWidth: 1.8, pointRadius: 0, fill: false, tension: 0.2, order: 1 },
      ],
    },
    options: opts,
  });
}

// ── MACD ──────────────────────────────────────────────────────────────────────
function renderMACD(dates, macdLine, macdSig, macdHist) {
  destroyChart('macd');
  const n = dates.length;
  const dec = arr => decimate(arr, n);
  const labels = decimate(dates, n);
  const histColors = dec(macdHist).map(v => v !== null && v >= 0 ? C.macdUp : C.macdDn);
  const opts = baseOpts(labels);
  opts.scales.y = rightYAxis({ maxTicksLimit: 5 });

  charts.macd = new Chart(document.getElementById('macdChart').getContext('2d'), {
    data: {
      labels,
      datasets: [
        { type: 'bar',  label: 'Histogram', data: dec(macdHist), backgroundColor: histColors, order: 3 },
        { type: 'line', label: 'Signal',    data: dec(macdSig),  borderColor: C.macdSig, borderWidth: 1.5, pointRadius: 0, fill: false, tension: 0.2, order: 2 },
        { type: 'line', label: 'MACD',      data: dec(macdLine), borderColor: C.macd,    borderWidth: 1.8, pointRadius: 0, fill: false, tension: 0.2, order: 1 },
      ],
    },
    options: opts,
  });
}

// ── Z-SCORE ───────────────────────────────────────────────────────────────────
function renderZScore(dates, zscores) {
  destroyChart('zscore');
  const n = dates.length;
  const dec = arr => decimate(arr, n);
  const labels = decimate(dates, n);
  const zColors = dec(zscores).map(v =>
    v === null ? 'transparent' : v < -2 ? 'rgba(52,211,153,0.65)' : v > 2 ? 'rgba(248,113,113,0.65)' : 'rgba(52,211,153,0.3)');
  const opts = baseOpts(labels);
  opts.scales.y = rightYAxis({ maxTicksLimit: 5 });

  charts.zscore = new Chart(document.getElementById('zscoreChart').getContext('2d'), {
    data: {
      labels,
      datasets: [
        { type: 'line', label: '+2σ', data: labels.map(() => 2),  borderColor: 'rgba(248,113,113,0.3)', borderWidth: 1, borderDash: [4, 3], pointRadius: 0, fill: false, order: 3 },
        { type: 'line', label: '-2σ', data: labels.map(() => -2), borderColor: 'rgba(52,211,153,0.3)',  borderWidth: 1, borderDash: [4, 3], pointRadius: 0, fill: false, order: 3 },
        { type: 'bar',  label: 'Z-Score', data: dec(zscores), backgroundColor: zColors, order: 1 },
      ],
    },
    options: opts,
  });
}

// ── STOCHASTIC ────────────────────────────────────────────────────────────────
function renderStochastic(dates, k, d_line) {
  destroyChart('stoch');
  const n = dates.length;
  const dec = arr => decimate(arr, n);
  const labels = decimate(dates, n);
  const opts = baseOpts(labels);
  opts.scales.y = { ...rightYAxis({ stepSize: 20 }), min: 0, max: 100 };

  charts.stoch = new Chart(document.getElementById('stochChart').getContext('2d'), {
    type: 'line',
    data: {
      labels,
      datasets: [
        { label: 'OB', data: labels.map(() => 80), borderColor: 'rgba(248,113,113,0.3)', borderWidth: 1, borderDash: [4, 3], pointRadius: 0, fill: false, order: 3 },
        { label: 'OS', data: labels.map(() => 20), borderColor: 'rgba(52,211,153,0.3)',  borderWidth: 1, borderDash: [4, 3], pointRadius: 0, fill: false, order: 3 },
        { label: '%D', data: dec(d_line), borderColor: C.stochD, borderWidth: 1.5, pointRadius: 0, fill: false, tension: 0.2, order: 2 },
        { label: '%K', data: dec(k),      borderColor: C.stochK, borderWidth: 1.8, pointRadius: 0, fill: false, tension: 0.2, order: 1 },
      ],
    },
    options: opts,
  });
}

// ── HELPERS ───────────────────────────────────────────────────────────────────
function setText(id, val) { const e = document.getElementById(id); if (e) e.textContent = val; }
function show(id) { document.getElementById(id)?.classList.remove('hidden'); }
function hide(id) { document.getElementById(id)?.classList.add('hidden'); }

function setLoading(on, msg) {
  document.getElementById('loadingEl').classList.toggle('hidden', !on);
  if (on && msg) {
    const subs = document.querySelector('.loading-sub');
    // leave static sub text
  }
  document.getElementById('analyzeBtn').disabled = on;
  document.getElementById('buyScanBtn').disabled = on;
  document.getElementById('scanBtn').disabled = on;
}

function setError(msg) {
  const el = document.getElementById('errorEl');
  if (msg) {
    document.getElementById('errorMsg').textContent = msg;
    el.classList.remove('hidden');
  } else {
    el.classList.add('hidden');
  }
}

function fmtCap(n) {
  if (!n) return '—';
  if (n >= 1e12) return `$${(n / 1e12).toFixed(2)}T`;
  if (n >= 1e9)  return `$${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6)  return `$${(n / 1e6).toFixed(0)}M`;
  return `$${n}`;
}

// ── INIT ──────────────────────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
  document.getElementById('tickerInput').addEventListener('keydown', e => {
    if (e.key === 'Enter') runAnalysis();
  });

  const homeInput = document.getElementById('homeTickerInput');
  if (homeInput) {
    homeInput.addEventListener('keydown', e => {
      if (e.key === 'Enter') runAnalysisFromHome();
    });
  }

  // Fetch live universe count
  fetch('/api/universe-count').then(r => r.json()).then(d => {
    const title = document.getElementById('scannerTitle');
    if (title) title.textContent = `Full Market Scanner — ${d.count} Stocks (S&P 500 + Global ADRs)`;
  }).catch(() => {});

  // Show home page on initial load
  _currentView = 'home';
  show('homePage');
});
