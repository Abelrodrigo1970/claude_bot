// Rompimento líquido · LONG — "versão B" do estudo de pumps de 09/11.
// Avaliada a cada 15 min (gestão de SL/TP), mas o sinal vem só da última vela
// de 30m FECHADA (context.signalCandles, ver signalCandles em runner.js).
//
// Entrada (todas na vela de 30m que acabou de fechar) — regras de 29/12/2026:
//   - volume 24h ≥ $40M (soma volume × fecho das 48 velas, incluindo esta)
//   - fecho acima do máximo dos 21 dias anteriores (1008 velas, sem esta)
//   - vela a subir ≥ 1,5% (fecho vs. abertura)
//   - volume da vela ≥ 5× a média das 48 velas anteriores
//   - RSI(14) 30m ≥ 75
// Uma entrada por moeda a cada 24h; só nos primeiros 14 min depois do fecho
// da vela (o cron de 15m corre ~:03/:33 logo a seguir aos fechos de 30m).
//
// Saídas: SL 20% no runner (na entrada depois de +12%, candleStops) · tudo a
// +45% (sinal close_long) · fecho às 48h. Sem fecho parcial.
//
// Backtest 29/12/2026 (~/claude/projetos/backtest-dados/lb: velas 30m Bybit
// 12/2024–12/2026, 462 perps cripto, custos 0,2%, funding real, $100/trade):
// regras antigas (7d, 3×, $50M, +8%, 30% a +10%) +1 706, DD 431, 5/9 trimestres
// positivos; estas +1 948, DD 206, PF 1,61, 9/9 trimestres positivos (2025 +959,
// 2026 +989), entradas ao acaso com as mesmas saídas +263. Vizinhos estáveis
// (14–30d, 3–6×, $35–75M); com $30M cai para +1 071 (moedas 30–40M perdem).
//
// Estudo 1/01–8/11/2026 (bc/pump no scratchpad da sessão; velas Bybit 15m de
// 733 moedas, entrada na abertura seguinte, stop dentro da vela 15m, comissões
// e funding, $100/trade): 483 trades, +1 780, PF 1,80, drawdown 136, jan–jun
// +1 216 · jul–nov +564; sem as 10 melhores moedas +866. 55% dos trades
// chegam a +10% (mediana 4h), 18% a +40%.
const { RSI } = require('technicalindicators');

const STRATEGY_NAME = 'LiquidBreakoutLong';

const BAR_MS = 30 * 60 * 1000;
const BARS_24H = 48;
const BARS_LOOKBACK = 21 * 48; // 21 dias de velas de 30m
const MIN_TURNOVER_24H = 40e6;
const MIN_BAR_RISE = 0.015;
const MIN_VOLUME_RATIO = 5;
const MIN_RSI = 75;
const FINAL_TP_PCT = 0.45;
const ENTRY_WINDOW_MS = 14 * 60 * 1000;

// símbolo → início da vela 30m em que entrou (cooldown de 24h). Em memória:
// um restart pode repetir uma entrada, mas o runner não empilha posições.
const lastEntryBar = new Map();

function evaluateBar(candles30m, now = Date.now()) {
  const closed = (candles30m || []).filter((c) => +c.time + BAR_MS <= now);
  if (closed.length < BARS_LOOKBACK + 30) return { ok: false, reason: 'histórico 30m insuficiente' };
  const last = closed.length - 1;
  const bar = closed[last];
  if (now - (+bar.time + BAR_MS) > ENTRY_WINDOW_MS) return { ok: false, reason: 'fora da janela de entrada (fecho da vela 30m)' };

  const quote = closed.map((c) => c.volume * c.close);
  const turnover24h = quote.slice(last - BARS_24H + 1).reduce((a, b) => a + b, 0);
  if (turnover24h < MIN_TURNOVER_24H) return { ok: false, reason: `volume 24h $${(turnover24h / 1e6).toFixed(0)}M < $40M` };

  let highLb = -Infinity;
  for (let k = last - BARS_LOOKBACK; k < last; k++) if (closed[k].high > highLb) highLb = closed[k].high;
  const breakout = bar.close / highLb - 1;
  if (!(breakout > 0)) return { ok: false, reason: `abaixo do máximo de 21 dias (${(breakout * 100).toFixed(1)}%)`, turnover24h };

  const barRise = bar.close / bar.open - 1;
  if (barRise < MIN_BAR_RISE) return { ok: false, reason: `vela +${(barRise * 100).toFixed(1)}% < 1,5%`, turnover24h, breakout };

  const prev = quote.slice(last - BARS_24H, last);
  const avg = prev.reduce((a, b) => a + b, 0) / prev.length;
  const volumeRatio = avg > 0 ? quote[last] / avg : 0;
  if (volumeRatio < MIN_VOLUME_RATIO) return { ok: false, reason: `volume ${volumeRatio.toFixed(1)}× < 5×`, turnover24h, breakout, barRise };

  const rsi = RSI.calculate({ period: 14, values: closed.map((c) => c.close) }).at(-1);
  if (!(rsi >= MIN_RSI)) return { ok: false, reason: `RSI ${rsi?.toFixed(1)} < 75`, turnover24h, breakout, barRise, volumeRatio };

  return { ok: true, barStart: +bar.time, turnover24h, breakout, barRise, volumeRatio, rsi };
}

function generateSignal(candles, currentPosition = null, context = {}) {
  if (currentPosition === 'long') {
    const pnlPct = context.unrealizedPnlPct;
    if (pnlPct != null && pnlPct >= FINAL_TP_PCT) {
      return { signal: 'close_long', reason: `TP ${(pnlPct * 100).toFixed(1)}% ≥ 45% — fecha o resto`, indicators: { pnlPct } };
    }
    return { signal: 'hold', reason: 'Mantém long — SL 20% (na entrada depois de +12%) · tudo a +45% · fecho às 48h', indicators: { pnlPct: pnlPct ?? null } };
  }
  if (currentPosition) {
    return { signal: 'hold', reason: `Posição ${currentPosition} — esta estratégia só gere longs`, indicators: {} };
  }

  const ev = evaluateBar(context.signalCandles);
  const indicators = {
    turnover24h: ev.turnover24h ?? null,
    breakout21d: ev.breakout ?? null,
    barRise: ev.barRise ?? null,
    volumeRatio: ev.volumeRatio ?? null,
    rsi: ev.rsi ?? null,
  };
  if (!ev.ok) return { signal: 'hold', reason: ev.reason, indicators };

  const prevBar = context.symbol ? lastEntryBar.get(context.symbol) : undefined;
  if (prevBar != null && ev.barStart - prevBar < 24 * 60 * 60 * 1000) {
    return { signal: 'hold', reason: 'já entrou nas últimas 24h', indicators };
  }
  if (context.symbol) lastEntryBar.set(context.symbol, ev.barStart);

  return {
    signal: 'long',
    reason: `Rompe máx 21d (+${(ev.breakout * 100).toFixed(1)}%) · vela +${(ev.barRise * 100).toFixed(1)}% · volume ${ev.volumeRatio.toFixed(0)}× · RSI ${ev.rsi.toFixed(0)} · $${(ev.turnover24h / 1e6).toFixed(0)}M/24h — SL 20% (entrada após +12%) · +45% · 48h`,
    indicators,
  };
}

/**
 * Moedas excluídas do LiquidBreakout (23/12/2026): as 66 que perderam com ≥3 trades no backtest de
 * 20/12/2024 a 23/12/2026 (845 perpétuos Bybit, velas 15m, custos 0,2%, funding real). Teste fora da
 * amostra (2025 → 2026): as que perderam em 2025 deram −0,37 USD/trade em 2026, contra +2,30 nas que
 * ganharam (p = 0,02). É lista de exclusão, não de inclusão, porque as moedas novas fizeram mais de
 * metade do lucro de 2026.
 */
const EXCLUDED_SYMBOLS = new Set([
  'EVAAUSDT', 'ZETAUSDT', 'WLFIUSDT', 'ASTERUSDT', 'FLOCKUSDT', 'INJUSDT', 'JUPUSDT', 'ENAUSDT',
  'SPXUSDT', 'ZROUSDT', 'ESPORTSUSDT', 'AAVEUSDT', 'SOLAYERUSDT', 'SHIB1000USDT', 'CHILLGUYUSDT', 'MEWUSDT',
  'REDUSDT', 'TRXUSDT', 'OPUSDT', 'ACTUSDT', 'AIXBTUSDT', 'SOLUSDT', 'CRVUSDT', 'TIAUSDT',
  'WUSDT', 'ETHFIUSDT', 'MNTUSDT', 'NEARUSDT', 'JELLYJELLYUSDT', 'SAHARAUSDT', 'GRIFFAINUSDT', 'NOTUSDT',
  'MASKUSDT', 'BANUSDT', 'ARCUSDT', 'ALPINEUSDT', 'ONDOUSDT', 'ZENUSDT', 'RIVERUSDT', '1000PEPEUSDT',
  'GALAUSDT', 'LINKUSDT', 'XRPUSDT', 'SANDUSDT', 'ETCUSDT', 'STOUSDT', 'ENJUSDT', 'ONTUSDT',
  'DOTUSDT', 'WIFUSDT', 'CAKEUSDT', 'BANKUSDT', 'XMRUSDT', 'MERLUSDT', 'BNBUSDT', 'SEIUSDT',
  'APTUSDT', 'ADAUSDT', 'BCHUSDT', 'MOVEUSDT', 'ALGOUSDT', 'TAOUSDT', 'STRKUSDT', 'VELVETUSDT',
  'SIRENUSDT', 'BARDUSDT',
]);

// o runner usa símbolos ccxt (BTC/USDT:USDT); a lista está no formato Bybit (BTCUSDT)
const isExcluded = (symbol) => EXCLUDED_SYMBOLS.has(String(symbol).replace(':USDT', '').replace('/', ''));

module.exports = { STRATEGY_NAME, FINAL_TP_PCT, generateSignal, evaluateBar, EXCLUDED_SYMBOLS, isExcluded };
