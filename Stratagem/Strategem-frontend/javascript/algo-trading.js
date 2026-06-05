/* =====================================================
   algo-trading.js — Algo Studio Frontend Logic
   Communicates with /api/investor/algo/* endpoints
   ===================================================== */

// Set today as default end date
document.addEventListener('DOMContentLoaded', () => {
    const endDateInput = document.getElementById('algo-end-date');
    if (endDateInput) {
        endDateInput.value = new Date().toISOString().split('T')[0];
    }
});

let algoEquityChart = null;  // Chart.js instance (destroyed/recreated on each run)

/**
 * Collect all config inputs from the form
 */
function getAlgoConfig() {
    const indicators = [];
    if (document.getElementById('ind-rsi').checked)  indicators.push('RSI');
    if (document.getElementById('ind-macd').checked) indicators.push('MACD');
    if (document.getElementById('ind-sma').checked)  indicators.push('SMA');
    if (document.getElementById('ind-ema').checked)  indicators.push('EMA');
    if (document.getElementById('ind-bb').checked)   indicators.push('BB');
    if (document.getElementById('ind-vol').checked)  indicators.push('Volatility');

    return {
        symbol:     document.getElementById('algo-symbol').value.trim() || '^NSEI',
        start_date: document.getElementById('algo-start-date').value,
        end_date:   document.getElementById('algo-end-date').value,
        model:      document.getElementById('algo-model').value,
        indicators,
        capital:    parseFloat(document.getElementById('algo-capital').value) || 100000
    };
}

/**
 * Main entry: called by the three action buttons
 * action = 'backtest' | 'train' | 'validate'
 */
async function runAlgoAction(action) {
    const config = getAlgoConfig();

    // Basic validation
    if (!config.symbol) { showMessage('Please enter a symbol.', 'error'); return; }
    if (!config.start_date || !config.end_date) { showMessage('Please set both dates.', 'error'); return; }
    if (config.indicators.length === 0) { showMessage('Select at least one indicator.', 'error'); return; }

    // UI: loading state
    setAlgoLoading(true, action);
    hideAlgoError();
    hideAlgoResults();

    try {
        const token = localStorage.getItem('token');
        const response = await fetch(`http://localhost:5000/api/investor/algo/${action}`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${token}`
            },
            body: JSON.stringify(config)
        });

        const data = await response.json();

        if (!response.ok || data.error) {
            showAlgoError(data.error || data.details || 'Unknown error from server.');
            return;
        }

        // Render results based on action
        if (action === 'backtest' || action === 'train') {
            renderBacktestResults(data, config);
        } else if (action === 'validate') {
            renderValidationResults(data, config);
        }

    } catch (err) {
        showAlgoError('Network error: ' + err.message + '. Make sure the server is running and Python is installed.');
    } finally {
        setAlgoLoading(false, action);
    }
}

/* -------- Render Backtest / Train Results -------- */
function renderBacktestResults(data, config) {
    const metrics = data.metrics || {};
    const equityCurve = data.equity_curve || [];
    const signals = data.signals || [];

    // Metric cards
    const totalReturn = metrics.total_return_pct;
    const returnEl = document.getElementById('metric-return');
    returnEl.textContent = totalReturn !== undefined ? `${totalReturn >= 0 ? '+' : ''}${totalReturn.toFixed(2)}%` : '--';
    returnEl.className = `algo-metric-value ${totalReturn >= 0 ? 'text-green-600' : 'text-red-600'}`;

    const sharpe = metrics.sharpe_ratio;
    document.getElementById('metric-sharpe').textContent = sharpe !== undefined ? sharpe.toFixed(2) : '--';

    const dd = metrics.max_drawdown_pct;
    const ddEl = document.getElementById('metric-drawdown');
    ddEl.textContent = dd !== undefined ? `-${Math.abs(dd).toFixed(2)}%` : '--';
    ddEl.className = 'algo-metric-value text-red-600';

    const wr = metrics.win_rate_pct;
    document.getElementById('metric-winrate').textContent = wr !== undefined ? `${wr.toFixed(1)}%` : '--';

    document.getElementById('metric-trades').textContent = metrics.total_trades !== undefined ? metrics.total_trades : '--';

    const finalCap = metrics.final_capital;
    document.getElementById('metric-capital').textContent = finalCap !== undefined ? `₹ ${finalCap.toLocaleString('en-IN', { maximumFractionDigits: 0 })}` : '--';

    // Equity curve chart
    renderEquityChart(equityCurve, config.capital);

    // Signal table (last 30 rows)
    renderSignalTable(signals.slice(-30).reverse());

    // Hide validation panel for backtest/train
    document.getElementById('algo-validation-panel').classList.add('hidden');

    showAlgoResults();
}

/* -------- Render Validation Results -------- */
function renderValidationResults(data, config) {
    // Also render the backtest part
    renderBacktestResults(data, config);

    const valPanel = document.getElementById('algo-validation-panel');
    valPanel.classList.remove('hidden');

    const train = data.train_metrics || {};
    const val   = data.val_metrics   || {};

    document.getElementById('val-train-return').textContent = train.total_return_pct !== undefined ? `${train.total_return_pct.toFixed(2)}%` : '--';
    document.getElementById('val-train-sharpe').textContent = train.sharpe_ratio !== undefined ? train.sharpe_ratio.toFixed(2) : '--';
    document.getElementById('val-val-return').textContent   = val.total_return_pct  !== undefined ? `${val.total_return_pct.toFixed(2)}%`  : '--';
    document.getElementById('val-val-sharpe').textContent   = val.sharpe_ratio !== undefined ? val.sharpe_ratio.toFixed(2) : '--';

    // Overfitting check: val Sharpe < 50% of train Sharpe OR val return < 0 while train > 0
    const isOverfit = (
        (train.sharpe_ratio > 0 && val.sharpe_ratio < train.sharpe_ratio * 0.5) ||
        (train.total_return_pct > 5 && val.total_return_pct < 0)
    );

    document.getElementById('algo-overfit-badge').classList.toggle('hidden', !isOverfit);
    document.getElementById('algo-good-badge').classList.toggle('hidden', isOverfit);
}

/* -------- Equity Curve Chart -------- */
function renderEquityChart(equityCurve, initialCapital) {
    const canvas = document.getElementById('algo-equity-chart');
    if (!canvas) return;

    if (algoEquityChart) {
        algoEquityChart.destroy();
        algoEquityChart = null;
    }

    if (!equityCurve || equityCurve.length === 0) return;

    const labels = equityCurve.map(p => p.date);
    const values = equityCurve.map(p => parseFloat(p.portfolio_value.toFixed(2)));

    const isProfit = values[values.length - 1] >= initialCapital;
    const lineColor = isProfit ? '#00b894' : '#e74c3c';
    const fillColor = isProfit ? 'rgba(0,184,148,0.08)' : 'rgba(231,76,60,0.08)';

    const ctx = canvas.getContext('2d');
    algoEquityChart = new Chart(ctx, {
        type: 'line',
        data: {
            labels,
            datasets: [{
                label: 'Portfolio Value (₹)',
                data: values,
                borderColor: lineColor,
                backgroundColor: fillColor,
                borderWidth: 2,
                fill: true,
                tension: 0.3,
                pointRadius: 0,
                pointHoverRadius: 4
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            interaction: { mode: 'index', intersect: false },
            plugins: {
                legend: { display: false },
                tooltip: {
                    backgroundColor: 'rgba(0,0,0,0.75)',
                    callbacks: {
                        label: ctx => ` ₹ ${ctx.parsed.y.toLocaleString('en-IN', { maximumFractionDigits: 0 })}`
                    }
                }
            },
            scales: {
                x: {
                    ticks: { maxTicksLimit: 10, maxRotation: 0 },
                    grid: { display: false }
                },
                y: {
                    ticks: { callback: v => `₹ ${(v/1000).toFixed(0)}k` },
                    grid: { color: 'rgba(0,0,0,0.04)' }
                }
            }
        }
    });
}

/* -------- Signal Table -------- */
function renderSignalTable(signals) {
    const tbody = document.getElementById('algo-signal-body');
    if (!signals || signals.length === 0) {
        tbody.innerHTML = `<tr><td colspan="5" class="py-4 text-center text-gray-400">No signals generated.</td></tr>`;
        return;
    }

    tbody.innerHTML = signals.map(s => {
        const isBuy  = s.signal === 1 || s.signal === '1' || s.signal === 'BUY';
        const retPct = s.daily_return_pct !== undefined ? parseFloat(s.daily_return_pct) : null;
        const retClass = retPct !== null ? (retPct >= 0 ? 'text-green-600' : 'text-red-600') : 'text-gray-400';
        const retText  = retPct !== null ? `${retPct >= 0 ? '+' : ''}${retPct.toFixed(2)}%` : '--';
        const portVal  = s.portfolio_value !== undefined
            ? `₹ ${parseFloat(s.portfolio_value).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`
            : '--';

        return `
            <tr class="hover:bg-gray-50 text-sm">
                <td class="py-2 pr-4 text-gray-600 whitespace-nowrap">${s.date || '--'}</td>
                <td class="py-2 pr-4 font-medium text-gray-800">₹ ${s.close ? parseFloat(s.close).toFixed(2) : '--'}</td>
                <td class="py-2 pr-4">
                    <span class="${isBuy ? 'signal-buy' : 'signal-sell'}">${isBuy ? 'BUY' : 'SELL'}</span>
                </td>
                <td class="py-2 pr-4 font-medium ${retClass}">${retText}</td>
                <td class="py-2 font-medium text-gray-700">${portVal}</td>
            </tr>
        `;
    }).join('');
}

/* -------- UI Helpers -------- */
function setAlgoLoading(loading, action) {
    const statusBar = document.getElementById('algo-status-bar');
    const statusText = document.getElementById('algo-status-text');
    const btns = ['btn-backtest', 'btn-train', 'btn-validate'];

    if (loading) {
        const labels = { backtest: 'Running backtest...', train: 'Training model...', validate: 'Validating strategy...' };
        statusText.textContent = labels[action] || 'Processing...';
        statusBar.classList.remove('hidden');
        btns.forEach(id => { const el = document.getElementById(id); if (el) el.disabled = true; });
    } else {
        statusBar.classList.add('hidden');
        btns.forEach(id => { const el = document.getElementById(id); if (el) el.disabled = false; });
    }
}

function showAlgoError(message) {
    document.getElementById('algo-error-text').textContent = message;
    document.getElementById('algo-error-box').classList.remove('hidden');
    document.getElementById('algo-placeholder').classList.add('hidden');
}

function hideAlgoError() {
    document.getElementById('algo-error-box').classList.add('hidden');
}

function showAlgoResults() {
    document.getElementById('algo-results').classList.remove('hidden');
    document.getElementById('algo-placeholder').classList.add('hidden');
}

function hideAlgoResults() {
    document.getElementById('algo-results').classList.add('hidden');
    document.getElementById('algo-placeholder').classList.remove('hidden');
}