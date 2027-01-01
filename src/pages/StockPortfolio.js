import React, { useEffect, useState, useCallback } from 'react';
import axios from 'axios';

// Carteira StockTop20_6M (só papel): posições, pesos, trocas mensais e ranking atual.

const STRATEGY = 'StockTop20_6M';

function fmtPx(v) {
  if (v == null) return '—';
  const n = parseFloat(v);
  if (n >= 1000) return n.toFixed(2);
  if (n >= 10) return n.toFixed(2);
  if (n >= 1) return n.toFixed(3);
  return n.toPrecision(4);
}
const usd = (v) => (v == null ? '—' : `${parseFloat(v).toLocaleString('pt-PT', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USDT`);
const base = (sym) => String(sym || '').replace('/USDT:USDT', '').replace(/USDT$/, '');
const tv = (ticker) => `https://www.tradingview.com/chart/?symbol=${encodeURIComponent(ticker)}`;
const dayPt = (iso) => (iso ? new Date(iso).toLocaleDateString('pt-PT', { day: '2-digit', month: '2-digit', year: 'numeric' }) : '—');

function Pct({ v, digits = 2 }) {
  if (v == null || Number.isNaN(parseFloat(v))) return <span className="muted">—</span>;
  const n = parseFloat(v);
  const cls = n > 0 ? 'green' : n < 0 ? 'red' : 'muted';
  return <span className={cls}>{n > 0 ? '+' : ''}{n.toFixed(digits)}%</span>;
}

function WeightBar({ pct }) {
  const w = Math.max(0, Math.min(100, (pct / 10) * 100)); // escala: 10% = barra cheia
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
      <div style={{ width: 80, height: 6, background: 'var(--bg3)', borderRadius: 3, overflow: 'hidden' }}>
        <div style={{ width: `${w}%`, height: '100%', background: 'var(--blue)' }} />
      </div>
      <span>{pct.toFixed(1)}%</span>
    </div>
  );
}

export default function StockPortfolio() {
  const [state, setState] = useState(null);
  const [ranking, setRanking] = useState(null);
  const [closed, setClosed] = useState([]);
  const [loading, setLoading] = useState(false);
  const [rankLoading, setRankLoading] = useState(false);
  const [error, setError] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [s, c] = await Promise.all([
        axios.get('/api/stock-top20'),
        axios.get('/api/trades', { params: { strategy: STRATEGY, status: 'closed', limit: 500 } }),
      ]);
      setState(s.data);
      setClosed(c.data);
    } catch (err) {
      setError(err.response?.data?.error || err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  const loadRanking = useCallback(async () => {
    setRankLoading(true);
    try {
      const { data } = await axios.get('/api/stock-top20/ranking');
      setRanking(data);
    } catch { /* o ranking é opcional */ } finally {
      setRankLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
    loadRanking();
    const id = setInterval(load, 60 * 1000);
    return () => clearInterval(id);
  }, [load, loadRanking]);

  const positions = state?.positions || [];
  const held = new Set(positions.map((p) => p.symbol));
  const realized = closed.reduce((a, t) => a + parseFloat(t.pnl || 0), 0);
  const unreal = positions.reduce((a, p) => a + (p.value - p.cost), 0);
  const thStyle = { whiteSpace: 'nowrap' };

  return (
    <div>
      <div className="page-header">
        <div>
          <div className="page-title">Carteira de ações · Top 20 (6 meses)</div>
          <div className="page-sub">
            Só em papel · as 20 ações dos EUA da Bybit que mais subiram em 6 meses contra o Nasdaq 100, com o mesmo peso ·
            troca no 1.º dia de bolsa de cada mês, depois do fecho de Nova Iorque · atualiza a cada minuto
            {loading && <span className="muted"> · a atualizar...</span>}
          </div>
        </div>
        <button className="btn btn-ghost" onClick={() => { load(); loadRanking(); }} disabled={loading}>↻ Atualizar</button>
      </div>

      {error && <div className="card red" style={{ marginBottom: 16 }}>Erro: {error}</div>}

      <div className="grid-4">
        <div className="card">
          <div className="card-title">Valor da carteira</div>
          <div className={`stat-value ${(state?.returnPct ?? 0) >= 0 ? 'green' : 'red'}`}>{state ? usd(state.nav) : '—'}</div>
          <div className="stat-label">
            {state ? <><Pct v={state.returnPct} /> desde o início (capital {usd(state.capital)})</> : '—'}
          </div>
        </div>
        <div className="card">
          <div className="card-title">Resultado</div>
          <div className={`stat-value ${realized + unreal >= 0 ? 'green' : 'red'}`}>{usd(realized + unreal)}</div>
          <div className="stat-label">fechado {usd(realized)} · em aberto {usd(unreal)}</div>
        </div>
        <div className="card">
          <div className="card-title">Posições</div>
          <div className="stat-value blue">{positions.length}</div>
          <div className="stat-label">investido {usd(state?.invested)} · caixa {usd(state?.cash)}</div>
        </div>
        <div className="card">
          <div className="card-title">Próxima troca</div>
          <div className="stat-value">{state?.nextRebalance ? dayPt(state.nextRebalance) : '—'}</div>
          <div className="stat-label">depois das 16:15 de Nova Iorque (21:15 em Lisboa); feriados nos EUA adiam</div>
        </div>
      </div>

      <div className="card" style={{ marginBottom: 20 }}>
        <div className="card-title">Posições</div>
        {!positions.length ? (
          <div className="muted" style={{ padding: 12 }}>
            Ainda sem posições: a primeira compra é na próxima troca ({state?.nextRebalance ? dayPt(state.nextRebalance) : '—'}).
            Em baixo está o ranking atual — se não mudar até lá, são estas as 20 que entram.
          </div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th style={thStyle}>Lugar</th><th style={thStyle}>Ação</th><th style={thStyle}>Peso</th><th style={thStyle}>Valor</th>
                  <th style={thStyle}>Resultado</th><th style={thStyle}>Entrada média</th><th style={thStyle}>Preço</th>
                  <th style={thStyle}>6m vs Nasdaq</th><th style={thStyle}>Desde</th><th>Gráfico</th>
                </tr>
              </thead>
              <tbody>
                {positions.map((p) => (
                  <tr key={p.symbol}>
                    <td className="muted">{p.rank ?? '—'}</td>
                    <td><strong>{base(p.symbol)}</strong></td>
                    <td><WeightBar pct={p.weightPct} /></td>
                    <td>{usd(p.value)}</td>
                    <td><Pct v={p.pnlPct} /></td>
                    <td>{fmtPx(p.cost / p.qty)}</td>
                    <td>{fmtPx(p.price)}</td>
                    <td><Pct v={p.rel6m != null ? p.rel6m * 100 : null} digits={0} /></td>
                    <td className="muted">{dayPt(p.openedAt)}</td>
                    <td><a className="tv-link" href={tv(base(p.symbol))} target="_blank" rel="noopener noreferrer">TradingView ↗</a></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="grid-2">
        <div className="card">
          <div className="card-title">Trocas</div>
          {!(state?.rebalances || []).length ? (
            <div className="muted" style={{ padding: 12 }}>Ainda não houve trocas.</div>
          ) : (
            <div className="table-wrap">
              <table>
                <thead><tr><th>Mês</th><th>Data</th><th>Valor</th><th>Saíram</th><th>Entraram</th><th>Acertos</th></tr></thead>
                <tbody>
                  {state.rebalances.map((r) => {
                    const d = r.details || {};
                    return (
                      <tr key={r.period}>
                        <td><strong>{r.period}</strong></td>
                        <td className="muted">{dayPt(r.done_at)}</td>
                        <td>{usd(r.nav)}</td>
                        <td className="red" style={{ fontSize: 12 }}>{(d.out || []).map(base).join(', ') || '—'}</td>
                        <td className="green" style={{ fontSize: 12 }}>{(d.in || []).map(base).join(', ') || '—'}</td>
                        <td className="muted" style={{ fontSize: 12 }}>
                          {(d.trimmed || []).length ? `cortadas: ${(d.trimmed).map(base).join(', ')}` : ''}
                          {(d.trimmed || []).length && (d.added || []).length ? ' · ' : ''}
                          {(d.added || []).length ? `reforçadas: ${(d.added).map(base).join(', ')}` : ''}
                          {!(d.trimmed || []).length && !(d.added || []).length ? '—' : ''}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="card">
          <div className="card-title">Trades fechados</div>
          {!closed.length ? (
            <div className="muted" style={{ padding: 12 }}>Ainda sem trades fechados.</div>
          ) : (
            <div className="table-wrap" style={{ maxHeight: 420, overflowY: 'auto' }}>
              <table>
                <thead><tr><th>Ação</th><th>Fecho</th><th>Entrada</th><th>Saída</th><th>Resultado</th><th>P&L</th></tr></thead>
                <tbody>
                  {closed.map((t) => (
                    <tr key={t.id}>
                      <td><strong>{base(t.symbol)}</strong>{t.metadata?.parentTradeId ? <span className="muted" style={{ fontSize: 11 }}> corte</span> : null}</td>
                      <td className="muted">{dayPt(t.closed_at)}</td>
                      <td>{fmtPx(t.entry_price)}</td>
                      <td>{fmtPx(t.exit_price)}</td>
                      <td><Pct v={t.pnl_pct} /></td>
                      <td className={parseFloat(t.pnl) >= 0 ? 'green' : 'red'}>{parseFloat(t.pnl).toFixed(2)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      <div className="card">
        <div className="card-title">
          Ranking atual (top 40)
          {ranking && <span className="muted" style={{ fontWeight: 400, marginLeft: 8, fontSize: 12 }}>
            fecho de {dayPt(ranking.ndxDate)} · {ranking.eligible} de {ranking.universe} ações elegíveis · cálculo às {new Date(ranking.updatedAt).toLocaleTimeString('pt-PT')}
          </span>}
        </div>
        {!ranking ? (
          <div className="muted" style={{ padding: 12 }}>{rankLoading ? 'A calcular o ranking (cerca de 1 minuto na primeira vez)...' : 'Sem ranking.'}</div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Lugar</th><th>Ação</th><th>Empresa</th><th>6m vs Nasdaq</th><th>Fecho</th><th>Volume médio (bolsa)</th><th>Na carteira</th></tr></thead>
              <tbody>
                {ranking.ranked.map((r) => (
                  <tr key={r.symbol} style={r.rank > 20 ? { opacity: 0.6 } : null}>
                    <td className="muted">{r.rank}</td>
                    <td><strong>{base(r.symbol)}</strong>{r.ticker && r.ticker !== base(r.symbol) ? <span className="muted" style={{ fontSize: 11 }}> ({r.ticker})</span> : null}</td>
                    <td className="muted" style={{ fontSize: 12 }}>{r.name}</td>
                    <td><Pct v={r.rel6m * 100} digits={0} /></td>
                    <td>{fmtPx(r.close)}</td>
                    <td className="muted">{(r.v20 / 1e6).toFixed(0)} M$</td>
                    <td>{held.has(r.symbol) ? <span className="badge badge-open">sim</span> : r.rank <= 20 ? <span className="muted">entra na troca</span> : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
