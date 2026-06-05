require('dotenv').config();

console.log(
  `DBG: DB_HOST=${process.env.DB_HOST}, DB_NAME=${process.env.DB_NAME}, DB_USER=${process.env.DB_USER}, DB_PASSWORD=${process.env.DB_PASSWORD ? "***set***" : "***empty***"}`
);

const express = require('express');
const mysql = require('mysql2/promise');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const cors = require('cors');
const https = require('https');
const cron = require('node-cron');
const YahooFinance = require('yahoo-finance2').default;
const yahooFinance = new YahooFinance();


const app = express();
app.use(express.json());

// --------- CORS (allow VS Code Live Server etc.) ----------
const allowedOrigins = [
  'http://127.0.0.1:5500',
  'http://localhost:5500',
  'http://localhost:3000',
  'http://localhost:5000'
];

app.use(
  cors({
    origin(origin, callback) {
      if (!origin) return callback(null, true); 
      if (allowedOrigins.includes(origin)) return callback(null, true);
      return callback(null, true); 
    },
    credentials: true
  })
);

app.use((req, res, next) => {
  console.log(
    `[${new Date().toISOString()}] ${req.method} ${req.url}`,
    'body:',
    req.body
  );
  next();
});

// --------- MySQL pool ----------
const pool = mysql.createPool({
  host: process.env.DB_HOST || 'localhost',
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'stratagem',
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0
});

const JWT_SECRET = process.env.JWT_SECRET || 'dev_secret';
const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '1d';

// ---------- Helper: find user by userId ----------
async function findUserByUserId(userId) {
  const [rows] = await pool.query(
    'SELECT * FROM users WHERE user_id = ?',
    [userId]
  );
  return rows[0];
}

async function getUserIdByString(userIdString) {
  const [rows] = await pool.query(
    'SELECT id FROM users WHERE user_id = ?',
    [userIdString]
  );
  return rows[0] ? rows[0].id : null;
}

// ---------- Auth middleware ----------
async function authRequired(req, res, next) {
  try {
    const auth = req.headers.authorization;
    if (!auth || !auth.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Missing or invalid Authorization header' });
    }
    const token = auth.split(' ')[1];
    const payload = jwt.verify(token, JWT_SECRET);
    req.user = payload;
    next();
  } catch (err) {
    console.error('authRequired error:', err.message);
    res.status(401).json({ error: 'Invalid or expired token' });
  }
}

function adminRequired(req, res, next) {
  authRequired(req, res, () => {
    if (req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Admin access required' });
    }
    next();
  });
}

// =============== AUTH ROUTES =======================

// --------- Register ----------
app.post('/api/register', async (req, res) => {
  try {
    const { userId, password, role = 'user', email = null } = req.body;
    if (!userId || !password) {
      return res.status(400).json({ error: 'Missing userId or password' });
    }

    const existing = await findUserByUserId(userId);
    if (existing) {
      return res.status(400).json({ error: 'User already exists' });
    }

    const salt = await bcrypt.genSalt(10);
    const password_hash = await bcrypt.hash(password, salt);

    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const [result] = await conn.query(
        'INSERT INTO users (user_id, password_hash, role, email) VALUES (?, ?, ?, ?)',
        [userId, password_hash, role, email]
      );

      const newUserId = result.insertId;
      await conn.commit();
      conn.release();

      res.json({ message: 'Registered', id: newUserId, userId });
    } catch (txErr) {
      await conn.rollback();
      conn.release();
      console.error('Register transaction error:', txErr);
      res.status(500).json({ error: 'Server error during register' });
    }
  } catch (err) {
    console.error('Register error:', err);
    res.status(500).json({ error: 'Server error during register' });
  }
});

// --------- Login ----------
app.post('/api/login', async (req, res) => {
  try {
    const { userId, password } = req.body;
    if (!userId || !password) {
      return res.status(400).json({ error: 'Missing userId or password' });
    }
    const user = await findUserByUserId(userId);
    if (!user) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }
    const match = await bcrypt.compare(password, user.password_hash);
    if (!match) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }
    
    const token = jwt.sign(
      { sub: user.id, userId: user.user_id, role: user.role },
      JWT_SECRET,
      { expiresIn: JWT_EXPIRES_IN }
    );

    res.json({
      token,
      user: { id: user.id, userId: user.user_id, role: user.role }
    });
  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ error: 'Server error during login' });
  }
});

// =============== ADMIN ROUTES ======================

// ---- Overview card data ----
app.get('/api/admin/overview', adminRequired, async (req, res) => {
  try {
    const [[investors]] = await pool.query(
      "SELECT COUNT(*) AS totalInvestors FROM users WHERE role = 'user'"
    );
    const [[companies]] = await pool.query(
      "SELECT COUNT(*) AS totalCompanies FROM companies WHERE is_active = 1"
    );
    const [[pendingOrders]] = await pool.query(
      "SELECT COUNT(*) AS pendingOrders FROM orders WHERE status = 'PENDING'"
    );
    const [[valueTraded]] = await pool.query(
      "SELECT COALESCE(SUM(quantity * price), 0) AS totalValueTraded FROM transactions"
    );

    res.json({
      totalInvestors: investors.totalInvestors,
      totalCompanies: companies.totalCompanies,
      pendingOrders: pendingOrders.pendingOrders,
      totalValueTraded: valueTraded.totalValueTraded
    });
  } catch (err) {
    console.error('GET /api/admin/overview error:', err);
    res.status(500).json({ error: 'Server error fetching overview' });
  }
});

// ---- Top traded stocks (by volume) ----
app.get('/api/admin/top-stocks', adminRequired, async (req, res) => {
  try {
    const [rows] = await pool.query(
      `SELECT
         c.symbol,
         c.name AS name,
         c.sector,
         SUM(t.quantity) AS volume
       FROM transactions t
       JOIN companies c ON c.id = t.company_id
       GROUP BY c.id, c.symbol, c.name, c.sector
       ORDER BY volume DESC
       LIMIT 5`
    );
    res.json({ stocks: rows });
  } catch (err) {
    console.error('GET /api/admin/top-stocks error:', err);
    res.status(500).json({ error: 'Server error fetching top stocks' });
  }
});

// ---- Top investors by realized P&L ----
app.get('/api/admin/top-investors', adminRequired, async (req, res) => {
  try {
    const [rows] = await pool.query(
      `SELECT
         u.user_id AS userId,
         COALESCE(
           SUM(
             CASE
               WHEN t.side = 'SELL' THEN t.quantity * t.price
               WHEN t.side = 'BUY' THEN -t.quantity * t.price
               ELSE 0
             END
           ), 0
         ) AS realizedPL
       FROM transactions t
       JOIN users u ON u.id = t.user_id
       GROUP BY u.id, u.user_id
       ORDER BY realizedPL DESC
       LIMIT 3`
    );
    res.json({ investors: rows });
  } catch (err) {
    console.error('GET /api/admin/top-investors error:', err);
    res.status(500).json({ error: 'Server error fetching top investors' });
  }
});

// ---- list all companies/stocks ----
app.get('/api/admin/stocks', adminRequired, async (req, res) => {
  try {
    const [rows] = await pool.query(
      `SELECT
         id,
         symbol,
         name AS name,
         sector,
         current_price AS price,
         previous_close,
         is_active
       FROM companies
       ORDER BY symbol`
    );
    
    const stocksWithChange = rows.map(stock => {
      const price = Number(stock.price);
      const prevClose = Number(stock.previous_close);
      let changePct = 0;
      if (prevClose > 0) {
        changePct = ((price - prevClose) / prevClose) * 100;
      }
      return {
        ...stock,
        price: price.toFixed(2),
        previous_close: prevClose.toFixed(2),
        changePct: changePct.toFixed(2)
      };
    });

    res.json({ stocks: stocksWithChange });
  } catch (err) {
    console.error('GET /api/admin/stocks error:', err);
    res.status(500).json({ error: 'Server error fetching stocks' });
  }
});

// ---- add new stock ----
app.post('/api/admin/stocks', adminRequired, async (req, res) => {
  try {
    const { symbol, name, sector, price } = req.body;
    const initialPrice = price || 100.00; 

    if (!symbol || !name) {
      return res
        .status(400)
        .json({ error: 'symbol, name, and price are required' });
    }

    const [result] = await pool.query(
      `INSERT INTO companies (symbol, name, sector, current_price, previous_close, is_active)
       VALUES (?, ?, ?, ?, ?, 1)`,
      [symbol.toUpperCase(), name, sector || null, initialPrice, initialPrice]
    );

    res.json({ message: 'Stock created', id: result.insertId });
  } catch (err) {
    console.error('POST /api/admin/stocks error:', err);
    res.status(500).json({ error: 'Server error creating stock' });
  }
});

// ---- update price of stock by symbol ----
app.put('/api/admin/stocks/:symbol/price', adminRequired, async (req, res) => {
  try {
    const { symbol } = req.params;
    const { price } = req.body;

    if (!price || price <= 0) {
      return res.status(400).json({ error: 'Valid price is required' });
    }

    const [[currentStock]] = await pool.query(
      'SELECT current_price FROM companies WHERE symbol = ?',
      [symbol.toUpperCase()]
    );

    if (!currentStock) {
      return res.status(404).json({ error: 'Stock not found' });
    }
    
    const oldPrice = currentStock.current_price;
    
    const [result] = await pool.query(
      'UPDATE companies SET current_price = ?, previous_close = ? WHERE symbol = ?',
      [price, oldPrice, symbol.toUpperCase()]
    );
    
    if (result.affectedRows === 0) {
      return res.status(404).json({ error: 'Stock not found' });
    }

    res.json({ message: 'Price updated' });
  } catch (err) {
    console.error('PUT /api/admin/stocks/:symbol/price error:', err);
    res.status(500).json({ error: 'Server error updating price' });
  }
});

// ---- DELETE a stock ----
app.delete('/api/admin/stocks/:symbol', adminRequired, async (req, res) => {
  try {
    const { symbol } = req.params;
    
    const [[company]] = await pool.query(
      'SELECT id FROM companies WHERE symbol = ?',
      [symbol.toUpperCase()]
    );
    
    if (!company) {
      return res.status(404).json({ error: 'Stock not found' });
    }
    const [result] = await pool.query(
      'DELETE FROM companies WHERE id = ?',
      [company.id]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({ error: 'Stock not found (delete failed)' });
    }

    res.json({ message: `Stock ${symbol} and all related records permanently deleted.` });
  } catch (err) {
    console.error('DELETE /api/admin/stocks/:symbol error:', err);
    res.status(500).json({ error: 'Server error deleting stock (check database logs for FK issues)' });
  }
});

// ADMIN DELETE USER 
app.delete('/api/admin/users/:userId', adminRequired, async (req, res) => {
  try {
    const { userId } = req.params;
    
    const user = await findUserByUserId(userId);

    if (!user) {
        return res.status(404).json({ error: 'User not found' });
    }

    if (user.id === req.user.sub) {
        return res.status(403).json({ error: 'You cannot delete your own admin account.' });
    }

    const [result] = await pool.query(
        'DELETE FROM users WHERE id = ?',
        [user.id]
    );

    if (result.affectedRows === 0) {
        return res.status(404).json({ error: 'User not found (delete failed)' });
    }

    res.json({ message: `User ${userId} and all related data successfully deleted.` });
  } catch (err) {
    console.error('DELETE /api/admin/users/:userId error:', err);
    res.status(500).json({ error: 'Server error deleting user. Check DB constraints.' });
  }
});


// ---- users list for User Monitoring ----
app.get('/api/admin/users', adminRequired, async (req, res) => {
  try {
    const [rows] = await pool.query(
      `SELECT
         u.id,
         u.user_id AS userId,
         u.email,
         u.role,
         COALESCE(w.balance, 0) AS walletBalance
       FROM users u
       LEFT JOIN wallets w ON w.user_id = u.id
       ORDER BY u.id`
    );
    res.json({ users: rows });
  } catch (err) {
    console.error('GET /api/admin/users error:', err);
    res.status(500).json({ error: 'Server error fetching users' });
  }
});

// ---- ADMIN: Update user wallet balance ----
app.put('/api/admin/user/:userId/balance', adminRequired, async (req, res) => {
  try {
    const { userId } = req.params;
    const { newBalance } = req.body;

    if (newBalance === undefined || isNaN(parseFloat(newBalance))) {
      return res.status(400).json({ error: 'Valid newBalance is required' });
    }
    
    const user = await findUserByUserId(userId);
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    const [result] = await pool.query(
      'UPDATE wallets SET balance = ? WHERE user_id = ?',
      [parseFloat(newBalance), user.id]
    );
    
    if (result.affectedRows === 0) {
      return res.status(404).json({ error: 'Wallet not found for user' });
    }

    res.json({ message: `Balance for ${userId} updated to ${parseFloat(newBalance).toFixed(2)}` });
  } catch (err) {
    console.error('PUT /api/admin/user/:userId/balance error:', err);
    res.status(500).json({ error: 'Server error updating user balance' });
  }
});

// ---- ADMIN: Get specific user's wallet balance ----
app.get('/api/admin/user/:userId/wallet', adminRequired, async (req, res) => {
  try {
    const { userId } = req.params;
    const userDbId = await getUserIdByString(userId);
    if (!userDbId) {
      return res.status(404).json({ error: 'User not found' });
    }
    const [[row]] = await pool.query(
      'SELECT COALESCE(balance, 0) AS balance FROM wallets WHERE user_id = ?',
      [userDbId]
    );
    res.json({ balance: row ? row.balance : 0 });
  } catch (err) {
    console.error('GET /api/admin/user/:userId/wallet error:', err);
    res.status(500).json({ error: 'Server error fetching user wallet' });
  }
});

// ---- ADMIN: Get specific user's portfolio (holdings + totals) ----
app.get('/api/admin/user/:userId/portfolio', adminRequired, async (req, res) => {
  try {
    const { userId } = req.params;
    const userDbId = await getUserIdByString(userId);
    if (!userDbId) {
      return res.status(404).json({ error: 'User not found' });
    }

    const [rows] = await pool.query(
      `SELECT
         h.id,
         c.symbol,
         h.quantity,
         h.avg_buy_price AS avgBuyPrice,
         c.current_price AS currentPrice,
         (h.quantity * c.current_price) AS currentValue,
         (h.quantity * (c.current_price - h.avg_buy_price)) AS unrealizedPL
       FROM holdings h
       JOIN companies c ON c.id = h.company_id
       WHERE h.user_id = ?`,
      [userDbId]
    );

    let totalPortfolioValue = 0;
    let totalUnrealizedPL = 0;
    rows.forEach(r => {
      totalPortfolioValue += Number(r.currentValue);
      totalUnrealizedPL += Number(r.unrealizedPL);
    });

    res.json({
      holdings: rows,
      totals: {
        portfolioValue: totalPortfolioValue,
        unrealizedPL: totalUnrealizedPL
      }
    });
  } catch (err) {
    console.error('GET /api/admin/user/:userId/portfolio error:', err);
    res.status(500).json({ error: 'Server error fetching user portfolio' });
  }
});

// ---- ADMIN: Get specific user's history & realized P&L ----
app.get('/api/admin/user/:userId/history', adminRequired, async (req, res) => {
  try {
    const { userId } = req.params;
    const userDbId = await getUserIdByString(userId);
    if (!userDbId) {
      return res.status(404).json({ error: 'User not found' });
    }

    const [[plRow]] = await pool.query(
      `SELECT
         COALESCE(
           SUM(
             CASE
               WHEN side = 'SELL' THEN quantity * price
               WHEN side = 'BUY' THEN -quantity * price
               ELSE 0
             END
           ), 0
         ) AS realizedPL
       FROM transactions
       WHERE user_id = ?`,
      [userDbId]
    );

    const [rows] = await pool.query(
      `SELECT
         t.id AS txnId,
         t.order_id AS orderId,
         c.symbol,
         t.side,
         t.quantity,
         t.price,
         t.txn_time AS traded_at,
         o.status
       FROM transactions t
       JOIN companies c ON c.id = t.company_id
       JOIN orders o ON o.id = t.order_id
       WHERE t.user_id = ?
       ORDER BY t.txn_time DESC
       LIMIT 200`,
      [userDbId]
    );

    res.json({
      realizedPL: plRow.realizedPL,
      history: rows
    });
  } catch (err) {
    console.error('GET /api/admin/user/:userId/history error:', err);
    res.status(500).json({ error: 'Server error fetching user history' });
  }
});

// ---- recent transactions for Transaction Reports module ----
app.get('/api/admin/transactions', adminRequired, async (req, res) => {
  try {
    const [rows] = await pool.query(
      `SELECT
         t.id AS txnId,
         t.order_id AS orderId,
         u.user_id AS userId,
         c.symbol,
         t.side,
         t.quantity,
         t.price,
         t.txn_time AS traded_at
       FROM transactions t
       JOIN users u ON u.id = t.user_id
       JOIN companies c ON c.id = t.company_id
       ORDER BY t.txn_time DESC
       LIMIT 100`
    );
    res.json({ transactions: rows });
  } catch (err) {
    console.error('GET /api/admin/transactions error:', err);
    res.status(500).json({ error: 'Server error fetching transactions' });
  }
});

// ============= INVESTOR ROUTES =====================

// ---- Wallet balance ----
app.get('/api/investor/wallet', authRequired, async (req, res) => {
  try {
    const userDbId = req.user.sub;
    const [[row]] = await pool.query(
      'SELECT COALESCE(balance, 0) AS balance FROM wallets WHERE user_id = ?',
      [userDbId]
    );
    res.json({ balance: row ? row.balance : 0 });
  } catch (err) {
    console.error('GET /api/investor/wallet error:', err);
    res.status(500).json({ error: 'Server error fetching wallet' });
  }
});

// ---- Portfolio (holdings + totals) ----
app.get('/api/investor/portfolio', authRequired, async (req, res) => {
  try {
    const userDbId = req.user.sub;

    const [rows] = await pool.query(
      `SELECT
         h.id,
         c.symbol,
         h.quantity,
         h.avg_buy_price AS avgBuyPrice,
         c.current_price AS currentPrice,
         (h.quantity * c.current_price) AS currentValue,
         (h.quantity * (c.current_price - h.avg_buy_price)) AS unrealizedPL
       FROM holdings h
       JOIN companies c ON c.id = h.company_id
       WHERE h.user_id = ?`,
      [userDbId]
    );

    let totalPortfolioValue = 0;
    let totalUnrealizedPL = 0;
    rows.forEach(r => {
      totalPortfolioValue += Number(r.currentValue);
      totalUnrealizedPL += Number(r.unrealizedPL);
    });

    res.json({
      holdings: rows,
      totals: {
        portfolioValue: totalPortfolioValue,
        unrealizedPL: totalUnrealizedPL
      }
    });
  } catch (err) {
    console.error('GET /api/investor/portfolio error:', err);
    res.status(500).json({ error: 'Server error fetching portfolio' });
  }
});

// ---- History & realized P&L ----
app.get('/api/investor/history', authRequired, async (req, res) => {
  try {
    const userDbId = req.user.sub;

    const [[plRow]] = await pool.query(
      `SELECT
         COALESCE(
           SUM(
             CASE
               WHEN side = 'SELL' THEN quantity * price
               WHEN side = 'BUY' THEN -quantity * price
               ELSE 0
             END
           ), 0
         ) AS realizedPL
       FROM transactions
       WHERE user_id = ?`,
      [userDbId]
    );

    const [rows] = await pool.query(
      `SELECT
         t.id AS txnId,
         t.order_id AS orderId,
         c.symbol,
         t.side,
         t.quantity,
         t.price,
         t.txn_time AS traded_at,
         o.status
       FROM transactions t
       JOIN companies c ON c.id = t.company_id
       JOIN orders o ON o.id = t.order_id
       WHERE t.user_id = ?
       ORDER BY t.txn_time DESC
       LIMIT 200`,
      [userDbId]
    );

    res.json({
      realizedPL: plRow.realizedPL,
      history: rows
    });
  } catch (err) {
    console.error('GET /api/investor/history error:', err);
    res.status(500).json({ error: 'Server error fetching history' });
  }
});

// ---- Explore market: list all active stocks ----
app.get('/api/investor/market', authRequired, async (req, res) => {
  try {
    const [rows] = await pool.query(
      `SELECT
         symbol,
         name AS name,
         sector,
         current_price AS price,
         previous_close
       FROM companies
       WHERE is_active = 1
       ORDER BY symbol`
    );

    const stocksWithChange = rows.map(stock => {
      const price = Number(stock.price);
      const prevClose = Number(stock.previous_close);
      let changePct = 0;
      if (prevClose > 0) {
        changePct = ((price - prevClose) / prevClose) * 100;
      }
      return {
        ...stock,
        price: price.toFixed(2),
        changePct: changePct.toFixed(2)
      };
    });

    res.json({ stocks: stocksWithChange });
  } catch (err) {
    console.error('GET /api/investor/market error:', err);
    res.status(500).json({ error: 'Server error fetching market data' });
  }
});

// ---- stock details for a symbol ----
app.get('/api/investor/stock/details', authRequired, async (req, res) => {
  try {
    const symbol = (req.query.symbol || '').toUpperCase();
    if (!symbol) {
      return res.status(400).json({ error: 'symbol query param is required' });
    }

    const [rows] = await pool.query(
      `SELECT
         id,
         symbol,
         name AS name,
         sector,
         current_price AS currentPrice
       FROM companies
       WHERE symbol = ? AND is_active = 1`,
      [symbol]
    );

    if (rows.length === 0) {
      return res.status(404).json({ error: 'Stock not found' });
    }

    res.json({ company: rows[0] });
  } catch (err) {
    console.error('GET /api/investor/stock/details error:', err);
    res.status(500).json({ error: 'Server error fetching stock details' });
  }
});

// ---- place order ----
app.post('/api/investor/order/place', authRequired, async (req, res) => {
  try {
    const userDbId = req.user.sub; 
    const { symbol, quantity, type } = req.body;

    if (!symbol || !quantity || !type) {
      return res.status(400).json({ error: 'symbol, quantity, and type are required' });
    }

    const side = type.toUpperCase() === 'SELL' ? 'SELL' : 'BUY';

    await pool.query('CALL sp_place_order(?, ?, ?, ?)', [userDbId, symbol.toUpperCase(), side, quantity]);

    res.json({ message: 'Order placed successfully' });
  } catch (err) {
    console.error('POST /api/investor/order/place error:', err);
    const errorMsg = err.sqlMessage || 'Server error placing order';
    res.status(500).json({ error: errorMsg });
  }
});

// =============== ADMIN LIVE DATA ROUTES ==============

const FINNHUB_API_KEY = process.env.FINNHUB_API_KEY;
const FINNHUB_BASE_URL = 'https://finnhub.io/api/v1';

// Cache to store API responses and respect rate limits (5 calls per minute)
const apiCache = {};
const CACHE_DURATION = 60000; // 1 minute in milliseconds
let lastApiCallTime = 0;
const API_CALL_DELAY = 250; // Minimal delay between calls to respect rate limits

// Popular US stocks for quick access
const POPULAR_US_STOCKS = [
  { symbol: 'AAPL', name: 'Apple Inc.' },
  { symbol: 'MSFT', name: 'Microsoft Corporation' },
  { symbol: 'GOOGL', name: 'Alphabet Inc.' },
  { symbol: 'AMZN', name: 'Amazon.com Inc.' },
  { symbol: 'TSLA', name: 'Tesla Inc.' },
  { symbol: 'META', name: 'Meta Platforms Inc.' },
  { symbol: 'NVDA', name: 'NVIDIA Corporation' },
  { symbol: 'JPM', name: 'JPMorgan Chase & Co.' },
  { symbol: 'V', name: 'Visa Inc.' },
  { symbol: 'JNJ', name: 'Johnson & Johnson' },
  { symbol: 'WMT', name: 'Walmart Inc.' },
  { symbol: 'PG', name: 'Procter & Gamble Co.' },
  { symbol: 'MA', name: 'Mastercard Incorporated' },
  { symbol: 'DIS', name: 'The Walt Disney Company' },
  { symbol: 'NFLX', name: 'Netflix Inc.' },
  { symbol: 'INTC', name: 'Intel Corporation' },
  { symbol: 'AMD', name: 'Advanced Micro Devices' },
  { symbol: 'CSCO', name: 'Cisco Systems Inc.' },
  { symbol: 'IBM', name: 'International Business Machines' },
  { symbol: 'ORCL', name: 'Oracle Corporation' }
];

// Helper function to fetch data from AlphaVantage API
function fetchFinnhubData(symbol) {
  return new Promise((resolve, reject) => {
    const url =
      `${FINNHUB_BASE_URL}/quote?symbol=${symbol}&token=${FINNHUB_API_KEY}`;

    https.get(url, (res) => {
      let data = '';

      res.on('data', chunk => data += chunk);

      res.on('end', () => {
        try {
          const parsed = JSON.parse(data);

          // Finnhub returns empty object for invalid symbols
          if (!parsed || Object.keys(parsed).length === 0) {
            return reject(new Error('Invalid symbol'));
          }

          resolve(parsed);
        } catch (err) {
          reject(err);
        }
      });
    }).on('error', reject);
  });
}

// Helper to convert AlphaVantage data to our format
function transformFinnhubQuote(symbol, data) {
  if (!data || !data.c) {
    return null;
  }

  const price = parseFloat(data.c);
  const previousClose = parseFloat(data.pc);

  const change = price - previousClose;
  const changePercent = (change / previousClose) * 100;

  return {
    symbol,

    price: parseFloat(price.toFixed(2)),

    bid: price,
    ask: price,

    volume: data.v || 0,

    high52week: parseFloat((data.h || price).toFixed(2)),
    low52week: parseFloat((data.l || price).toFixed(2)),

    timestamp: new Date().toISOString(),

    change: parseFloat(change.toFixed(2)),
    changePercent: parseFloat(changePercent.toFixed(2)),

    previousClose: parseFloat(previousClose.toFixed(2))
  };
}

// Helper function to generate realistic mock historical data
function generateMockCandleData(symbol, currentPrice, days = 30) {
  const data = {
    t: [],
    c: [],
    o: [],
    h: [],
    l: [],
    v: []
  };

  const now = Math.floor(Date.now() / 1000);
  let price = currentPrice * 0.95; // Start 5% lower

  for (let i = days; i > 0; i--) {
    const timestamp = now - (i * 24 * 60 * 60);
    
    // Generate realistic price variations (±2% daily)
    const variation = (Math.random() - 0.5) * 0.04 * price;
    const openPrice = price;
    const closePrice = openPrice + variation;
    const highPrice = Math.max(openPrice, closePrice) * (1 + Math.random() * 0.01);
    const lowPrice = Math.min(openPrice, closePrice) * (1 - Math.random() * 0.01);
    const volume = Math.floor(Math.random() * 50000000 + 10000000); // 10M-60M shares

    data.t.push(timestamp);
    data.o.push(parseFloat(openPrice.toFixed(2)));
    data.c.push(parseFloat(closePrice.toFixed(2)));
    data.h.push(parseFloat(highPrice.toFixed(2)));
    data.l.push(parseFloat(lowPrice.toFixed(2)));
    data.v.push(volume);

    price = closePrice;
  }

  return data;
}

// Helper function to fetch historical candle data (intraday or daily) from Finnhub
// Falls back to generated data if API fails
function fetchFinnhubCandles(symbol, resolution = 'D', from, to) {
  return new Promise((resolve, reject) => {
    if (!FINNHUB_API_KEY) {
      return reject(new Error('FINNHUB_API_KEY is not configured'));
    }

    const url = `${FINNHUB_BASE_URL}/candle?symbol=${symbol}&resolution=${resolution}&from=${from}&to=${to}&token=${FINNHUB_API_KEY}`;

    https.get(url, (res) => {
      let data = '';

      res.on('data', chunk => data += chunk);

      res.on('end', () => {
        try {
          // Check if response is HTML (error page) instead of JSON
          if (data.trim().startsWith('<')) {
            console.warn(`Finnhub candle API error for ${symbol}, using fallback mock data`);
            return reject(new Error('API_FALLBACK_REQUIRED'));
          }

          const parsed = JSON.parse(data);

          if (!parsed || !parsed.c || parsed.c.length === 0) {
            console.warn(`No candle data found for ${symbol}, using fallback mock data`);
            return reject(new Error('API_FALLBACK_REQUIRED'));
          }

          resolve(parsed);
        } catch (err) {
          console.warn(`Error parsing Finnhub response for ${symbol}, using fallback mock data`);
          reject(new Error('API_FALLBACK_REQUIRED'));
        }
      });
    }).on('error', (err) => {
      console.warn(`Finnhub API request failed for ${symbol}, using fallback mock data`);
      reject(new Error('API_FALLBACK_REQUIRED'));
    });
  });
}

// Function to update all stocks with live data from AlphaVantage
async function updateAllStocksWithLiveData() {
  try {
    console.log('Starting periodic stock update...');
    
    // Get all active stocks from database
    const [stocks] = await pool.query(
      'SELECT symbol, current_price FROM companies WHERE is_active = 1'
    );
    
    console.log(`Found ${stocks.length} active stocks to update`);
    
    for (const stock of stocks) {
      try {
        // Respect API rate limits (250ms delay between calls)
        const now = Date.now();
        const timeSinceLastCall = now - lastApiCallTime;
        if (timeSinceLastCall < API_CALL_DELAY) {
          await new Promise(resolve => setTimeout(resolve, API_CALL_DELAY - timeSinceLastCall));
        }
        lastApiCallTime = Date.now();
        
        const quoteData = await fetchFinnhubData(stock.symbol);
        const transformed = transformFinnhubQuote(stock.symbol, quoteData);
        
        if (transformed) {
          // Update the database with new prices
          await pool.query(
            'UPDATE companies SET current_price = ?, previous_close = ? WHERE symbol = ?',
            [transformed.price, transformed.previousClose, stock.symbol]
          );
          console.log(`Updated ${stock.symbol}: $${transformed.price} (prev: $${transformed.previousClose})`);
        } else {
          console.log(`No valid data for ${stock.symbol}, skipping update`);
        }
      } catch (err) {
        console.error(`Error updating ${stock.symbol}:`, err.message);
        // Continue with next stock
      }
    }
    
    console.log('Periodic stock update completed');
  } catch (err) {
    console.error('Error in updateAllStocksWithLiveData:', err);
  }
}

// ---- Get popular US stocks or search in database ----
app.get('/api/admin/stocks/us-list', adminRequired, async (req, res) => {
  try {
    const [dbStocks] = await pool.query(
      'SELECT symbol, name FROM companies WHERE is_active = 1 ORDER BY symbol'
    );

    // Merge popular stocks with database stocks
    const stockMap = new Map();
    
    // Add popular US stocks first
    POPULAR_US_STOCKS.forEach(stock => {
      stockMap.set(stock.symbol, { symbol: stock.symbol, name: stock.name, source: 'popular' });
    });

    // Add/override with database stocks
    dbStocks.forEach(stock => {
      stockMap.set(stock.symbol, { symbol: stock.symbol, name: stock.name, source: 'database' });
    });

    const stocks = Array.from(stockMap.values()).sort((a, b) => a.symbol.localeCompare(b.symbol));
    res.json({ stocks });
  } catch (err) {
    console.error('GET /api/admin/stocks/us-list error:', err);
    res.status(500).json({ error: 'Server error fetching stocks list' });
  }
});

// ---- Search and validate US stock symbol ----
app.get('/api/admin/stocks/search/:symbol', adminRequired, async (req, res) => {
  try {
    const { symbol } = req.params;
    const searchSymbol = symbol.toUpperCase().trim();

    if (!searchSymbol || searchSymbol.length === 0) {
      return res.status(400).json({ error: 'Symbol is required' });
    }

    // Rate limiting
    const timeSinceLastCall = Date.now() - lastApiCallTime;
    if (timeSinceLastCall < API_CALL_DELAY) {
      await new Promise(resolve => setTimeout(resolve, API_CALL_DELAY - timeSinceLastCall));
    }

    lastApiCallTime = Date.now();
    const quoteData = await fetchFinnhubData(searchSymbol);

    const transformed = transformFinnhubQuote(searchSymbol, quoteData);

    if (!transformed) {
      return res.status(404).json({ error: 'Symbol not found or invalid' });
    }

    res.json({
      symbol: transformed.symbol,
      price: transformed.price,
      previousClose: transformed.previousClose,
      bid: transformed.bid,
      ask: transformed.ask,
      volume: transformed.volume,
      timestamp: transformed.timestamp
    });
  } catch (err) {
    console.error('GET /api/admin/stocks/search/:symbol error:', err);
    res.status(500).json({ error: 'Error searching stock symbol' });
  }
});

// ---- Add new US stock to database from AlphaVantage ----
app.post('/api/admin/stocks/add-from-alphavantage', adminRequired, async (req, res) => {
  try {
    const { symbol, name, sector } = req.body;

    if (!symbol) {
      return res.status(400).json({ error: 'Symbol is required' });
    }

    const upperSymbol = symbol.toUpperCase().trim();

    // Check if stock already exists
    const [[existing]] = await pool.query(
      'SELECT id FROM companies WHERE symbol = ?',
      [upperSymbol]
    );

    if (existing) {
      return res.status(400).json({ error: `Stock ${upperSymbol} already exists in database` });
    }

    // Rate limiting
    const timeSinceLastCall = Date.now() - lastApiCallTime;
    if (timeSinceLastCall < API_CALL_DELAY) {
      await new Promise(resolve => setTimeout(resolve, API_CALL_DELAY - timeSinceLastCall));
    }

    lastApiCallTime = Date.now();
    const quoteData = await fetchFinnhubData(upperSymbol);

    const transformed = transformFinnhubQuote(upperSymbol, quoteData);

    if (!transformed) {
      return res.status(404).json({ error: 'Symbol not found on FinnHub API' });
    }

    // Insert new stock
    const [result] = await pool.query(
      `INSERT INTO companies (symbol, name, sector, current_price, previous_close, is_active)
       VALUES (?, ?, ?, ?, ?, 1)`,
      [upperSymbol, name || upperSymbol, sector || 'Technology', transformed.price, transformed.previousClose]
    );

    res.json({
      message: 'Stock added successfully',
      id: result.insertId,
      stock: {
        symbol: upperSymbol,
        name: name || upperSymbol,
        sector: sector || 'Technology',
        price: transformed.price
      }
    });
  } catch (err) {
    console.error('POST /api/admin/stocks/add-from-alphavantage error:', err);
    res.status(500).json({ error: 'Server error adding stock', details: err.message });
  }
});

// ---- Fetch live data for selected stocks ----
app.post('/api/admin/stocks/live/fetch', adminRequired, async (req, res) => {
  try {
    const { symbols } = req.body;

    if (!symbols || !Array.isArray(symbols) || symbols.length === 0) {
      return res.status(400).json({ error: 'symbols array is required' });
    }

    // Limit to 5 stocks per request to respect API rate limits
    const limitedSymbols = symbols.slice(0, 5);
    const liveData = [];
    const errors = [];

    // Fetch data for each symbol with rate limiting
    for (const symbol of limitedSymbols) {
      try {
        // Rate limiting: wait between API calls
        const timeSinceLastCall = Date.now() - lastApiCallTime;
        if (timeSinceLastCall < API_CALL_DELAY) {
          await new Promise(resolve => setTimeout(resolve, API_CALL_DELAY - timeSinceLastCall));
        }

        // Check cache first
        if (apiCache[symbol] && Date.now() - apiCache[symbol].timestamp < CACHE_DURATION) {
          liveData.push(apiCache[symbol].data);
          continue;
        }

        lastApiCallTime = Date.now();
        const quoteData = await fetchFinnhubData(symbol.toUpperCase());
        
        const transformed = transformFinnhubQuote(symbol.toUpperCase(), quoteData);
        
        if (transformed) {
          // Cache the result
          apiCache[symbol] = {
            data: transformed,
            timestamp: Date.now()
          };
          liveData.push(transformed);
        } else {
          errors.push(`${symbol}: No valid data received (may be invalid symbol or API limit reached)`);
        }
      } catch (err) {
        console.error(`Error fetching data for ${symbol}:`, err.message);
        errors.push(`${symbol}: ${err.message}`);
      }
    }

    if (liveData.length === 0) {
      return res.status(404).json({ 
        error: 'Could not fetch data for any symbols',
        details: errors,
        note: 'AlphaVantage API has a 5 calls/min limit. Please try fewer stocks or wait a moment.'
      });
    }

    res.json({
      liveData,
      fetchedAt: new Date().toISOString(),
      count: liveData.length,
      errors: errors.length > 0 ? errors : undefined,
      note: liveData.length < limitedSymbols.length ? 'Some stocks could not be fetched due to API rate limits or invalid symbols' : undefined
    });
  } catch (err) {
    console.error('POST /api/admin/stocks/live/fetch error:', err);
    res.status(500).json({ error: 'Server error fetching live stock data', details: err.message });
  }
});

// ---- Get historical price data for chart (async endpoint for investors) ----
// ---- Get historical price data for chart (Yahoo Finance - 1 year) ----
app.get('/api/investor/stock/chart/:symbol', authRequired, async (req, res) => {
  try {
    const { symbol } = req.params;
    const upperSymbol = symbol.toUpperCase().trim();

    if (!upperSymbol) {
      return res.status(400).json({ error: 'Symbol is required' });
    }

    // Check stock exists in DB
    const [[stockData]] = await pool.query(
      'SELECT current_price FROM companies WHERE symbol = ?',
      [upperSymbol]
    );

    if (!stockData) {
      return res.status(404).json({
        error: 'Stock not found',
        details: `Symbol ${upperSymbol} does not exist in database`
      });
    }

    // Date range: 1 year ago to today
    const toDate   = new Date();
    const fromDate = new Date();
    fromDate.setFullYear(fromDate.getFullYear() - 1);

    const result = await yahooFinance.chart(upperSymbol, {
      period1: fromDate.toISOString().split('T')[0],  // "YYYY-MM-DD"
      period2: toDate.toISOString().split('T')[0],
      interval: '1d'
    });

    const quotes = result.quotes || [];

    if (quotes.length === 0) {
      return res.status(404).json({
        error: 'No chart data found',
        details: `Yahoo Finance returned no data for ${upperSymbol}`
      });
    }

    // Build chart-friendly response (same shape your frontend already expects)
    const chartData = {
      symbol: upperSymbol,
      dates:   [],
      closes:  [],
      opens:   [],
      highs:   [],
      lows:    [],
      volumes: []
    };

    for (const q of quotes) {
      if (!q.close) continue; // skip null candles (holidays/weekends)
      chartData.dates.push(
        new Date(q.date).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: '2-digit' })
      );
      chartData.closes.push(parseFloat(q.close.toFixed(2)));
      chartData.opens.push(parseFloat((q.open  || q.close).toFixed(2)));
      chartData.highs.push(parseFloat((q.high  || q.close).toFixed(2)));
      chartData.lows.push(parseFloat((q.low   || q.close).toFixed(2)));
      chartData.volumes.push(q.volume || 0);
    }

    res.json({
      chart: chartData,
      fetchedAt: new Date().toISOString(),
      dataPoints: chartData.dates.length,
      dataSource: 'Yahoo Finance',
      currentPrice: parseFloat(stockData.current_price)
    });

  } catch (err) {
    console.error('GET /api/investor/stock/chart/:symbol error:', err);
    res.status(500).json({
      error: 'Error fetching chart data',
      details: err.message
    });
  }
});

// ---- Get intraday price data for chart (Yahoo Finance - 1 day) ----
app.get('/api/investor/stock/chart/:symbol/intraday', authRequired, async (req, res) => {
  try {
    const { symbol } = req.params;
    const upperSymbol = symbol.toUpperCase().trim();

    const [[stockData]] = await pool.query(
      'SELECT current_price FROM companies WHERE symbol = ?',
      [upperSymbol]
    );
    if (!stockData) return res.status(404).json({ error: 'Stock not found' });

    // Go back 3 days to make sure we catch the latest trading session
    const fromDate = new Date();
    fromDate.setDate(fromDate.getDate() - 3);

    const result = await yahooFinance.chart(upperSymbol, {
      period1: fromDate.toISOString().split('T')[0],
      period2: new Date().toISOString().split('T')[0],
      interval: '5m'
    });

    const quotes = (result.quotes || []).filter(q => q && q.close != null);

    if (quotes.length === 0) {
      return res.status(404).json({
        error: 'No intraday data found',
        details: 'Market may be closed or no trading data available'
      });
    }

    // Only keep the LAST trading day's data
    const lastDate = new Date(quotes[quotes.length - 1].date).toDateString();
    const todayQuotes = quotes.filter(q => new Date(q.date).toDateString() === lastDate);

    const chartData = { symbol: upperSymbol, dates: [], closes: [], opens: [], highs: [], lows: [], volumes: [] };

    for (const q of todayQuotes) {
      chartData.dates.push(new Date(q.date).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' }));
      chartData.closes.push(parseFloat(q.close.toFixed(2)));
      chartData.opens.push(parseFloat((q.open  || q.close).toFixed(2)));
      chartData.highs.push(parseFloat((q.high  || q.close).toFixed(2)));
      chartData.lows.push(parseFloat((q.low   || q.close).toFixed(2)));
      chartData.volumes.push(q.volume || 0);
    }

    res.json({
      chart: chartData,
      fetchedAt: new Date().toISOString(),
      dataPoints: chartData.dates.length,
      dataSource: 'Yahoo Finance (Intraday)',
      currentPrice: parseFloat(stockData.current_price)
    });

  } catch (err) {
    console.error('GET /api/investor/stock/chart/:symbol/intraday error:', err);
    res.status(500).json({ error: 'Error fetching intraday chart data', details: err.message });
  }
});

/* =====================================================================
   ALGO TRADING ROUTES — paste this block into server.js
   Just before the final app.listen() call.

   Requires at the top of server.js (already there if not):
     const { spawn } = require('child_process');
     const path = require('path');
   ===================================================================== */

const { spawn } = require('child_process');
const path = require('path');

// ------------------------------------------------------------------
// Helper: run algo_engine.py and collect its stdout JSON
// ------------------------------------------------------------------
function runAlgoEngine(params) {
  return new Promise((resolve, reject) => {

    const args = [
      path.join(__dirname, 'python', 'algo_engine.py'),   // adjust path if needed
      '--action',     params.action,
      '--symbol',     params.symbol,
      '--start',      params.start_date,
      '--end',        params.end_date,
      '--model',      params.model,
      '--indicators', (params.indicators || []).join(','),
      '--capital',    String(params.capital || 100000)
    ];

    console.log('[algo] Spawning python:', args.join(' '));

    // Try 'python3' first; fall back to 'python' on Windows
    const pythonCmd = process.platform === 'win32' ? 'python' : 'python3';
    const child = spawn(pythonCmd, args, { timeout: 5 * 60 * 1000 }); // 5-min timeout

    let stdout = '';
    let stderr = '';

    child.stdout.on('data', chunk => { stdout += chunk.toString(); });
    child.stderr.on('data', chunk => {
      stderr += chunk.toString();
      console.log('[algo engine]', chunk.toString().trim());
    });

    child.on('close', code => {
      if (code !== 0) {
        return reject(new Error(`algo_engine.py exited with code ${code}. stderr: ${stderr.slice(-500)}`));
      }
      try {
        const result = JSON.parse(stdout.trim());
        resolve(result);
      } catch (parseErr) {
        reject(new Error(`Failed to parse engine output: ${stdout.slice(0, 300)}`));
      }
    });

    child.on('error', err => {
      reject(new Error(`Failed to start Python process: ${err.message}. Is Python installed?`));
    });
  });
}

// ------------------------------------------------------------------
// Input validation helper
// ------------------------------------------------------------------
function validateAlgoBody(body) {
  const { symbol, start_date, end_date, model, indicators, capital } = body;
  if (!symbol)     return 'symbol is required';
  if (!start_date) return 'start_date is required';
  if (!end_date)   return 'end_date is required';
  if (!model)      return 'model is required';
  if (!indicators || !indicators.length) return 'At least one indicator is required';
  if (new Date(end_date) <= new Date(start_date)) return 'end_date must be after start_date';
  return null;  // valid
}

// ------------------------------------------------------------------
// POST /api/investor/algo/backtest
// ------------------------------------------------------------------
app.post('/api/investor/algo/backtest', authRequired, async (req, res) => {
  try {
    const validErr = validateAlgoBody(req.body);
    if (validErr) return res.status(400).json({ error: validErr });

    const result = await runAlgoEngine({ ...req.body, action: 'backtest' });

    if (result.error) return res.status(500).json({ error: result.error, details: result.details });

    res.json(result);
  } catch (err) {
    console.error('POST /api/investor/algo/backtest error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ------------------------------------------------------------------
// POST /api/investor/algo/train
// ------------------------------------------------------------------
app.post('/api/investor/algo/train', authRequired, async (req, res) => {
  try {
    const validErr = validateAlgoBody(req.body);
    if (validErr) return res.status(400).json({ error: validErr });

    const result = await runAlgoEngine({ ...req.body, action: 'train' });

    if (result.error) return res.status(500).json({ error: result.error, details: result.details });

    res.json(result);
  } catch (err) {
    console.error('POST /api/investor/algo/train error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ------------------------------------------------------------------
// POST /api/investor/algo/validate
// ------------------------------------------------------------------
app.post('/api/investor/algo/validate', authRequired, async (req, res) => {
  try {
    const validErr = validateAlgoBody(req.body);
    if (validErr) return res.status(400).json({ error: validErr });

    const result = await runAlgoEngine({ ...req.body, action: 'validate' });

    if (result.error) return res.status(500).json({ error: result.error, details: result.details });

    res.json(result);
  } catch (err) {
    console.error('POST /api/investor/algo/validate error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

const port = process.env.PORT || 5000;

// Schedule periodic stock updates every 5 minutes
cron.schedule('*/5 * * * *', () => {
  updateAllStocksWithLiveData();
});

// Run initial update on server start
updateAllStocksWithLiveData();

app.listen(port, () =>
  console.log(`Server listening on http://localhost:${port}`)
);