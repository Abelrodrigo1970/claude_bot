require('dotenv').config();
const ccxt = require('ccxt');

const exchange = new ccxt.bybit({
  apiKey: process.env.BYBIT_API_KEY,
  secret: process.env.BYBIT_API_SECRET,
  options: {
    defaultType: 'linear', // USDT perpetual
  },
  ...(process.env.BYBIT_TESTNET === 'true' && { hostname: 'api-testnet.bybit.com' }),
});

// Instância pública (sem apiKey/secret) só para dados de mercado — candles e
// ticker são leitura pública, nunca precisaram de conta. Isola getCandles/
// getTicker de uma API key inválida/expirada em .env, que só deve bloquear
// operações que mexem mesmo na conta (ordens, posições, saldo — via
// `exchange` acima).
const publicExchange = new ccxt.bybit({
  options: { defaultType: 'linear' },
  ...(process.env.BYBIT_TESTNET === 'true' && { hostname: 'api-testnet.bybit.com' }),
});

/**
 * Fetch OHLCV candles
 * @param {string} symbol - e.g. 'BIC/USDT:USDT'
 * @param {string} timeframe - '1h', '15m', etc.
 * @param {number} limit - number of candles
 */
async function getCandles(symbol, timeframe = '1h', limit = 200) {
  let ohlcv;
  if (limit <= 1000) {
    ohlcv = await publicExchange.fetchOHLCV(symbol, timeframe, undefined, limit);
  } else {
    // A Bybit devolve no máximo 1000 velas por pedido — pede por blocos (LiquidBreakoutLong: 21 dias de 30m).
    const tfMs = publicExchange.parseTimeframe(timeframe) * 1000;
    let since = Date.now() - limit * tfMs;
    const byTime = new Map();
    for (let i = 0; i < Math.ceil(limit / 1000) + 1; i++) {
      const chunk = await publicExchange.fetchOHLCV(symbol, timeframe, since, 1000);
      if (!chunk.length) break;
      for (const c of chunk) byTime.set(c[0], c);
      const last = chunk[chunk.length - 1][0];
      if (chunk.length < 1000 || last + tfMs > Date.now()) break;
      since = last + tfMs;
    }
    ohlcv = [...byTime.values()].sort((a, b) => a[0] - b[0]).slice(-limit);
  }
  return ohlcv.map(([time, open, high, low, close, volume]) => ({
    time: new Date(time),
    open, high, low, close, volume,
  }));
}

/**
 * Get current position for a symbol
 */
async function getPosition(symbol) {
  const positions = await exchange.fetchPositions([symbol]);
  return positions.find(p => p.symbol === symbol && Math.abs(p.contracts) > 0) || null;
}

/**
 * Place a market order
 * @param {string} symbol
 * @param {'buy'|'sell'} side
 * @param {number} amount - in contracts
 * @param {object} [params] - extra ccxt params, ex: { stopLoss: '1.2345' } para anexar SL na abertura
 */
async function placeMarketOrder(symbol, side, amount, params = {}) {
  return await exchange.createOrder(symbol, 'market', side, amount, undefined, params);
}

/**
 * Close current position (flip or close)
 */
async function closePosition(symbol) {
  const position = await getPosition(symbol);
  if (!position) return null;

  const side = position.side === 'long' ? 'sell' : 'buy';
  const amount = Math.abs(position.contracts);
  return await exchange.createOrder(symbol, 'market', side, amount, undefined, {
    reduceOnly: true,
  });
}

/**
 * Get current ticker price
 */
async function getTicker(symbol) {
  return await publicExchange.fetchTicker(symbol);
}

/**
 * Get account balance
 */
async function getBalance() {
  return await exchange.fetchBalance();
}

module.exports = { getCandles, getPosition, placeMarketOrder, closePosition, getTicker, getBalance, exchange, publicExchange };
