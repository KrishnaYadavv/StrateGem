const API_BASE = 'http://localhost:5000';

let currentEditingSymbol = null;
let currentEditingUserId = null;
let toastTimer = null;
let currentAdminId = localStorage.getItem('userId');

    // ---- TOAST ----
function showToast(msg, type = 'success') {
      const t = document.getElementById('toast');
      if (!t) return;
      t.textContent = msg;
      t.style.backgroundColor = (type === 'error') ? '#e74c3c' : '#00b894';
      t.style.display = 'block';
      if (toastTimer) clearTimeout(toastTimer);
      toastTimer = setTimeout(() => { t.style.display = 'none'; }, 2600);
}

    // ---- AUTH HELPERS ----
    function getAuthToken() {
      return localStorage.getItem('token');
    }
    function getAuthHeaders(json = true) {
      const headers = {};
      const token = getAuthToken();
      if (token) headers['Authorization'] = 'Bearer ' + token;
      if (json) headers['Content-Type'] = 'application/json';
      return headers;
    }
    function requireAdminOrRedirect() {
      const role = localStorage.getItem('role');
      const token = getAuthToken();
      if (!token || role !== 'admin') {
        showToast('Not authorized. Please log in as admin.', 'error');
        setTimeout(() => {
          handleLogout();
        }, 1400);
        return;
      }
      document.getElementById('admin-id-display').textContent = currentAdminId;
    }

    async function secureFetch(path, options = {}) {
      try {
        const res = await fetch(API_BASE + path, {
          ...options,
          headers: {
            ...getAuthHeaders(options.body !== undefined),
            ...(options.headers || {})
          }
        });

        if (res.status === 401 || res.status === 403) {
          showToast('Session expired. Please log in again.', 'error');
          handleLogout();
          return { error: true };
        }

        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          const msg = data.error || data.message || 'Request failed';
          showToast(msg, 'error');
          return { error: true, message: msg };
        }
        return data;
      } catch (err) {
        console.error(err);
        showToast('Network error', 'error');
        return { error: true, message: 'Network error' };
      }
    }

    // ---- NAVIGATION ----
    function setupNavigation() {
      const sidebarLinks = document.querySelectorAll('.sidebar-link');
      sidebarLinks.forEach(link => {
        link.addEventListener('click', function (e) {
          e.preventDefault();
          sidebarLinks.forEach(l => l.classList.remove('active'));
          this.classList.add('active');

          const moduleName = this.id.replace('nav-', '');
          showModule(moduleName);
        });
      });
    }

    function showModule(moduleId) {
      document.querySelectorAll('.module-content').forEach(m => m.classList.add('hidden'));
      const targetModule = document.getElementById(moduleId + '-module');
      const pageTitle = document.getElementById('page-title');

      if (targetModule) {
        targetModule.classList.remove('hidden');
        pageTitle.textContent = targetModule.querySelector('h2').textContent;
      } else {
        document.getElementById('overview-module').classList.remove('hidden');
        pageTitle.textContent = 'Overview';
      }

      if (moduleId === 'stock-management') loadStocks();
      if (moduleId === 'user-monitoring') loadUsers();
      if (moduleId === 'system-reports') loadTransactions();
      if (moduleId === 'stock-live-data') loadStockLiveData();
      if (moduleId === 'overview') loadOverview();
    }

    // ---- OVERVIEW DATA ----
    async function loadOverview() {
      const data = await secureFetch('/api/admin/overview');
      if (data.error) return;

      document.getElementById('metric-total-investors').textContent = data.totalInvestors ?? '0';
      document.getElementById('metric-pending-orders').textContent = data.pendingOrders ?? '0';
      document.getElementById('metric-total-companies').textContent = data.totalCompanies ?? '0';
      document.getElementById('metric-total-value').textContent = data.totalValueTraded != null ? `₹ ${Number(data.totalValueTraded).toFixed(2)}` : '₹ 0.00';

      const topStocksRes = await secureFetch('/api/admin/top-stocks');
      const topStocksBody = document.getElementById('top-stocks-body');
      if (topStocksBody) {
        const stocks = topStocksRes.stocks || [];
        if (topStocksRes.error || stocks.length === 0) {
          topStocksBody.innerHTML = `<tr><td colspan="4" class="px-6 py-4 text-center text-gray-400">No data</td></tr>`;
        } else {
          topStocksBody.innerHTML = stocks.map(s => `
            <tr class="hover:bg-gray-50">
              <td class="px-6 py-4 whitespace-nowrap font-semibold text-[var(--green-1)]">${s.symbol}</td>
              <td class="px-6 py-4 whitespace-nowrap">${s.name || ''}</td>
              <td class="px-6 py-4 whitespace-nowrap">${s.volume}</td>
              <td class="px-6 py-4 whitespace-nowrap">${s.sector || ''}</td>
            </tr>
          `).join('');
        }
      }

      const topInvRes = await secureFetch('/api/admin/top-investors');
      const topInvList = document.getElementById('top-investors-list');
      if (topInvList) {
        const investors = topInvRes.investors || [];
        if (topInvRes.error || investors.length === 0) {
          topInvList.innerHTML = `<li class="text-center text-gray-400 text-sm">No data</li>`;
        } else {
          topInvList.innerHTML = investors.map(u => {
            const pnl = Number(u.realizedPL || 0);
            const pnlClass = pnl >= 0 ? 'text-green-600' : 'text-red-600';
            const pnlSign = pnl >= 0 ? '+' : '';
            return `
              <li class="flex justify-between items-center py-2 border-b last:border-b-0">
                <span class="font-medium">${u.userId}</span>
                <span class="${pnlClass} font-semibold">
                  ${pnlSign}₹ ${Math.abs(pnl).toFixed(2)}
                </span>
              </li>
            `;
          }).join('');
        }
      }
    }

    // ---- MODAL CONTROLS ----
    function openModal(modalId) {
      document.getElementById(modalId).classList.remove('hidden');
    }
    function closeModal(modalId) {
      document.getElementById(modalId).classList.add('hidden');
    }

    // ---- STOCK MANAGEMENT ----
    async function loadStocks() {
      const body = document.getElementById('stock-list-body');
      if (!body) return;
      body.innerHTML = `<tr><td colspan="7" class="px-6 py-4 text-center text-gray-400">Loading...</td></tr>`;

      const data = await secureFetch('/api/admin/stocks');
      if (data.error) return;
      const stocks = data.stocks || [];
      if (stocks.length === 0) {
        body.innerHTML = `<tr><td colspan="7" class="px-6 py-4 text-center text-gray-400">No stocks found.</td></tr>`;
        return;
      }

      body.innerHTML = stocks.map(s => {
        const statusClass = s.is_active ? 'bg-green-100 text-green-800' : 'bg-red-100 text-red-800';
        const statusText = s.is_active ? 'Active' : 'Deactivated';
        const price = Number(s.price ?? 0).toFixed(2);
        const changePct = Number(s.changePct ?? 0);
        const changeClass = changePct >= 0 ? 'text-green-600' : 'text-red-600';
        const changeSign = changePct >= 0 ? '+' : '';
        
        return `
          <tr class="hover:bg-gray-50">
            <td class="px-6 py-4 whitespace-nowrap font-semibold text-[var(--green-1)]">${s.symbol}</td>
            <td class="px-6 py-4 whitespace-nowrap">${s.name}</td>
            <td class="px-6 py-4 whitespace-nowrap">${s.sector}</td>
            <td class="px-6 py-4 whitespace-nowrap">$ ${price}</td>
            <td class="px-6 py-4 whitespace-nowrap ${changeClass}">${changeSign}${changePct.toFixed(2)}%</td>
            <td class="px-6 py-4 whitespace-nowrap">
              <span class="px-2 inline-flex text-xs leading-5 font-semibold rounded-full ${statusClass}">
                ${statusText}
              </span>
            </td>
            <td class="px-6 py-4 whitespace-nowrap space-x-2">
              <button onclick="openEditModal('${s.symbol}', ${price})"
                class="text-[var(--link-green)] hover:text-[var(--green-2)] font-medium">Update Price</button>
              <button onclick="openDeleteModal('${s.symbol}')"
                  class="text-red-600 hover:text-red-900 font-medium">Delete</button>
            </td>
          </tr>
        `;
      }).join('');
    }

    async function addNewStock() {
      const symbolEl = document.getElementById('new-symbol');
      const nameEl = document.getElementById('new-name');
      const sectorEl = document.getElementById('new-sector');
      const priceEl = document.getElementById('new-price-init');

      const symbol = (symbolEl.value || '').trim().toUpperCase();
      const name = (nameEl.value || '').trim();
      const sector = (sectorEl.value || '').trim();
      const price = parseFloat(priceEl.value);

      if (!symbol || !name || isNaN(price) || price <= 0) {
        showToast('Please fill symbol, name, and a valid price to add a new stock.', 'error');
        return;
      }

      const data = await secureFetch('/api/admin/stocks', {
        method: 'POST',
        body: JSON.stringify({ symbol, name, sector, price })
      });
      if (data.error) return;

      showToast('Stock added successfully.', 'success');
      symbolEl.value = '';
      nameEl.value = '';
      sectorEl.value = '';
      priceEl.value = '100.00';
      loadStocks();
    }

    function openEditModal(symbol, currentPrice) {
      currentEditingSymbol = symbol;
      document.getElementById('modal-stock-symbol').textContent = symbol;
      document.getElementById('new-price').value = currentPrice;
      openModal('edit-modal');
    }

    async function saveNewPrice() {
      const newPrice = parseFloat(document.getElementById('new-price').value);
      if (!currentEditingSymbol || isNaN(newPrice) || newPrice <= 0) {
        showToast('Enter a valid price.', 'error');
        return;
      }

      const path = `/api/admin/stocks/${encodeURIComponent(currentEditingSymbol)}/price`;
      const data = await secureFetch(path, {
        method: 'PUT',
        body: JSON.stringify({ price: newPrice })
      });
      if (data.error) return;

      showToast('Price updated successfully.', 'success');
      closeModal('edit-modal');
      loadStocks();
      loadOverview();
    }
    
    function openDeleteModal(symbol) {
        currentEditingSymbol = symbol;
        document.getElementById('delete-stock-symbol').textContent = symbol;
        const confirmBtn = document.getElementById('confirm-delete-btn');
        confirmBtn.onclick = () => {
            deleteStock(symbol);
            closeModal('delete-modal');
        };
        openModal('delete-modal');
    }

    async function deleteStock(symbol) {
      const path = `/api/admin/stocks/${encodeURIComponent(symbol)}`;
      const data = await secureFetch(path, { method: 'DELETE' });
      if (data.error) return;
      showToast(data.message || `Stock ${symbol} deleted.`, 'success');
      loadStocks();
      loadOverview();
    }

    // ---- USER MONITORING ----
    async function loadUsers() {
      const body = document.getElementById('user-monitoring-body');
      if (!body) return;
      body.innerHTML = `<tr><td colspan="5" class="px-6 py-4 text-center text-gray-400">Loading...</td></tr>`;

      const data = await secureFetch('/api/admin/users');
      if (data.error) return;
      const users = data.users || [];
      if (users.length === 0) {
        body.innerHTML = `<tr><td colspan="5" class="px-6 py-4 text-center text-gray-400">No users found.</td></tr>`;
        return;
      }

      body.innerHTML = users.map(u => `
        <tr class="hover:bg-gray-50">
          <td class="px-6 py-4 whitespace-nowrap text-sm text-gray-900">${u.userId}</td>
          <td class="px-6 py-4 whitespace-nowrap text-sm text-gray-900">${u.email || '-'}</td>
          <td class="px-6 py-4 whitespace-nowrap text-sm text-gray-500">${u.role}</td>
          <td class="px-6 py-4 whitespace-nowrap text-sm font-medium">₹ ${(Number(u.walletBalance || 0)).toFixed(2)}</td>
          <td class="px-6 py-4 whitespace-nowrap text-sm font-medium space-x-2">
            <button onclick="openBalanceModal('${u.userId}', ${Number(u.walletBalance || 0).toFixed(2)})"
              class="text-blue-600 hover:text-blue-900 font-medium">Edit Balance</button>
            <button onclick="openUserHistoryModal('${u.userId}')"
              class="text-[var(--link-green)] hover:text-[var(--green-2)] font-medium">View History</button>
            <button onclick="openDeleteUserModal('${u.userId}', '${u.role}')"
                class="text-red-600 hover:text-red-900 font-medium">Delete</button>
          </td>
        </tr>
      `).join('');
    }
    
    function openDeleteUserModal(userId, role) {
        if (role === 'admin' && userId === currentAdminId) {
            showToast('Cannot delete your own admin account.', 'error');
            return;
        }
        currentEditingUserId = userId;
        document.getElementById('delete-user-id-span').textContent = userId;
        const confirmBtn = document.getElementById('confirm-delete-user-btn');
        confirmBtn.onclick = () => {
            deleteUser(userId);
            closeModal('delete-user-modal');
        };
        openModal('delete-user-modal');
    }

    async function deleteUser(userId) {
        const path = `/api/admin/users/${encodeURIComponent(userId)}`;
        const data = await secureFetch(path, { method: 'DELETE' });
        if (data.error) return;
        showToast(data.message || `User ${userId} deleted.`, 'success');
        loadUsers();
        loadOverview();
    }
    
    function openBalanceModal(userId, currentBalance) {
        currentEditingUserId = userId;
        document.getElementById('modal-user-id').textContent = userId;
        document.getElementById('modal-current-balance').textContent = `₹ ${currentBalance}`;
        document.getElementById('new-balance').value = currentBalance;
        openModal('balance-modal');
    }
    
    async function saveNewBalance() {
        const newBalance = parseFloat(document.getElementById('new-balance').value);
        if (!currentEditingUserId || isNaN(newBalance)) {
            showToast('Enter a valid balance.', 'error');
            return;
        }
        
        const path = `/api/admin/user/${encodeURIComponent(currentEditingUserId)}/balance`;
        const data = await secureFetch(path, {
            method: 'PUT',
            body: JSON.stringify({ newBalance: newBalance })
        });
        if (data.error) return;

        showToast(data.message || `Balance for ${currentEditingUserId} updated.`, 'success');
        closeModal('balance-modal');
        loadUsers();
        loadOverview(); 
    }
    
    async function openUserHistoryModal(userId) {
        openModal('user-history-details-modal');
        document.getElementById('history-modal-user-id').textContent = userId;

        document.getElementById('user-modal-wallet').textContent = 'Loading...';
        document.getElementById('user-modal-portfolio-value').textContent = 'Loading...';
        document.getElementById('user-modal-realized-pl').textContent = 'Loading...';
        document.getElementById('user-modal-holdings-body').innerHTML = `<tr><td colspan="5" class="px-4 py-3 text-center text-gray-400">Loading holdings...</td></tr>`;
        document.getElementById('user-modal-history-body').innerHTML = `<tr><td colspan="6" class="px-4 py-3 text-center text-gray-400">Loading transactions...</td></tr>`;

        const [walletData, portData, historyData] = await Promise.all([
            secureFetch(`/api/admin/user/${userId}/wallet`),
            secureFetch(`/api/admin/user/${userId}/portfolio`),
            secureFetch(`/api/admin/user/${userId}/history`)
        ]);

        if (!walletData.error) {
            document.getElementById('user-modal-wallet').textContent = `₹ ${Number(walletData.balance || 0).toFixed(2)}`;
        }

        if (!portData.error) {
            const portValue = Number(portData.totals.portfolioValue || 0);
            const unrealPL = Number(portData.totals.unrealizedPL || 0);

            document.getElementById('user-modal-portfolio-value').textContent = `₹ ${portValue.toFixed(2)}`;

            const holdingsBody = document.getElementById('user-modal-holdings-body');
            const holdings = portData.holdings || [];

            if (holdings.length === 0) {
                holdingsBody.innerHTML = `<tr><td colspan="5" class="px-4 py-3 text-center text-gray-400">No holdings.</td></tr>`;
            } else {
                holdingsBody.innerHTML = holdings.map(h => {
                    const hPL = Number(h.unrealizedPL);
                    const plClass = hPL >= 0 ? 'text-green-600' : 'text-red-600';
                    return `
                        <tr>
                            <td class="px-4 py-3 whitespace-nowrap font-semibold">${h.symbol}</td>
                            <td class="px-4 py-3 whitespace-nowrap">${h.quantity}</td>
                            <td class="px-4 py-3 whitespace-nowrap">₹ ${Number(h.avgBuyPrice).toFixed(2)}</td>
                            <td class="px-4 py-3 whitespace-nowrap">₹ ${Number(h.currentValue).toFixed(2)}</td>
                            <td class="px-4 py-3 whitespace-nowrap ${plClass}">${hPL >= 0 ? '+' : '-'}₹ ${Math.abs(hPL).toFixed(2)}</td>
                        </tr>
                    `
                }).join('');
            }
        }

        if (!historyData.error) {
            const realizedPL = Number(historyData.realizedPL || 0);
            const plDisplay = document.getElementById('user-modal-realized-pl');
            const plClass = realizedPL >= 0 ? 'text-green-600' : 'text-red-600';
            plDisplay.textContent = `${realizedPL >= 0 ? '₹ ' : '₹ -'}${Math.abs(realizedPL).toFixed(2)}`;
            plDisplay.className = `text-2xl font-bold mt-1 ${plClass}`;

            const historyBody = document.getElementById('user-modal-history-body');
            const transactions = historyData.history || [];

            if (transactions.length === 0) {
                historyBody.innerHTML = `<tr><td colspan="6" class="px-4 py-3 text-center text-gray-400">No transactions.</td></tr>`;
            } else {
                historyBody.innerHTML = transactions.map(t => `
                    <tr>
                      <td class="px-4 py-3 text-sm text-gray-900">${t.txnId}</td>
                      <td class="px-4 py-3 text-sm text-gray-900">${t.symbol}</td>
                      <td class="px-4 py-3 text-xs font-semibold ${t.side === 'BUY' ? 'text-green-600' : 'text-red-600'}">
                        ${t.side}
                      </td>
                      <td class="px-4 py-3 text-sm">${t.quantity}</td>
                      <td class="px-4 py-3 text-sm">₹ ${Number(t.price).toFixed(2)}</td>
                      <td class="px-4 py-3 text-sm">${new Date(t.traded_at).toLocaleString()}</td>
                    </tr>
                `).join('');
            }
        }
    }


    // ---- TRANSACTIONS ----
    async function loadTransactions() {
      const body = document.getElementById('transaction-reports-body');
      if (!body) return;
      body.innerHTML = `<tr><td colspan="7" class="px-6 py-4 text-center text-gray-400">Loading...</td></tr>`;

      const data = await secureFetch('/api/admin/transactions');
      if (data.error) return;
      const txs = data.transactions || [];
      if (txs.length === 0) {
        body.innerHTML = `<tr><td colspan="7" class="px-6 py-4 text-center text-gray-400">No transactions found.</td></tr>`;
        return;
      }

      body.innerHTML = txs.map(t => `
        <tr class="hover:bg-gray-50">
          <td class="px-6 py-4 whitespace-nowrap text-sm text-gray-900">${t.txnId}</td>
          <td class="px-6 py-4 whitespace-nowrap text-sm text-gray-500">${t.orderId || '-'}</td>
          <td class="px-6 py-4 whitespace-nowrap text-sm text-gray-500">${t.userId || '-'}</td>
          <td class="px-6 py-4 whitespace-nowrap text-sm text-gray-500">${t.symbol}</td>
          <td class="px-6 py-4 whitespace-nowrap text-xs font-semibold ${t.side === 'BUY' ? 'text-green-600' : 'text-red-600'}">
            ${t.side}
          </td>
          <td class="px-6 py-4 whitespace-nowrap text-sm">${t.quantity}</td>
          <td class="px-6 py-4 whitespace-nowrap text-sm">$ ${Number(t.price).toFixed(2)}</td>
        </tr>
      `).join('');
    }

    // ---- STOCK LIVE DATA ----
    let selectedStocks = new Set();

    async function loadStockLiveData() {
      const selector = document.getElementById('stock-selector');
      selector.innerHTML = '<p class="text-gray-400 text-center py-4">Loading US stocks...</p>';

      const data = await secureFetch('/api/admin/stocks/us-list');
      if (data.error) return;

      const stocks = data.stocks || [];
      if (stocks.length === 0) {
        selector.innerHTML = '<p class="text-gray-400 text-center py-4">No stocks available</p>';
        return;
      }

      selector.innerHTML = stocks.map(s => `
        <label class="flex items-center p-2 hover:bg-white rounded cursor-pointer">
          <input type="checkbox" value="${s.symbol}" class="stock-checkbox w-4 h-4 rounded border-gray-300 cursor-pointer"
            onchange="updateStockSelection('${s.symbol}', this.checked)">
          <span class="ml-2 text-sm text-gray-700 flex-1">
            <span class="font-semibold text-[var(--green-1)]">${s.symbol}</span>
            <span class="text-gray-500 ml-2">${s.name}</span>
          </span>
        </label>
      `).join('');
    }

    function updateStockSelection(symbol, isChecked) {
      if (isChecked) {
        selectedStocks.add(symbol);
      } else {
        selectedStocks.delete(symbol);
      }
      updateSelectedCount();
    }

    function updateSelectedCount() {
      const countEl = document.getElementById('selected-count');
      if (selectedStocks.size > 5) {
        countEl.textContent = `Selected: ${selectedStocks.size} stocks (Max: 5) ⚠️`;
        countEl.className = 'text-sm text-red-600 font-semibold';
      } else {
        countEl.textContent = `Selected: ${selectedStocks.size} stocks (Max: 5)`;
        countEl.className = 'text-sm text-gray-600';
      }
    }

    function selectAllStocks() {
      document.querySelectorAll('.stock-checkbox').forEach(cb => {
        cb.checked = true;
        selectedStocks.add(cb.value);
      });
      updateSelectedCount();
    }

    function deselectAllStocks() {
      document.querySelectorAll('.stock-checkbox').forEach(cb => {
        cb.checked = false;
      });
      selectedStocks.clear();
      updateSelectedCount();
    }

    async function fetchLiveData() {
      if (selectedStocks.size === 0) {
        showToast('Please select at least one stock', 'error');
        return;
      }

      if (selectedStocks.size > 5) {
        showToast('AlphaVantage API allows max 5 stocks per request (free tier limit: 5 calls/min). Please select 5 or fewer stocks.', 'error');
        return;
      }

      const resultsDiv = document.getElementById('live-data-results');
      resultsDiv.classList.remove('hidden');
      const body = document.getElementById('live-data-body');
      body.innerHTML = '<tr><td colspan="9" class="px-6 py-4 text-center text-gray-400">Fetching live data from AlphaVantage API...</td></tr>';

      const data = await secureFetch('/api/admin/stocks/live/fetch', {
        method: 'POST',
        body: JSON.stringify({ symbols: Array.from(selectedStocks) })
      });

      if (data.error) {
        let errorMsg = data.error;
        if (data.details && Array.isArray(data.details)) {
          errorMsg += '\n' + data.details.join('\n');
        }
        body.innerHTML = `<tr><td colspan="9" class="px-6 py-4 text-center text-red-600">${errorMsg}</td></tr>`;
        if (data.note) {
          showToast(data.note, 'error');
        }
        return;
      }

      const liveData = data.liveData || [];
      if (liveData.length === 0) {
        body.innerHTML = '<tr><td colspan="9" class="px-6 py-4 text-center text-gray-400">No data available</td></tr>';
        return;
      }

      // Show note if some stocks couldn't be fetched
      if (data.note) {
        showToast(data.note, 'error');
      }

      // Update timestamp
      document.getElementById('fetch-timestamp').textContent = `Fetched at: ${new Date(data.fetchedAt).toLocaleString()}`;

      body.innerHTML = liveData.map(s => {
        const changeClass = s.change >= 0 ? 'text-green-600' : 'text-red-600';
        const changeSign = s.change >= 0 ? '+' : '';

        return `
          <tr class="hover:bg-gray-50">
            <td class="px-6 py-4 whitespace-nowrap font-semibold text-[var(--green-1)]">${s.symbol}</td>
            <td class="px-6 py-4 whitespace-nowrap">$ ${s.price}</td>
            <td class="px-6 py-4 whitespace-nowrap ${changeClass}">${changeSign}$ ${s.change}</td>
            <td class="px-6 py-4 whitespace-nowrap ${changeClass}">${changeSign}${s.changePercent}%</td>
            <td class="px-6 py-4 whitespace-nowrap text-sm text-gray-600">$ ${s.bid}</td>
            <td class="px-6 py-4 whitespace-nowrap text-sm text-gray-600">$ ${s.ask}</td>
            <td class="px-6 py-4 whitespace-nowrap text-sm text-gray-600">${s.volume.toLocaleString()}</td>
            <td class="px-6 py-4 whitespace-nowrap text-sm text-gray-600">$ ${s.high52week}</td>
            <td class="px-6 py-4 whitespace-nowrap text-sm text-gray-600">$ ${s.low52week}</td>
          </tr>
        `;
      }).join('');
    }

    // ---- ADD NEW STOCK FROM ALPHAVANTAGE ----
    async function searchStockSymbol() {
      const symbolInput = document.getElementById('add-stock-symbol-search');
      const symbol = (symbolInput.value || '').trim().toUpperCase();

      if (!symbol) {
        showToast('Please enter a stock symbol', 'error');
        return;
      }

      const searchBtn = document.querySelector('button[onclick="searchStockSymbol()"]');
      searchBtn.disabled = true;
      searchBtn.textContent = 'Searching...';

      const data = await secureFetch(`/api/admin/stocks/search/${encodeURIComponent(symbol)}`);

      searchBtn.disabled = false;
      searchBtn.textContent = 'Search Symbol';

      if (data.error) {
        showToast(`Symbol not found: ${symbol}`, 'error');
        return;
      }

      // Populate the form with stock details
      document.getElementById('add-stock-symbol-final').value = data.symbol;
      document.getElementById('add-stock-name').value = data.symbol; // Will be populated by user
      document.getElementById('add-stock-sector').value = 'Technology'; // Default
      document.getElementById('stock-search-result').innerHTML = `
        <div class="bg-green-50 border border-green-200 rounded p-3 text-sm">
          <p><strong>Found:</strong> ${data.symbol}</p>
          <p><strong>Current Price:</strong> $${data.price}</p>
          <p><strong>Volume:</strong> ${data.volume.toLocaleString()}</p>
        </div>
      `;
      showToast(`Symbol ${symbol} found! Enter company name and click Add.`, 'success');
    }

    async function addNewStockFromAlphaVantage() {
      const symbol = (document.getElementById('add-stock-symbol-final').value || '').trim().toUpperCase();
      const name = (document.getElementById('add-stock-name').value || '').trim();
      const sector = (document.getElementById('add-stock-sector').value || '').trim();

      if (!symbol || !name) {
        showToast('Please enter symbol and company name', 'error');
        return;
      }

      const addBtn = document.querySelector('button[onclick="addNewStockFromAlphaVantage()"]');
      addBtn.disabled = true;
      addBtn.textContent = 'Adding...';

      const data = await secureFetch('/api/admin/stocks/add-from-alphavantage', {
        method: 'POST',
        body: JSON.stringify({ symbol, name, sector })
      });

      addBtn.disabled = false;
      addBtn.textContent = 'Add Stock';

      if (data.error) return;

      showToast(`Stock ${symbol} added successfully at $${data.stock.price}`, 'success');
      
      // Reset form
      document.getElementById('add-stock-symbol-search').value = '';
      document.getElementById('add-stock-symbol-final').value = '';
      document.getElementById('add-stock-name').value = '';
      document.getElementById('add-stock-sector').value = 'Technology';
      document.getElementById('stock-search-result').innerHTML = '';
      
      // Reload stocks
      loadStockLiveData();
      loadStocks();
    }

    // ---- LOGOUT ----
    function handleLogout() {
      localStorage.removeItem('token');
      localStorage.removeItem('userId');
      localStorage.removeItem('role');
      window.location.href = 'login.html';
    }

    // ---- INIT ----
    document.addEventListener('DOMContentLoaded', () => {
      requireAdminOrRedirect();
      setupNavigation();
      loadOverview();
    });