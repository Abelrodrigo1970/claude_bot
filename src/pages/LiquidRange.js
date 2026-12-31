import React, { useEffect, useState, useCallback, useMemo } from 'react';
import axios from 'axios';

// Moedas do universo da LiquidBreakoutLong com a linha laranja (máximo) e a linha vermelha (mínimo)
// das velas de 30m a menos de X% uma da outra — consolidações apertadas, candidatas a rompimento.

function fmt(v) {
  if (v == null) return '—';
  const n = parseFloat(v);
  if (n >= 1000) return n.toFixed(2);
  if (n >= 10) return n.toFixed(3);
  if (n >= 1) return n.toFixed(4);
  if (n >= 0.01) return n.toFixed(5);
  return n.toPrecision(4);
}

function fmtVol(v) {
  if (!v) return '—';
  const n = parseFloat(v);
  if (n >= 1e9) return (n / 1e9).toFixed(1) + 'B';
  if (n >= 1e6) return (n / 1e6).toFixed(1) + 'M';
  if (n >= 1e3) return (n / 1e3).toFixed(1) + 'K';
  return n.toFixed(0);
}

function Pct({ v, plus = true }) {
  if (v == null) return <span className="muted">—</span>;
  const n = parseFloat(v);
  const cls = n > 0 ? 'green' : n < 0 ? 'red' : 'muted';
  return <span className={cls}>{plus && n > 0 ? '+' : ''}{n.toFixed(2)}%</span>;
}

const COLUMNS = [
  { key: 'symbol', label: 'Moeda', sortVal: r => r.symbol },
  { key: 'price', label: 'Preço', sortVal: r => r.price ?? -Infinity },
  { key: 'orange', label: 'Laranja (máx.)', sortVal: r => r.orange },
  { key: 'red', label: 'Vermelha (mín.)', sortVal: r => r.red },
  { key: 'rangePct', label: 'Intervalo %', sortVal: r => r.rangePct },
  { key: 'toOrangePct', label: 'Falta p/ laranja', sortVal: r => r.toOrangePct },
  { key: 'fromRedPct', label: 'Acima da vermelha', sortVal: r => r.fromRedPct },
  { key: 'change24h', label: '24h %', sortVal: r => r.change24h ?? -Infinity },
  { key: 'volume24h', label: 'Volume 24h', sortVal: r => r.volume24h ?? -Infinity },
];

export default function LiquidRange() {
  const [maxRange, setMaxRange] = useState(12);
  const [days, setDays] = useState(7);
  const [minVol, setMinVol] = useState(1);
  const [withExcluded, setWithExcluded] = useState(true);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [sortField, setSortField] = useState('rangePct');
  const [sortDir, setSortDir] = useState('asc');

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const { data } = await axios.get('/api/scanner/liquid-range', { params: { max: maxRange, days, minVol, excl: withExcluded ? 1 : 0 } });
      setData(data);
    } catch (err) {
      setError(err.response?.data?.error || err.message);
    } finally {
      setLoading(false);
    }
  }, [maxRange, days, minVol, withExcluded]);

  // atualiza ao abrir e depois de hora a hora
  useEffect(() => {
    load();
    const id = setInterval(load, 60 * 60 * 1000);
    return () => clearInterval(id);
  }, [load]);

  const rows = useMemo(() => {
    const col = COLUMNS.find(c => c.key === sortField);
    return [...(data?.results || [])].sort((a, b) => {
      const va = col.sortVal(a), vb = col.sortVal(b);
      if (va < vb) return sortDir === 'asc' ? -1 : 1;
      if (va > vb) return sortDir === 'asc' ? 1 : -1;
      return 0;
    });
  }, [data, sortField, sortDir]);

  const sortBy = key => {
    if (key === sortField) setSortDir(d => (d === 'asc' ? 'desc' : 'asc'));
    else { setSortField(key); setSortDir('asc'); }
  };

  const thStyle = { cursor: 'pointer', userSelect: 'none', whiteSpace: 'nowrap' };
  const input = { width: 70, background: 'var(--bg3)', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: 6, padding: '4px 6px' };

  return (
    <div>
      <div className="page-header">
        <div>
          <div className="page-title">Intervalo LiquidBreakoutLong</div>
          <div className="page-sub">
            Moedas com a linha laranja (máximo) e a vermelha (mínimo) das velas de 30m dos últimos {days} dias a menos de {maxRange}% uma da outra
            {data && <> · {rows.length} de {data.scanned} moedas · {new Date(data.updatedAt).toLocaleTimeString('pt-PT')}</>}
            {loading && <span className="muted"> · a atualizar...</span>}
          </div>
        </div>
        <button className="btn-outline" onClick={load} disabled={loading} title="Atualizar">
          {loading ? '⟳' : '↻'} Atualizar
        </button>
      </div>

      <div style={{ display: 'flex', gap: 16, marginBottom: 16, alignItems: 'center', flexWrap: 'wrap', fontSize: 13 }}>
        <label>Intervalo máximo (%) <input type="number" min="1" step="1" value={maxRange} onChange={e => setMaxRange(e.target.value)} style={input} /></label>
        <label>Linhas de
          <select value={days} onChange={e => setDays(parseInt(e.target.value, 10))} style={{ ...input, width: 90, marginLeft: 6 }}>
            <option value={7}>7 dias (gráfico)</option>
            <option value={21}>21 dias (app)</option>
          </select>
        </label>
        <label>Volume 24h mínimo (M$) <input type="number" min="0" step="1" value={minVol} onChange={e => setMinVol(e.target.value)} style={input} /></label>
        <label><input type="checkbox" checked={withExcluded} onChange={e => setWithExcluded(e.target.checked)} /> Incluir as 66 moedas excluídas da estratégia</label>
        <span className="muted" style={{ fontSize: 12 }}>A lista é atualizada de hora a hora</span>
      </div>

      <div className="card">
        {error && <div className="red" style={{ padding: 12 }}>Erro: {error}</div>}
        {!data && loading ? (
          <div className="loading"><div className="spinner" /></div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  {COLUMNS.map(c => (
                    <th key={c.key} style={thStyle} onClick={() => sortBy(c.key)}>
                      {c.label}{sortField === c.key ? (sortDir === 'asc' ? ' ▲' : ' ▼') : ''}
                    </th>
                  ))}
                  <th>Gráfico</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(r => (
                  <tr key={r.symbol}>
                    <td>
                      <strong>{r.symbol.replace(/USDT$/, '')}</strong>
                      {r.excluded && <span className="muted" style={{ fontSize: 11, marginLeft: 6 }} title="Excluída da LiquidBreakoutLong (perdeu no backtest de 2 anos)">excluída</span>}
                    </td>
                    <td>{fmt(r.price)}</td>
                    <td style={{ color: 'orange' }}>{fmt(r.orange)}</td>
                    <td className="red">{fmt(r.red)}</td>
                    <td><strong>{r.rangePct.toFixed(1)}%</strong></td>
                    <td><Pct v={r.toOrangePct} /></td>
                    <td><Pct v={r.fromRedPct} /></td>
                    <td><Pct v={r.change24h} /></td>
                    <td className="muted">{fmtVol(r.volume24h)}</td>
                    <td>
                      <a className="tv-link" href={r.tradingview} target="_blank" rel="noopener noreferrer">TradingView ↗</a>
                    </td>
                  </tr>
                ))}
                {!rows.length && !loading && (
                  <tr><td colSpan={COLUMNS.length + 1} className="muted" style={{ textAlign: 'center', padding: 16 }}>Nenhuma moeda com intervalo abaixo de {maxRange}%</td></tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
