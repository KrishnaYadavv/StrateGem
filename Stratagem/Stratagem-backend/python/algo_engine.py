"""
algo_engine.py — StrataGem Algo Studio ML Engine
=================================================
Called by server.js via child_process.spawn():
  python algo_engine.py --action backtest --symbol ^NSEI --start 2020-01-01
                        --end 2024-12-31 --model random_forest
                        --indicators RSI,MACD,SMA --capital 100000

Outputs a single JSON object to stdout. All logs go to stderr.
"""

import sys
import json
import argparse
import warnings
import traceback

warnings.filterwarnings('ignore')

# ---------- Argument Parsing ----------
parser = argparse.ArgumentParser()
parser.add_argument('--action',     required=True, choices=['backtest', 'train', 'validate'])
parser.add_argument('--symbol',     required=True)
parser.add_argument('--start',      required=True)
parser.add_argument('--end',        required=True)
parser.add_argument('--model',      default='random_forest',
                    choices=['random_forest', 'gradient_boosting', 'neural_network'])
parser.add_argument('--indicators', default='RSI,MACD,SMA')
parser.add_argument('--capital',    type=float, default=100000)
args = parser.parse_args()

INDICATORS = [i.strip().upper() for i in args.indicators.split(',') if i.strip()]

# ---------- Imports (heavy, after argparse so errors are visible) ----------
try:
    import numpy as np
    import pandas as pd
    import yfinance as yf
    from sklearn.ensemble import RandomForestClassifier, GradientBoostingClassifier
    from sklearn.neural_network import MLPClassifier
    from sklearn.preprocessing import StandardScaler
    from sklearn.metrics import accuracy_score
except ImportError as e:
    print(json.dumps({"error": f"Missing dependency: {e}. Run: pip install numpy pandas yfinance scikit-learn"}))
    sys.exit(1)


# ============================================================
# DATA ACQUISITION  (with retry + backoff for Yahoo rate limits)
# ============================================================
import time

def fetch_data(symbol, start, end, retries=4, delay=5):
    last_err = None
    for attempt in range(1, retries + 1):
        try:
            print(f"[engine] Downloading {symbol} from {start} to {end} (attempt {attempt})", file=sys.stderr)

            # Suppress yfinance's own noisy output
            import logging
            logging.getLogger('yfinance').setLevel(logging.CRITICAL)

            df = yf.download(symbol, start=start, end=end, progress=False, auto_adjust=True)

            if df is None or df.empty:
                raise ValueError("Empty response")

            # Flatten MultiIndex columns yfinance sometimes returns
            df.columns = [c[0] if isinstance(c, tuple) else c for c in df.columns]

            # Keep only OHLCV
            available = [c for c in ['Open', 'High', 'Low', 'Close', 'Volume'] if c in df.columns]
            if 'Close' not in available:
                raise ValueError("Close column missing in downloaded data")

            df = df[available].copy()
            df.dropna(subset=['Close'], inplace=True)

            if df.empty:
                raise ValueError("All rows were NaN after dropna")

            # Fill missing Volume with 0 (indices often have no volume)
            if 'Volume' not in df.columns:
                df['Volume'] = 0
            df['Volume'] = df['Volume'].fillna(0)

            print(f"[engine] Downloaded {len(df)} rows successfully", file=sys.stderr)
            return df

        except Exception as e:
            last_err = e
            if attempt < retries:
                wait = delay * attempt   # 5s, 10s, 15s ...
                print(f"[engine] Attempt {attempt} failed: {e}. Retrying in {wait}s...", file=sys.stderr)
                time.sleep(wait)
            else:
                print(f"[engine] All {retries} attempts failed for {symbol}", file=sys.stderr)

    raise ValueError(
        f"Could not download data for '{symbol}' after {retries} attempts. "
        f"Last error: {last_err}. "
        "This is usually a Yahoo Finance rate limit — wait 30 seconds and try again."
    )


# ============================================================
# FEATURE ENGINEERING
# ============================================================
def add_features(df, indicators):
    df = df.copy()

    # Always include daily returns and volatility
    df['Returns']    = df['Close'].pct_change()
    df['Volatility'] = df['Returns'].rolling(14).std()

    # Volume change: safe version — zero/missing volume is common for indices
    # Replace 0 volume with NaN before pct_change so we get NaN not inf
    vol = df['Volume'].replace(0, np.nan)
    df['Volume_Change'] = vol.pct_change().clip(-5, 5)   # cap at ±500%

    if 'RSI' in indicators:
        delta = df['Close'].diff()
        gain  = delta.clip(lower=0).rolling(14).mean()
        loss  = (-delta.clip(upper=0)).rolling(14).mean()
        rs    = gain / (loss + 1e-10)
        df['RSI'] = 100 - (100 / (1 + rs))

    if 'MACD' in indicators:
        ema12 = df['Close'].ewm(span=12, adjust=False).mean()
        ema26 = df['Close'].ewm(span=26, adjust=False).mean()
        df['MACD']        = ema12 - ema26
        df['MACD_Signal'] = df['MACD'].ewm(span=9, adjust=False).mean()
        df['MACD_Hist']   = df['MACD'] - df['MACD_Signal']

    if 'SMA' in indicators:
        df['SMA_20']  = df['Close'].rolling(20).mean()
        df['SMA_50']  = df['Close'].rolling(50).mean()
        df['SMA_Ratio'] = df['Close'] / (df['SMA_20'] + 1e-10)

    if 'EMA' in indicators:
        df['EMA_12'] = df['Close'].ewm(span=12, adjust=False).mean()
        df['EMA_26'] = df['Close'].ewm(span=26, adjust=False).mean()
        df['EMA_Ratio'] = df['EMA_12'] / (df['EMA_26'] + 1e-10)

    if 'BB' in indicators:
        sma20 = df['Close'].rolling(20).mean()
        std20 = df['Close'].rolling(20).std()
        df['BB_Upper'] = sma20 + 2 * std20
        df['BB_Lower'] = sma20 - 2 * std20
        df['BB_Width'] = (df['BB_Upper'] - df['BB_Lower']) / (sma20 + 1e-10)
        df['BB_Pos']   = (df['Close'] - df['BB_Lower']) / (df['BB_Upper'] - df['BB_Lower'] + 1e-10)

    return df


def make_target(df):
    df = df.copy()
    df['Target'] = (df['Close'].shift(-1) > df['Close']).astype(int)
    return df


FEATURE_COLS = None

def get_feature_cols(df):
    exclude = {'Open', 'High', 'Low', 'Close', 'Volume', 'Target', 'Returns'}
    return [c for c in df.columns if c not in exclude]


# ============================================================
# MODEL FACTORY
# ============================================================
def make_model(model_name):
    if model_name == 'random_forest':
        return RandomForestClassifier(n_estimators=100, max_depth=6, random_state=42, n_jobs=-1)
    elif model_name == 'gradient_boosting':
        return GradientBoostingClassifier(n_estimators=100, max_depth=4, learning_rate=0.05, random_state=42)
    elif model_name == 'neural_network':
        return MLPClassifier(hidden_layer_sizes=(64, 32), max_iter=300, random_state=42,
                             early_stopping=True, validation_fraction=0.1)
    else:
        raise ValueError(f"Unknown model: {model_name}")


# ============================================================
# DATA CLEANING
# ============================================================
def clean_features(df, feature_cols):
    """Replace inf/-inf with NaN, forward-fill, drop remaining NaN, then clip extremes."""
    df = df.copy()
    df[feature_cols] = df[feature_cols].replace([np.inf, -np.inf], np.nan)
    df[feature_cols] = df[feature_cols].ffill()
    df = df.dropna(subset=feature_cols)
    # Clip values that are calculation artifacts (e.g. division by near-zero)
    df[feature_cols] = df[feature_cols].clip(-1e6, 1e6)
    return df


# ============================================================
# TRAIN + PREDICT
# ============================================================
def train_predict(df, feature_cols, model_name, train_end_idx=None):
    df = clean_features(df, feature_cols)
    df = df.dropna().copy()
    X = df[feature_cols].values
    y = df['Target'].values

    if train_end_idx is None:
        train_end_idx = int(len(df) * 0.8)

    X_train, X_test = X[:train_end_idx], X[train_end_idx:]
    y_train, y_test = y[:train_end_idx], y[train_end_idx:]

    scaler = StandardScaler()
    X_train_s = scaler.fit_transform(X_train)
    X_test_s  = scaler.transform(X_test)

    model = make_model(model_name)
    model.fit(X_train_s, y_train)

    # Predict over full dataset for equity curve
    X_all_s = scaler.transform(X)
    df = df.copy()
    df['Signal'] = model.predict(X_all_s)

    train_acc = accuracy_score(y_train, model.predict(X_train_s))
    test_acc  = accuracy_score(y_test,  model.predict(X_test_s))
    print(f"[engine] Train acc: {train_acc:.3f}  Test acc: {test_acc:.3f}", file=sys.stderr)

    return df, model, scaler


# ============================================================
# BACKTESTING ENGINE
# ============================================================
TRANSACTION_COST = 0.001   # 0.1% per side
SLIPPAGE         = 0.0005  # 0.05% per side

def run_backtest(df, capital):
    df = df.copy()
    df['Daily_Return'] = df['Close'].pct_change().fillna(0)

    portfolio = capital
    prev_signal = 0
    portfolio_values = []

    for i in range(len(df)):
        signal = int(df['Signal'].iloc[i])
        ret    = float(df['Daily_Return'].iloc[i])

        # Apply strategy return: signal generated on day i applies to day i+1 return
        # We implement the look-ahead-free version: use signal[i-1] for return[i]
        if i == 0:
            portfolio_values.append(portfolio)
            prev_signal = signal
            continue

        prev_sig = int(df['Signal'].iloc[i - 1])
        strategy_return = prev_sig * ret

        # Deduct transaction costs when position changes
        if prev_sig != int(df['Signal'].iloc[i - 2] if i >= 2 else 0):
            strategy_return -= (TRANSACTION_COST + SLIPPAGE)

        portfolio *= (1 + strategy_return)
        portfolio_values.append(portfolio)
        prev_signal = signal

    df['Portfolio_Value'] = portfolio_values
    return df


# ============================================================
# METRICS CALCULATION
# ============================================================
def calc_metrics(df, capital):
    pv = df['Portfolio_Value'].values
    returns = np.diff(pv) / pv[:-1]

    total_return_pct = ((pv[-1] - capital) / capital) * 100
    final_capital    = pv[-1]

    # Sharpe (annualised, 252 trading days)
    mean_r = np.mean(returns)
    std_r  = np.std(returns) + 1e-10
    sharpe = (mean_r / std_r) * np.sqrt(252)

    # Max drawdown
    running_max = np.maximum.accumulate(pv)
    drawdowns   = (pv - running_max) / running_max
    max_dd      = float(np.min(drawdowns)) * 100

    # Win rate & trades
    signals = df['Signal'].values
    position_changes = np.diff(signals)
    n_trades = int(np.sum(position_changes != 0))

    # Win rate: % of holding days where return > 0
    holding_returns = returns[signals[1:] == 1]
    win_rate = float(np.mean(holding_returns > 0)) * 100 if len(holding_returns) > 0 else 0.0

    return {
        "total_return_pct": round(float(total_return_pct), 2),
        "final_capital":    round(float(final_capital), 2),
        "sharpe_ratio":     round(float(sharpe), 3),
        "max_drawdown_pct": round(float(max_dd), 2),
        "total_trades":     n_trades,
        "win_rate_pct":     round(float(win_rate), 2)
    }


# ============================================================
# BUILD OUTPUT
# ============================================================
def build_equity_curve(df):
    curve = []
    for idx, row in df.iterrows():
        date = idx.strftime('%Y-%m-%d') if hasattr(idx, 'strftime') else str(idx)
        curve.append({
            "date":            date,
            "portfolio_value": round(float(row['Portfolio_Value']), 2)
        })
    return curve


def build_signals(df):
    signals_out = []
    for idx, row in df.iterrows():
        date = idx.strftime('%Y-%m-%d') if hasattr(idx, 'strftime') else str(idx)
        signals_out.append({
            "date":             date,
            "close":            round(float(row['Close']), 2),
            "signal":           int(row['Signal']),
            "daily_return_pct": round(float(row.get('Daily_Return', 0)) * 100, 3),
            "portfolio_value":  round(float(row['Portfolio_Value']), 2)
        })
    return signals_out


# ============================================================
# ACTION: BACKTEST / TRAIN
# ============================================================
def action_backtest_or_train(feat_df):
    feature_cols = get_feature_cols(feat_df)
    print(f"[engine] Features ({len(feature_cols)}): {feature_cols}", file=sys.stderr)

    pred_df, model, scaler = train_predict(feat_df, feature_cols, args.model)
    bt_df = run_backtest(pred_df, args.capital)
    metrics = calc_metrics(bt_df, args.capital)
    equity_curve = build_equity_curve(bt_df)
    signals = build_signals(bt_df)

    return {
        "status":       "success",
        "action":       args.action,
        "symbol":       args.symbol,
        "model":        args.model,
        "indicators":   INDICATORS,
        "metrics":      metrics,
        "equity_curve": equity_curve,
        "signals":      signals
    }


# ============================================================
# ACTION: VALIDATE
# ============================================================
def action_validate(feat_df):
    feature_cols = get_feature_cols(feat_df)
    total_rows   = len(feat_df)
    train_end    = int(total_rows * 0.6)   # train on first 60%

    # --- Train section: fit model on 60% ---
    pred_df_train, model, scaler = train_predict(
        feat_df, feature_cols, args.model, train_end_idx=train_end
    )
    train_df = pred_df_train.iloc[:train_end].copy()
    bt_train = run_backtest(train_df, args.capital)
    train_metrics = calc_metrics(bt_train, args.capital)

    # --- Validation section: use same trained model on unseen 40% ---
    val_feat = clean_features(feat_df.iloc[train_end:].copy(), feature_cols)
    X_val_s  = scaler.transform(val_feat[feature_cols].values)
    val_feat = val_feat.copy()
    val_feat['Signal'] = model.predict(X_val_s)
    bt_val      = run_backtest(val_feat, args.capital)
    val_metrics = calc_metrics(bt_val, args.capital)

    # --- Full equity curve across entire dataset (for display) ---
    bt_full_df, _, _ = train_predict(feat_df, feature_cols, args.model)
    bt_full      = run_backtest(bt_full_df, args.capital)
    metrics      = calc_metrics(bt_full, args.capital)
    equity_curve = build_equity_curve(bt_full)
    signals      = build_signals(bt_full)

    return {
        "status":        "success",
        "action":        "validate",
        "symbol":        args.symbol,
        "model":         args.model,
        "indicators":    INDICATORS,
        "metrics":       metrics,
        "equity_curve":  equity_curve,
        "signals":       signals,
        "train_metrics": train_metrics,
        "val_metrics":   val_metrics
    }


# ============================================================
# MAIN  —  fetch data ONCE, reuse everywhere
# ============================================================
def main():
    try:
        # Single fetch — shared by all actions to avoid Yahoo Finance rate limits
        raw_df  = fetch_data(args.symbol, args.start, args.end)
        feat_df = add_features(raw_df, INDICATORS)
        feat_df = make_target(feat_df)
        feat_df = feat_df.dropna()

        if len(feat_df) < 60:
            raise ValueError(
                f"Not enough data after feature engineering ({len(feat_df)} rows). "
                "Use a longer date range (at least 6 months)."
            )

        if args.action in ('backtest', 'train'):
            result = action_backtest_or_train(feat_df)
        elif args.action == 'validate':
            result = action_validate(feat_df)
        else:
            result = {"error": f"Unknown action: {args.action}"}

        print(json.dumps(result))

    except Exception as e:
        tb = traceback.format_exc()
        print(f"[engine] ERROR: {tb}", file=sys.stderr)
        print(json.dumps({
            "error":   str(e),
            "details": tb.split('\n')[-2] if tb else "Unknown error"
        }))
        sys.exit(1)


if __name__ == '__main__':
    main()