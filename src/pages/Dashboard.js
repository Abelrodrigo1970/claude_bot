import React, { useEffect, useState, useCallback } from 'react';
import axios from 'axios';
import { AreaChart, Area, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid } from 'recharts';
import { format } from 'date-fns';

// O dashboard conta a partir desta data (dia 0), como se a app tivesse começado aí.
// Para recomeçar noutro dia, basta mudar esta constante (AAAA-MM-DD, dia de Lisboa).
const DASHBOARD_START = '2026-12-22';

const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };
const lisbonDay = (iso) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Europe/Lisbon' });

export default function Dashboard() {
  const [strategies, setStrategies] = useState([]);
  const [periodTrades, setPeriodTrades] = useState([]);
  const [trades, setTrades] = useState([]);
  const [signals, setSignals] = useState([]);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);

  const load = useCallback(async () => {
    const safe = async (fn, setter) => {
      try { setter((await fn()).data); } catch { /* BD pode não estar configurada ainda */ }
    };
    await Promise.all([
      safe(() => axios.get('/api/strategies'),      setStrategies),
      safe(() => axios.get(`/api/trades?from=${DASHBOARD_START}&dateField=opened&limit=5000`), setPeriodTrades),
      safe(() => axios.get('/api/trades?limit=50'),  setTrades),
      safe(() => axios.get('/api/signals?limit=50'), setSignals),
    ]);
    setLoading(false);
  }, []);

  useEffect(() => { load(); const id = setInterval(load, 30000); return () => clearInterval(id); }, [load]);

  const handleRun = async () => {
    setRunning(true);
    try { await axios.post('/api/run'); await load(); }
    finally { setRunning(false); }
  };

  // O dashboard reflete só as estratégias ligadas à Bybit (enabled=true) —
  // as "só estudo" continuam a gerar trades de papel, mas não entram aqui.
  const activeNames = new Set(strategies.filter(s => s.enabled).map(s => s.name));
  // Só trades abertos desde DASHBOARD_START
  const periodActive = periodTrades.filter(t => activeNames.has(t.strategy_name));
  const activeTrades = trades.filter(t => activeNames.has(t.strategy_name) && lisbonDay(t.opened_at) >= DASHBOARD_START).slice(0, 5);
  const activeSignals = signals.filter(s => activeNames.has(s.strategy_name) && lisbonDay(s.created_at) >= DASHBOARD_START).slice(0, 5);

  const closed = periodActive.filter(t => t.status === 'closed' && t.closed_at);
  const totalPnl = closed.reduce((acc, t) => acc + num(t.pnl), 0);
  const totalTrades = periodActive.length;
  const openTrades = periodActive.filter(t => t.status === 'open').length;
  const avgWinRate = closed.length ? closed.filter(t => num(t.pnl) > 0).length / closed.length * 100 : 0;

  // Curva acumulada por dia de fecho (Lisboa), a partir de 0 no dia de início
  const byDay = {};
  for (const t of closed) {
    const d = lisbonDay(t.closed_at);
    byDay[d] = (byDay[d] || 0) + num(t.pnl);
  }
  let cumulative = 0;
  const chartData = [{ date: DASHBOARD_START, pnl: 0, cumulative: 0 }];
  for (const d of Object.keys(byDay).sort()) {
    cumulative += byDay[d];
    if (d === DASHBOARD_START) { chartData[0] = { date: d, pnl: byDay[d], cumulative: parseFloat(cumulative.toFixed(4)) }; continue; }
    chartData.push({ date: d, pnl: byDay[d], cumulative: parseFloat(cumulative.toFixed(4)) });
  }
  const startLabel = DASHBOARD_START.split('-').reverse().join('/');

  const signalColor = (type) => {
    if (type?.includes('long') || type === 'flip_to_long') return 'long';
    if (type?.includes('short') || type === 'flip_to_short') return 'short';
    if (type?.includes('flip')) return 'flip';
    return 'hold';
  };

  if (loading) return <div className="loading"><div className="spinner" /><span>A carregar...</span></div>;

  return (
    <div>
      <div className="page-header">
        <div>
          <div className="page-title">Dashboard</div>
          <div className="page-sub">Desde {startLabel} · estratégias com ordens reais · atualiza a cada 30s</div>
        </div>
        <button className="btn btn-primary" onClick={handleRun} disabled={running}>
          {running ? '⏳ A executar...' : '▶ Executar Agora'}
        </button>
      </div>

      {/* STAT CARDS */}
      <div className="grid-4">
        <div className="card">
          <div className="card-title">PnL Total</div>
          <div className={`stat-value ${totalPnl >= 0 ? 'green' : 'red'}`}>
            {totalPnl >= 0 ? '+' : ''}{totalPnl.toFixed(4)} USDT
          </div>
          <div className="stat-label">Fechados desde {startLabel}</div>
        </div>
        <div className="card">
          <div className="card-title">Win Rate</div>
          <div className={`stat-value ${avgWinRate >= 50 ? 'green' : 'yellow'}`}>
            {avgWinRate.toFixed(1)}%
          </div>
          <div className="stat-label">{closed.length} trades fechados</div>
        </div>
        <div className="card">
          <div className="card-title">Trades Totais</div>
          <div className="stat-value blue">{totalTrades}</div>
          <div className="stat-label">{openTrades} abertos agora</div>
        </div>
        <div className="card">
          <div className="card-title">Estratégias Ativas</div>
          <div className="stat-value green">{activeNames.size}</div>
          <div className="stat-label">A monitorizar 24/7</div>
        </div>
      </div>

      {/* PNL CHART */}
      <div className="card" style={{ marginBottom: 20 }}>
        <div className="card-title">Curva de Capital (PnL acumulado desde {startLabel})</div>
        {chartData.length <= 1 && closed.length === 0 ? (
          <div className="empty">Sem dados ainda. Aguarda a primeira operação.</div>
        ) : (
          <ResponsiveContainer width="100%" height={220}>
            <AreaChart data={chartData} margin={{ top: 10, right: 10, left: 0, bottom: 0 }}>
              <defs>
                <linearGradient id="pnlGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#00d4a0" stopOpacity={0.3} />
                  <stop offset="95%" stopColor="#00d4a0" stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="#252836" />
              <XAxis dataKey="date" tick={{ fill: '#64748b', fontSize: 11 }} tickFormatter={v => v.split('-').reverse().slice(0, 2).join('/')} />
              <YAxis tick={{ fill: '#64748b', fontSize: 11 }} />
              <Tooltip
                contentStyle={{ background: '#13161e', border: '1px solid #252836', borderRadius: 8, fontSize: 12 }}
                labelStyle={{ color: '#64748b' }}
                formatter={(v) => [`${v.toFixed(4)} USDT`]}
              />
              <Area type="monotone" dataKey="cumulative" stroke="#00d4a0" strokeWidth={2} fill="url(#pnlGrad)" />
            </AreaChart>
          </ResponsiveContainer>
        )}
      </div>

      <div className="grid-2">
        {/* ÚLTIMOS TRADES */}
        <div className="card">
          <div className="card-title">Últimos Trades</div>
          {activeTrades.length === 0 ? (
            <div className="empty">Sem trades ainda</div>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr><th>Par</th><th>Side</th><th>Entrada</th><th>PnL</th><th>Status</th></tr>
                </thead>
                <tbody>
                  {activeTrades.map(t => (
                    <tr key={t.id}>
                      <td>{t.symbol.split('/')[0]}</td>
                      <td><span className={`badge badge-${t.side}`}>{t.side}</span></td>
                      <td>{parseFloat(t.entry_price).toFixed(5)}</td>
                      <td className={parseFloat(t.pnl) >= 0 ? 'green' : 'red'}>
                        {t.pnl ? `${parseFloat(t.pnl) >= 0 ? '+' : ''}${parseFloat(t.pnl).toFixed(4)}` : '—'}
                      </td>
                      <td><span className={`badge badge-${t.status}`}>{t.status}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* ÚLTIMOS SINAIS */}
        <div className="card">
          <div className="card-title">Últimos Sinais</div>
          {activeSignals.length === 0 ? (
            <div className="empty">Sem sinais ainda</div>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr><th>Estratégia</th><th>Sinal</th><th>Preço</th><th>Hora</th></tr>
                </thead>
                <tbody>
                  {activeSignals.map(s => (
                    <tr key={s.id}>
                      <td className="muted">{s.strategy_name}</td>
                      <td>
                        <span className={`signal-dot ${signalColor(s.signal_type)}`} />
                        <span className={`badge badge-${signalColor(s.signal_type)}`}>{s.signal_type}</span>
                      </td>
                      <td>{parseFloat(s.price).toFixed(5)}</td>
                      <td className="muted">{format(new Date(s.created_at), 'HH:mm dd/MM')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
