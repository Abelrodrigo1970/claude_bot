// Intervalo da LiquidBreakoutLong: distância entre a linha laranja (máximo) e a linha
// vermelha (mínimo) das velas de 30m dos últimos N dias, como no indicador do TradingView
// (liquid_breakout_long.pine: ta.highest(high, 336)[1] / ta.lowest(low, 336)[1] = 7 dias).
// Lista as moedas do universo da estratégia (perpétuos USDT cripto da Bybit com volume 24h
// ≥ minVol; com ou sem as 66 excluídas) com intervalo = (máximo ÷ mínimo − 1) abaixo de maxRange %.
const bybit = require('./bybit');
const liquidBreakoutLong = require('../strategies/liquidBreakoutLong');

const M30 = 30 * 60 * 1000;
const CACHE_MS = 60 * 60 * 1000; // lista atualizada de hora a hora
const CONCURRENCY = 6;
const cache = new Map(); // `${days}|${minVol}|${withExcluded}` → { at, rows, scanned, running }

async function universe(minVol, withExcluded) {
  const markets = await bybit.publicExchange.loadMarkets();
  const perps = Object.values(markets).filter(m =>
    m.linear && m.type === 'swap' && m.settle === 'USDT' && m.active && !m.symbol.includes('USDC') &&
    !['stock', 'ETF', 'commodity', 'forex', 'xstocks'].includes(m.info?.symbolType) &&
    !['XAUT', 'PAXG'].includes(m.base)
  );
  const tickers = await bybit.publicExchange.fetchTickers(perps.map(m => m.symbol));
  return perps
    .map(m => ({ m, t: tickers[m.symbol] }))
    .filter(({ m, t }) => (t?.quoteVolume ?? 0) >= minVol && (withExcluded || !liquidBreakoutLong.isExcluded(m.symbol)));
}

async function scan(days, minVol, withExcluded) {
  const bars = days * 48;
  const list = await universe(minVol, withExcluded);
  const rows = [];
  let k = 0;
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    while (k < list.length) {
      const { m, t } = list[k++];
      try {
        const c = (await bybit.getCandles(m.symbol, '30m', bars + 2))
          .filter(x => x.time.getTime() + M30 <= Date.now()) // só velas fechadas, como o [1] do Pine
          .slice(-bars);
        if (c.length < bars) continue;
        let hi = -Infinity, lo = Infinity;
        for (const x of c) { if (x.high > hi) hi = x.high; if (x.low < lo) lo = x.low; }
        const price = t.last ?? c[c.length - 1].close;
        rows.push({
          symbol: m.id,
          excluded: liquidBreakoutLong.isExcluded(m.symbol),
          price,
          orange: hi,
          red: lo,
          rangePct: (hi / lo - 1) * 100,
          toOrangePct: (hi / price - 1) * 100,
          fromRedPct: (price / lo - 1) * 100,
          volume24h: t.quoteVolume ?? null,
          change24h: t.percentage ?? null,
          tradingview: `https://www.tradingview.com/chart/?symbol=BYBIT:${m.id}.P&interval=30`,
        });
      } catch (err) {
        console.warn(`[liquidRange] ${m.symbol}: ${err.message}`);
      }
    }
  }));
  return { rows: rows.sort((a, b) => a.rangePct - b.rangePct), scanned: list.length };
}

/** Lista (com cache de 1 hora por combinação de dias/volume) */
async function getLiquidRange({ maxRange = 30, days = 7, minVol = 5e6, withExcluded = true } = {}) {
  const key = `${days}|${minVol}|${withExcluded}`;
  let entry = cache.get(key);
  if (!entry || Date.now() - entry.at > CACHE_MS) {
    if (entry?.running) {
      await entry.running;
    } else {
      const running = scan(days, minVol, withExcluded);
      cache.set(key, { ...(entry || {}), running });
      try {
        const r = await running;
        entry = { at: Date.now(), rows: r.rows, scanned: r.scanned };
        cache.set(key, entry);
      } catch (err) {
        cache.delete(key);
        throw err;
      }
    }
    entry = cache.get(key);
    if (!entry?.rows) throw new Error('lista indisponível, tenta de novo');
  }
  return {
    updatedAt: new Date(entry.at),
    days,
    minVol,
    withExcluded,
    maxRange,
    scanned: entry.scanned,
    results: entry.rows.filter(r => r.rangePct < maxRange),
  };
}

module.exports = { getLiquidRange };
