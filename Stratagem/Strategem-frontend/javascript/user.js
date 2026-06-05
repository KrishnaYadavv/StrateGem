const API_BASE_URL = 'http://localhost:5000/api/investor/';
        let currentUserId = localStorage.getItem('userId');
        let authToken = localStorage.getItem('token');
        let selectedStock = null;
        let orderType = 'BUY';
        let portfolioHoldings = [];
        let ALL_STOCKS = [];

        document.addEventListener('DOMContentLoaded', () => {
            if (!currentUserId || !authToken) {
                window.location.href = 'login.html';
                return;
            }
            document.getElementById('user-id-display').textContent = currentUserId;
            showModule('dashboard');
            document.getElementById('buy-btn').classList.add('ring-4', 'ring-green-300');
            fetchMarketData();
            fetchDashboardData();
            fetchHistoryData();
            setInterval(fetchDashboardData, 10000); 
        });

        function showMessage(message, type = 'success') {
            const box = document.getElementById('message-box');
            box.textContent = message;
            box.style.backgroundColor = type === 'error' ? '#e74c3c' : 'var(--green-1)';
            box.classList.remove('hidden');
            setTimeout(() => { box.classList.add('hidden'); }, 3000);
        }

        async function secureFetch(endpoint, options = {}) {
            options.headers = { ...options.headers, 'Authorization': `Bearer ${authToken}`, 'Content-Type': 'application/json' };
            try {
                const response = await fetch(API_BASE_URL + endpoint, options);
                if (response.status === 401 || response.status === 403) {
                    showMessage('Session expired. Please log in again.', 'error');
                    handleLogout(); 
                    return { error: true };
                }
                const data = await response.json().catch(() => ({}));
                if (!response.ok) {
                    const errMsg = data.error || 'API request failed';
                    showMessage(errMsg, 'error');
                    return { error: true, message: errMsg };
                }
                return data;
            } catch (error) {
                showMessage('Network or API error.', 'error');
                return { error: true, message: error.message };
            }
        }

        function handleLogout() {
            localStorage.removeItem('token');
            localStorage.removeItem('userId');
            localStorage.removeItem('role');
            window.location.href = 'login.html';
        }

        function showModule(moduleId) {
            document.querySelectorAll('.module-content').forEach(el => el.classList.add('hidden'));
            document.getElementById(`${moduleId}-module`).classList.remove('hidden');
            document.getElementById('page-title').textContent = moduleId.charAt(0).toUpperCase() + moduleId.slice(1);
            document.querySelectorAll('.sidebar-link').forEach(link => link.classList.remove('active'));
            const navLink = document.getElementById(`nav-${moduleId}`);
            if(navLink) navLink.classList.add('active');

            if (moduleId === 'dashboard') fetchDashboardData();
            if (moduleId === 'history') fetchHistoryData();
            if (moduleId === 'explore') filterStocks(); 
        }

        function filterStocks() {
            const searchTerm = document.getElementById('market-search').value.toLowerCase();
            const sortBy = document.getElementById('market-sort').value;
            let filtered = ALL_STOCKS.filter(stock =>
                (stock.name || '').toLowerCase().includes(searchTerm) ||
                (stock.symbol || '').toLowerCase().includes(searchTerm) ||
                (stock.sector || '').toLowerCase().includes(searchTerm)
            );
            if (sortBy === 'price_desc') filtered.sort((a, b) => b.price - a.price);
            if (sortBy === 'price_asc') filtered.sort((a, b) => a.price - b.price);
            if (sortBy === 'sector_asc') filtered.sort((a, b) => (a.sector || '').localeCompare(b.sector || ''));
            renderExploreStocks(filtered);
        }

        function renderExploreStocks(stocks) {
            const container = document.getElementById('explore-stock-body');
            if (stocks.length === 0) {
                container.innerHTML = `<tr><td colspan="6" class="px-6 py-4 text-center text-gray-400">No stocks found.</td></tr>`;
                return;
            }
            container.innerHTML = stocks.map(stock => {
                const changePct = Number(stock.changePct || 0);
                const changeClass = changePct >= 0 ? 'text-green-600' : 'text-red-600';
                const changeSign = changePct >= 0 ? '+' : '';

                return `
                    <tr class="hover:bg-gray-50">
                        <td class="px-6 py-4 whitespace-nowrap font-semibold text-[var(--green-1)]">${stock.symbol}</td>
                        <td class="px-6 py-4 whitespace-nowrap">${stock.name}</td>
                        <td class="px-6 py-4 whitespace-nowrap">${stock.sector || '-'}</td>
                        <td class="px-6 py-4 whitespace-nowrap font-medium text-blue-600">₹ ${Number(stock.price).toFixed(2)}</td>
                        <td class="px-6 py-4 whitespace-nowrap font-medium ${changeClass}">${changeSign}${changePct.toFixed(2)}%</td>
                        <td class="px-6 py-4 whitespace-nowrap space-x-2">
                            <button onclick="showChart('${stock.symbol}')" class="text-sm bg-blue-600 text-white px-3 py-1 rounded hover:opacity-80 transition">Chart</button>
                            <button onclick="selectStockForTrade('${stock.symbol}')" class="text-sm bg-[var(--green-1)] text-white px-3 py-1 rounded hover:opacity-80 transition">Trade</button>
                        </td>
                    </tr>
                `
            }).join('');
        }

        async function fetchMarketData() {
            const data = await secureFetch('market');
            if (data.error) return;
            ALL_STOCKS = data.stocks || [];
            filterStocks();
        }

        async function fetchDashboardData() {
            const walletData = await secureFetch('wallet');
            if (!walletData.error) {
                const balance = Number(walletData.balance);
                document.getElementById('wallet-balance').textContent = `₹ ${balance.toFixed(2)}`;
                document.getElementById('order-cash-balance').textContent = `₹ ${balance.toFixed(2)}`;
            }
            
            const portData = await secureFetch('portfolio');
            if (!portData.error) {
                portfolioHoldings = portData.holdings || [];
                document.getElementById('portfolio-value').textContent = `₹ ${Number(portData.totals.portfolioValue).toFixed(2)}`;
                
                let unrealPL = Number(portData.totals.unrealizedPL);
                const plDisplay = document.getElementById('unrealized-pl');
                plDisplay.textContent = `${unrealPL >= 0 ? '₹ ' : '₹ -'}${Math.abs(unrealPL).toFixed(2)}`;
                plDisplay.className = `text-3xl font-bold mt-1 ${unrealPL >= 0 ? 'text-green-600' : 'text-red-600'}`;

                const tbody = document.getElementById('portfolio-body');

                if (portfolioHoldings.length === 0) {
                    tbody.innerHTML = `<tr><td colspan="7" class="px-6 py-4 text-center text-gray-400">No holdings.</td></tr>`;
                } else {
                    tbody.innerHTML = portfolioHoldings.map(h => {
                        const hPL = Number(h.unrealizedPL);
                        const plClass = hPL >= 0 ? 'text-green-600' : 'text-red-600';
                        return `
                            <tr class="hover:bg-gray-50">
                            <td class="px-6 py-4 whitespace-nowrap font-semibold text-[var(--green-1)]">${h.symbol}</td>
                            <td class="px-6 py-4 whitespace-nowrap">${Number(h.quantity)}</td>
                            <td class="px-6 py-4 whitespace-nowrap">₹ ${Number(h.avgBuyPrice).toFixed(2)}</td>
                            <td class="px-6 py-4 whitespace-nowrap">₹ ${Number(h.currentPrice).toFixed(2)}</td>
                            <td class="px-6 py-4 whitespace-nowrap">₹ ${Number(h.currentValue).toFixed(2)}</td>
                            <td class="px-6 py-4 whitespace-nowrap ${plClass}">${hPL >= 0 ? '₹ ' : '₹ -'}${Math.abs(hPL).toFixed(2)}</td>
                            <td class="px-6 py-4 whitespace-nowrap">
                                <button onclick="selectStockForTrade('${h.symbol}')" class="text-sm bg-[var(--green-1)] text-white px-3 py-1 rounded hover:opacity-80 transition">Trade</button>
                            </td>
                            </tr>
                        `
                    }).join('');
                }
            }
            if(document.getElementById('orders-module').classList.contains('hidden') === false && selectedStock){
                updateOwnedSharesAndCost();
            }
        }

        async function fetchHistoryData() {
            const histData = await secureFetch('history');
            if (!histData.error) {
                let realizedPL = Number(histData.realizedPL || 0);
                const plDisplay = document.getElementById('realized-pl');
                
                const plClass = realizedPL >= 0 ? 'text-green-600' : 'text-red-600';
                plDisplay.textContent = `${realizedPL >= 0 ? '₹ ' : '₹ -'}${Math.abs(realizedPL).toFixed(2)}`;
                plDisplay.className = `text-3xl font-bold mt-1 ${plClass}`;


                const tbody = document.getElementById('history-body');
                const rows = histData.history || [];
                if (rows.length === 0) {
                    tbody.innerHTML = `<tr><td colspan="7" class="px-6 py-4 text-center text-gray-400">No transactions.</td></tr>`;
                } else {
                    tbody.innerHTML = rows.map(t => `
                        <tr class="hover:bg-gray-50">
                          <td class="px-6 py-4 text-sm text-gray-900">${t.orderId}</td>
                          <td class="px-6 py-4 text-sm text-gray-900">${t.symbol}</td>
                          <td class="px-6 py-4 text-xs font-semibold ${t.side === 'BUY' ? 'text-green-600' : 'text-red-600'}">
                            ${t.side}
                          </td>
                          <td class="px-6 py-4 text-sm">${t.quantity}</td>
                          <td class="px-6 py-4 text-sm">₹ ${Number(t.price).toFixed(2)}</td>
                          <td class="px-6 py-4 text-sm">${new Date(t.traded_at).toLocaleString()}</td>
                          <td class="px-6 py-4 text-sm">${t.status}</td>
                        </tr>
                    `).join('');
                }
            }
        }

        function selectStockForTrade(symbol) {
            showModule('orders');
            document.getElementById('stock-symbol').value = symbol;
            fetchStockDetails(symbol);
        }

        async function fetchStockDetails(symbol) {
            const card = document.getElementById('stock-details-card');
            document.getElementById('stock-message').classList.add('hidden');
            if (!symbol) {
                card.classList.add('hidden');
                selectedStock = null;
                updateOwnedSharesAndCost(0);
                return;
            }
            
            const upperSymbol = symbol.toUpperCase();
            
            const existingStock = ALL_STOCKS.find(s => s.symbol === upperSymbol);
            
            if (!selectedStock || selectedStock.symbol !== upperSymbol || !existingStock) {
                const data = await secureFetch(`stock/details?symbol=${encodeURIComponent(upperSymbol)}`);
                if (data.error) {
                    card.classList.add('hidden');
                    selectedStock = null;
                    updateOwnedSharesAndCost(0);
                    return;
                }
                const company = data.company;
                selectedStock = { 
                    symbol: company.symbol, 
                    name: company.name, 
                    sector: company.sector, 
                    currentPrice: Number(company.currentPrice) 
                };
            }

            document.getElementById('company-name').textContent = selectedStock.name;
            document.getElementById('company-sector').textContent = selectedStock.sector;
            document.getElementById('current-price').textContent = `₹ ${selectedStock.currentPrice.toFixed(2)}`;
            card.classList.remove('hidden');

            updateOwnedSharesAndCost();
        }
        
        function updateOwnedSharesAndCost() {
            if (!selectedStock) return;
            const selectedSymbolUpper = selectedStock.symbol.toUpperCase();
            const hold = portfolioHoldings.find(h => h.symbol.toUpperCase() === selectedSymbolUpper);
            
            const ownedQty = hold ? Number(hold.quantity) : 0;

            document.getElementById('owned-shares').textContent = ownedQty;
            calculateCost();
        }

        function setOrderType(type) {
            orderType = type;
            document.getElementById('order-type').value = type;
            const buyBtn = document.getElementById('buy-btn');
            const sellBtn = document.getElementById('sell-btn');
            const submitBtn = document.getElementById('submit-order-btn');

            buyBtn.classList.remove('ring-4', 'ring-green-300');
            sellBtn.classList.remove('ring-4', 'ring-red-300');

            if (type === 'BUY') {
                buyBtn.classList.add('ring-4', 'ring-green-300');
                submitBtn.textContent = 'Place BUY Order';
                submitBtn.classList.remove('order-btn-sell');
                submitBtn.classList.add('order-btn-buy');
            } else {
                sellBtn.classList.add('ring-4', 'ring-red-300');
                submitBtn.textContent = 'Place SELL Order';
                submitBtn.classList.remove('order-btn-buy');
                submitBtn.classList.add('order-btn-sell');
            }
            calculateCost();
        }

        function calculateCost() {
            const quantity = parseInt(document.getElementById('order-quantity').value) || 0;
            let estimatedCost = 0;
            if (selectedStock && quantity > 0) {
                estimatedCost = selectedStock.currentPrice * quantity;
            }
            document.getElementById('estimated-cost').textContent = `₹ ${estimatedCost.toFixed(2)}`;
        }

        async function submitOrder() {
            const quantity = parseInt(document.getElementById('order-quantity').value);
            if (!selectedStock || quantity <= 0) {
                showMessage("Invalid quantity or stock selection.", 'error');
                return;
            }
            
            if (orderType === 'SELL') {
                const ownedQty = parseInt(document.getElementById('owned-shares').textContent);
                if (quantity > ownedQty) {
                    showMessage(`Insufficient quantity. You only hold ${ownedQty} shares of ${selectedStock.symbol}.`, 'error');
                    return;
                }
                if (ownedQty === 0) {
                     showMessage(`You do not own any shares of ${selectedStock.symbol} to sell.`, 'error');
                    return;
                }
            }
            
            const orderData = {
                symbol: selectedStock.symbol,
                quantity: quantity,
                type: orderType,
                price: selectedStock.currentPrice
            };

            const res = await secureFetch('order/place', {
                method: 'POST',
                body: JSON.stringify(orderData)
            });
            if (res.error) return; 
            
            showMessage('Order placed successfully!', 'success');
            
            await fetchDashboardData();
            await fetchHistoryData();

            updateOwnedSharesAndCost(); 
            
            showModule('dashboard'); 
        }

        // Chart functions for stock price visualization
        let currentChart = null;
let currentChartSymbol = null;
let currentChartMode = '1y'; // '1y' or '1d'

async function showChart(symbol) {
  currentChartSymbol = symbol;
  currentChartMode = '1y';
  await renderChart(symbol, '1y');
}

async function renderChart(symbol, mode) {
  const chartContainer = document.getElementById('chart-container');
  const chartLoading   = document.getElementById('chart-loading');
  const chartSymbol    = document.getElementById('chart-symbol');

  chartSymbol.textContent = symbol;
  chartContainer.classList.remove('hidden');
  chartLoading.classList.remove('hidden');
  chartLoading.textContent = 'Loading chart data...';
  chartContainer.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

  // Inject toggle buttons if not already present
  if (!document.getElementById('chart-toggle-btns')) {
    const header = chartContainer.querySelector('.flex.justify-between');
    const toggleDiv = document.createElement('div');
    toggleDiv.id = 'chart-toggle-btns';
    toggleDiv.className = 'flex space-x-2';
    toggleDiv.innerHTML = `
      <button id="btn-1y" onclick="switchChartMode('1y')"
        class="px-3 py-1 text-sm rounded font-semibold bg-[var(--green-1)] text-white">
        1 Year
      </button>
      <button id="btn-1d" onclick="switchChartMode('1d')"
        class="px-3 py-1 text-sm rounded font-semibold bg-gray-200 text-gray-700">
        Intraday
      </button>
    `;
    // Insert before the close button
    header.insertBefore(toggleDiv, header.lastElementChild);
  }

  // Update button styles based on active mode
  document.getElementById('btn-1y').className =
    `px-3 py-1 text-sm rounded font-semibold ${mode === '1y' ? 'bg-[var(--green-1)] text-white' : 'bg-gray-200 text-gray-700'}`;
  document.getElementById('btn-1d').className =
    `px-3 py-1 text-sm rounded font-semibold ${mode === '1d' ? 'bg-[var(--green-1)] text-white' : 'bg-gray-200 text-gray-700'}`;

  const endpoint = mode === '1d'
    ? `stock/chart/${symbol}/intraday`
    : `stock/chart/${symbol}`;

  try {
    const data = await secureFetch(endpoint);

    if (data.error) {
      chartLoading.innerHTML = `<p class="text-red-600">${data.error}${data.details ? ' - ' + data.details : ''}</p>`;
      return;
    }

    const chart = data.chart;

    if (!chart || !chart.dates || chart.dates.length === 0) {
      chartLoading.innerHTML = `<p class="text-red-600">No chart data available for ${symbol}.</p>`;
      return;
    }

    chartLoading.classList.add('hidden');

    if (currentChart) {
      currentChart.destroy();
      currentChart = null;
    }

    const isUp = chart.closes[chart.closes.length - 1] >= chart.closes[0];
    const lineColor = isUp ? '#16a34a' : '#dc2626';
    const fillColor = isUp ? 'rgba(22,163,74,0.08)' : 'rgba(220,38,38,0.08)';

    const ctx = document.getElementById('priceChart').getContext('2d');
    currentChart = new Chart(ctx, {
      type: 'line',
      data: {
        labels: chart.dates,
        datasets: [{
          label: `${symbol} - ${mode === '1d' ? 'Intraday (5m)' : '1 Year Daily'} Price (₹)`,
          data: chart.closes,
          borderColor: lineColor,
          backgroundColor: fillColor,
          borderWidth: 2,
          fill: true,
          tension: 0.3,
          pointRadius: 0,
          pointHoverRadius: 4,
          pointBackgroundColor: lineColor
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: {
            display: true,
            labels: { font: { size: 12, weight: 'bold' }, color: '#333' }
          },
          tooltip: {
            backgroundColor: 'rgba(0,0,0,0.75)',
            padding: 10,
            callbacks: {
              label: ctx => ` Close: ₹${ctx.parsed.y.toFixed(2)}`,
              afterBody: (items) => {
                const i = items[0].dataIndex;
                return [
                  `  High : ₹${chart.highs[i]}`,
                  `  Low  : ₹${chart.lows[i]}`
                ];
              }
            }
          }
        },
        scales: {
          x: {
            ticks: {
              maxTicksLimit: mode === '1d' ? 8 : 12,
              maxRotation: 0
            },
            grid: { display: false },
            title: {
              display: true,
              text: mode === '1d' ? 'Time' : 'Date',
              font: { size: 12, weight: 'bold' }
            }
          },
          y: {
            beginAtZero: false,
            ticks: { callback: val => `₹${val.toFixed(2)}` },
            grid: { color: 'rgba(0,0,0,0.05)' },
            title: {
              display: true,
              text: 'Price (₹)',
              font: { size: 12, weight: 'bold' }
            }
          }
        }
      }
    });

  } catch (err) {
    console.error('Chart error:', err);
    chartLoading.innerHTML = `<p class="text-red-600">Failed to load chart: ${err.message}</p>`;
  }
}

async function switchChartMode(mode) {
  if (mode === currentChartMode || !currentChartSymbol) return;
  currentChartMode = mode;
  await renderChart(currentChartSymbol, mode);
}

function closeChart() {
  document.getElementById('chart-container').classList.add('hidden');
  const toggleBtns = document.getElementById('chart-toggle-btns');
  if (toggleBtns) toggleBtns.remove();
  if (currentChart) {
    currentChart.destroy();
    currentChart = null;
  }
  currentChartSymbol = null;
  currentChartMode = '1y';
}