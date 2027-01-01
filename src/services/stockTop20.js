// StockTop20_6M — carteira SÓ EM PAPEL (pedido do utilizador 01/01/2027).
//
// Universo: perpétuos de ações dos EUA da Bybit (symbolType 'stock', marketRegion 'US').
// Uma vez por mês, no 1.º dia de bolsa do mês depois do fecho de Nova Iorque: ordena as ações
// (volume médio de 20 dias na bolsa ≥ 5 M$) pela subida de 6 meses (126 sessões) contra o
// Nasdaq 100, fica com as 20 primeiras e põe todas com o mesmo peso (valor da carteira ÷ 20):
// fecha as que saíram, corta ou reforça as que ficam e abre as que entraram. Sem stop.
// Velas diárias da ação subjacente (Yahoo); preços de execução = último preço do perpétuo.
//
// Backtest 2018–2026 (~/claude/projetos/backtest-dados/stocks/top20.py; dados Yahoo do
// subjacente, custos 0,15% por lado + funding ~0,025%/dia): +51,9%/ano, queda máx. 48%,
// Sharpe 1,10 (todas as ações a pesos iguais: +23,5%, 34%, 1,02). Jul–dez 2026: −31%.
// Viés de sobrevivência forte: a lista de ações da Bybit foi escolhida em 2026.
//
// Nunca envia ordens à Bybit (paperOnly): o botão Bybit ON fica bloqueado no runner.
// Capital de referência: 20 × 80 USDT = 1600 USDT; o valor da carteira = capital + P&L
// realizado (líquido de comissões) + P&L em aberto. Funding não é registado.
const axios = require('axios');
const pool = require('../db/pool');

const STRATEGY_NAME = 'StockTop20_6M';
const TOP_N = 20;
const LOOKBACK = 126;
const MIN_DOLLAR_VOL = 5e6;
const CAPITAL = 20 * 80;
const BAND = 0.02; // não mexe nas que ficam se o desvio ao peso-alvo for < 2%
const BYBIT = 'https://api.bybit.com';
const UA = { 'User-Agent': 'Mozilla/5.0' };

let running = false;
let lastState = { ranking: [], lastCheck: null, lastRebalance: null, message: null };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ccxtSymbol = (base) => `${base}/USDT:USDT`;
const yahooTicker = (und) => String(und).replace('.', '-');

function nyParts(d = new Date()) {
  const f = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false, weekday: 'short',
  });
  const p = Object.fromEntries(f.formatToParts(d).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, month: `${p.year}-${p.month}`, hour: +p.hour % 24, minute: +p.minute, weekday: p.weekday };
}

async function ensureTable() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS portfolio_rebalances (
      id            SERIAL PRIMARY KEY,
      strategy_name VARCHAR(100) NOT NULL,
      period        VARCHAR(20)  NOT NULL,
      done_at       TIMESTAMP    DEFAULT NOW(),
      nav           NUMERIC,
      details       JSONB,
      UNIQUE (strategy_name, period)
    )`);
}

async function yahooDaily(ticker) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?range=1y&interval=1d`;
  for (let k = 0; k < 3; k++) {
    try {
      const { data } = await axios.get(url, { headers: UA, timeout: 20000 });
      const r = data?.chart?.result?.[0];
      if (!r?.timestamp) return null;
      const q = r.indicators.quote[0];
      const rows = r.timestamp.map((t, i) => ({ t, c: q.close[i], v: q.volume[i] })).filter((x) => x.c != null);
      return rows;
    } catch {
      await sleep(1000 * (k + 1));
    }
  }
  return null;
}

async function mapLimit(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k]); }
  }));
  return out;
}

async function bybitStocks() {
  const { data } = await axios.get(`${BYBIT}/v5/market/instruments-info?category=linear&limit=1000`, { timeout: 30000 });
  return (data?.result?.list || []).filter((x) =>
    x.symbolType === 'stock' && x.marketRegion === 'US' && x.status === 'Trading' && x.contractType === 'LinearPerpetual');
}

async function bybitPrices() {
  const { data } = await axios.get(`${BYBIT}/v5/market/tickers?category=linear`, { timeout: 30000 });
  return new Map((data?.result?.list || []).map((t) => [t.symbol, parseFloat(t.lastPrice)]));
}

/** Ranking atual: subida de 6 meses contra o Nasdaq 100, com o último fecho diário disponível */
async function computeRanking() {
  const [list, ndx] = await Promise.all([bybitStocks(), yahooDaily('^NDX')]);
  if (!ndx || ndx.length <= LOOKBACK) throw new Error('sem dados do Nasdaq 100');
  const lastNdx = ndx[ndx.length - 1];
  const ndxRatio = lastNdx.c / ndx[ndx.length - 1 - LOOKBACK].c;
  const rows = await mapLimit(list, 4, async (x) => {
    const d = await yahooDaily(yahooTicker(x.underlyingTicker || x.baseCoin));
    if (!d || d.length <= LOOKBACK) return null;
    const last = d[d.length - 1];
    if (last.t < lastNdx.t - 3 * 86400) return null; // sem cotação recente
    const v20 = d.slice(-20).reduce((a, r) => a + r.c * (r.v || 0), 0) / 20;
    if (v20 < MIN_DOLLAR_VOL) return null;
    const rel = last.c / d[d.length - 1 - LOOKBACK].c / ndxRatio - 1;
    return { bybit: x.symbol, symbol: ccxtSymbol(x.baseCoin), ticker: x.underlyingTicker, name: x.fullName || x.displayName, rel, v20, close: last.c };
  });
  const ranked = rows.filter(Boolean).sort((a, b) => b.rel - a.rel);
  return { ranked, top: ranked.slice(0, TOP_N), ndxDate: new Date(lastNdx.t * 1000).toISOString().slice(0, 10), universe: list.length };
}

async function openTradesOf() {
  const { rows } = await pool.query(`SELECT * FROM trades WHERE strategy_name=$1 AND status='open' ORDER BY id`, [STRATEGY_NAME]);
  return rows;
}

async function portfolioValue(prices, bybitOf) {
  const { rows } = await pool.query(
    `SELECT COALESCE(SUM(pnl),0) AS pnl FROM trades WHERE strategy_name=$1 AND status='closed'`, [STRATEGY_NAME]);
  const open = await openTradesOf();
  let unreal = 0;
  for (const t of open) {
    const px = prices.get(bybitOf(t.symbol)) || parseFloat(t.entry_price);
    unreal += (px - parseFloat(t.entry_price)) * parseFloat(t.quantity);
  }
  return { nav: CAPITAL + parseFloat(rows[0].pnl) + unreal, open };
}

const bybitOf = (ccxt) => ccxt.replace('/USDT:USDT', 'USDT');

/** Troca mensal: devolve um resumo, ou null se ainda não for altura */
async function rebalance({ force = false } = {}) {
  const runner = require('./runner'); // lazy: o runner também importa este módulo
  await ensureTable();
  const ny = nyParts();
  const done = await pool.query(`SELECT 1 FROM portfolio_rebalances WHERE strategy_name=$1 AND period=$2`, [STRATEGY_NAME, ny.month]);
  if (done.rows.length && !force) return null;
  // só depois do fecho (16:15 ET) de um dia em que a bolsa abriu
  if (!force && (['Sat', 'Sun'].includes(ny.weekday) || ny.hour * 60 + ny.minute < 16 * 60 + 15)) return null;

  const { top, ndxDate, universe, ranked } = await computeRanking();
  lastState.ranking = ranked.slice(0, 40);
  if (!force && ndxDate !== ny.date) return null; // feriado: o último fecho não é de hoje
  if (top.length < TOP_N) throw new Error(`só ${top.length} ações elegíveis`);

  const prices = await bybitPrices();
  const { nav, open } = await portfolioValue(prices, bybitOf);
  const target = nav / TOP_N;
  const want = new Map(top.map((x, i) => [x.symbol, { ...x, rank: i + 1 }]));
  const meta = (extra) => ({ paper: true, rebalance: ny.month, ...extra });
  const log = { out: [], in: [], trimmed: [], added: [] };

  // 1) fecha as que saíram
  for (const t of open.filter((t) => !want.has(t.symbol))) {
    const px = prices.get(bybitOf(t.symbol)) || parseFloat(t.entry_price);
    await runner.closeTrade(t.id, px);
    await pool.query(`UPDATE trades SET metadata = COALESCE(metadata,'{}'::jsonb) || $1::jsonb WHERE id=$2`,
      [JSON.stringify({ closeReason: `saiu do top ${TOP_N} (troca ${ny.month})` }), t.id]);
    log.out.push(t.symbol);
  }
  // 2) ajusta as que ficam ao peso-alvo
  const kept = new Map();
  for (const t of open.filter((t) => want.has(t.symbol))) {
    if (!kept.has(t.symbol)) kept.set(t.symbol, []);
    kept.get(t.symbol).push(t);
  }
  for (const [sym, trades] of kept) {
    const w0 = want.get(sym);
    for (const t of trades) {
      await pool.query(`UPDATE trades SET metadata = COALESCE(metadata,'{}'::jsonb) || $1::jsonb WHERE id=$2`,
        [JSON.stringify({ rank: w0.rank, rel6m: w0.rel }), t.id]);
    }
    const px = prices.get(bybitOf(sym));
    if (!px) continue;
    const value = trades.reduce((a, t) => a + parseFloat(t.quantity) * px, 0);
    if (value > target * (1 + BAND)) {
      // corta o excesso, do trade mais recente para o mais antigo
      let excess = value - target;
      for (const t of [...trades].reverse()) {
        if (excess <= 0) break;
        const v = parseFloat(t.quantity) * px;
        if (v <= excess + 1e-9) { await runner.closeTrade(t.id, px); excess -= v; }
        else { await runner.partialCloseTrade(t.id, px, excess / v); excess = 0; }
      }
      log.trimmed.push(sym);
    } else if (value < target * (1 - BAND)) {
      const w = want.get(sym);
      await runner.openTrade(STRATEGY_NAME, sym, 'long', px, (target - value) / px,
        meta({ reason: 'reforço até ao peso-alvo', rank: w.rank, rel6m: w.rel, topup: true }));
      log.added.push(sym);
    }
  }
  // 3) abre as que entraram
  for (const [sym, w] of want) {
    if (kept.has(sym)) continue;
    const px = prices.get(w.bybit);
    if (!px) { console.warn(`[${STRATEGY_NAME}] sem preço Bybit de ${w.bybit}`); continue; }
    await runner.openTrade(STRATEGY_NAME, sym, 'long', px, target / px,
      meta({ reason: `entrou no top ${TOP_N} (6 meses vs Nasdaq 100)`, rank: w.rank, rel6m: w.rel, ticker: w.ticker }));
    log.in.push(sym);
  }
  const details = { ndxDate, universe, target, top: top.map((x, i) => ({ rank: i + 1, symbol: x.symbol, ticker: x.ticker, rel6m: x.rel })), ...log };
  await pool.query(
    `INSERT INTO portfolio_rebalances (strategy_name, period, nav, details) VALUES ($1,$2,$3,$4)
     ON CONFLICT (strategy_name, period) DO UPDATE SET done_at=NOW(), nav=$3, details=$4`,
    [STRATEGY_NAME, ny.month, nav, JSON.stringify(details)]);
  lastState.lastRebalance = { period: ny.month, nav, ...log, at: new Date().toISOString() };
  console.log(`[${STRATEGY_NAME}] troca ${ny.month}: valor ${nav.toFixed(2)} USDT, saíram ${log.out.length}, entraram ${log.in.length}, cortadas ${log.trimmed.length}, reforçadas ${log.added.length}`);
  return details;
}

async function run(opts = {}) {
  if (running) return null;
  running = true;
  try {
    lastState.lastCheck = new Date().toISOString();
    const r = await rebalance(opts);
    lastState.message = r ? 'troca feita' : 'ainda não é altura da troca mensal';
    return r;
  } catch (err) {
    lastState.message = `erro: ${err.message}`;
    console.warn(`[${STRATEGY_NAME}] ${err.message}`);
    return null;
  } finally {
    running = false;
  }
}

// Ranking atual para a página (cache de 3h; o cálculo pede ~230 séries ao Yahoo)
let rankingCache = { at: 0, data: null, pending: null };
async function getRanking() {
  if (rankingCache.data && Date.now() - rankingCache.at < 3 * 3600 * 1000) return rankingCache.data;
  if (!rankingCache.pending) {
    rankingCache.pending = computeRanking()
      .then((r) => {
        rankingCache.data = { ndxDate: r.ndxDate, universe: r.universe, eligible: r.ranked.length, updatedAt: new Date().toISOString(),
          ranked: r.ranked.slice(0, 40).map((x, i) => ({ rank: i + 1, symbol: x.symbol, bybit: x.bybit, ticker: x.ticker, name: x.name, rel6m: x.rel, v20: x.v20, close: x.close })) };
        rankingCache.at = Date.now();
        return rankingCache.data;
      })
      .finally(() => { rankingCache.pending = null; });
  }
  return rankingCache.pending;
}

/** Próxima troca: 1.º dia útil do mês (sem contar feriados dos EUA), depois das 16:15 de Nova Iorque */
function nextRebalanceDate(doneThisMonth) {
  const ny = nyParts();
  let [y, m, d] = ny.date.split('-').map(Number);
  if (doneThisMonth) { m += 1; if (m > 12) { m = 1; y += 1; } d = 1; }
  // ainda por fazer e o dia de hoje já passou a hora (feriado nos EUA): conta a partir de amanhã
  else if (ny.hour * 60 + ny.minute >= 17 * 60 + 40) d += 1;
  const dim = new Date(Date.UTC(y, m, 0)).getUTCDate();
  if (d > dim) { d = 1; m += 1; if (m > 12) { m = 1; y += 1; } }
  for (;;) {
    const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    if (wd !== 0 && wd !== 6) break;
    d += 1;
  }
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** Estado para a API: posições ao preço atual, valor da carteira e histórico de trocas */
async function getState() {
  await ensureTable();
  const prices = await bybitPrices();
  const { nav, open } = await portfolioValue(prices, bybitOf);
  const bySym = new Map();
  for (const t of open) {
    const px = prices.get(bybitOf(t.symbol)) || parseFloat(t.entry_price);
    const s = bySym.get(t.symbol) || { symbol: t.symbol, qty: 0, cost: 0, value: 0, rank: t.metadata?.rank ?? null, rel6m: t.metadata?.rel6m ?? null };
    s.rank = t.metadata?.rank ?? s.rank; s.rel6m = t.metadata?.rel6m ?? s.rel6m; s.openedAt = s.openedAt || t.opened_at;
    s.qty += parseFloat(t.quantity); s.cost += parseFloat(t.quantity) * parseFloat(t.entry_price); s.value += parseFloat(t.quantity) * px; s.price = px;
    bySym.set(t.symbol, s);
  }
  const positions = [...bySym.values()].map((s) => ({ ...s, pnlPct: (s.value / s.cost - 1) * 100, weightPct: (s.value / nav) * 100 }))
    .sort((a, b) => b.value - a.value);
  const { rows } = await pool.query(`SELECT period, done_at, nav, details FROM portfolio_rebalances WHERE strategy_name=$1 ORDER BY done_at DESC LIMIT 24`, [STRATEGY_NAME]);
  const invested = positions.reduce((a, p) => a + p.value, 0);
  const doneThisMonth = rows.some((r) => r.period === nyParts().month);
  return { nextRebalance: nextRebalanceDate(doneThisMonth), strategy: STRATEGY_NAME, capital: CAPITAL, nav, returnPct: (nav / CAPITAL - 1) * 100, invested, cash: nav - invested, positions, rebalances: rows, ...lastState };
}

module.exports = { STRATEGY_NAME, run, getState, computeRanking, getRanking };
