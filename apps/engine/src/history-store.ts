import type { Sql } from '@tradeforger/db';
import type { HistoryEngine, HistoryEvent, HistoryRow, HistoryStore } from './history.ts';

const iso = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString());
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

const ROW = `key text, day date, engine text, ledger text, symbol text, instrument_key text, side text, strategy_id text, style text,
  first_seen timestamptz, last_seen timestamptz, seen_count int, anchor_at timestamptz, entry float8, stop float8, target float8,
  reward_risk float8, quality float8, context jsonb, rules jsonb, blockers jsonb, status text, gate text, reason text, position_id text,
  would_r float8, would_end text`;
const COLS = ROW.replace(/\s+/g, ' ').split(', ').map((c) => c.split(' ')[0]!);
const EVENT = 'uid text, at timestamptz, day date, engine text, ledger text, symbol text, setup_key text, position_id text, kind text, text text, data jsonb';
const EVENT_COLS = EVENT.split(', ').map((c) => c.split(' ')[0]!);

/** `setup_history` and `history_events` in Postgres: one statement per batch, both or neither. */
export class PgHistoryStore implements HistoryStore {
  private readonly sql: Sql;
  constructor(sql: Sql) {
    this.sql = sql;
  }

  async save(rows: readonly HistoryRow[], events: readonly HistoryEvent[]): Promise<void> {
    // Read now: the rows keep changing while the database works.
    const r = JSON.stringify(rows.map((x) => ({ ...x, first_seen: iso(x.first_seen), last_seen: iso(x.last_seen), anchor_at: iso(x.anchor_at) })));
    const e = JSON.stringify(events.map((x) => ({ ...x, at: iso(x.at) })));
    await this.sql.begin(async (tx) => {
      await tx`SET LOCAL statement_timeout = '10s'`;
      if (rows.length > 0) {
        await tx.unsafe(
          `INSERT INTO setup_history (${COLS.join(', ')}) SELECT ${COLS.join(', ')} FROM jsonb_to_recordset($1::text::jsonb) AS t(${ROW})
           ON CONFLICT (key) DO UPDATE SET ${COLS.filter((c) => c !== 'key' && c !== 'first_seen').map((c) => `${c} = EXCLUDED.${c}`).join(', ')}, updated_at = now()`, [r]);
      }
      if (events.length > 0) {
        await tx.unsafe(
          `INSERT INTO history_events (${EVENT_COLS.join(', ')}) SELECT ${EVENT_COLS.join(', ')} FROM jsonb_to_recordset($1::text::jsonb) AS t(${EVENT})
           ON CONFLICT (uid) DO NOTHING`, [e]);
      }
    });
  }

  async load(sinceMs: number): Promise<HistoryRow[]> {
    const rows = await this.sql<Array<Omit<HistoryRow, 'first_seen' | 'last_seen' | 'anchor_at'> & { first_seen: Date; last_seen: Date; anchor_at: Date | null }>>`
      SELECT key, day::text, engine, ledger, symbol, instrument_key, side, strategy_id, style, first_seen, last_seen, seen_count, anchor_at,
        entry, stop, target, reward_risk, quality, context, rules, blockers, status, gate, reason, position_id, would_r, would_end
      FROM setup_history
      WHERE (last_seen >= ${new Date(sinceMs)} OR status IN ('ORDERED','OPEN')) AND NOT context ? 'before_history'`;
    return rows.map((r) => ({ ...r, first_seen: r.first_seen.getTime(), last_seen: r.last_seen.getTime(), anchor_at: r.anchor_at?.getTime() ?? null }));
  }

  async lists(sinceMs: number): Promise<Array<{ engine: HistoryEngine; day: string; symbol: string }>> {
    return this.sql<Array<{ engine: HistoryEngine; day: string; symbol: string }>>`
      SELECT engine, day, symbol FROM (
        SELECT DISTINCT ON (engine, day, symbol) engine, day::text AS day, symbol, kind FROM history_events
        WHERE kind IN ('STOCK_ADDED','STOCK_REMOVED') AND at >= ${new Date(sinceMs)}
        ORDER BY engine, day, symbol, at DESC, kind DESC) s
      WHERE kind = 'STOCK_ADDED'`;
  }

  async syncResults(): Promise<number> {
    for (const from of ['trade_log', 'us_trades']) {
      await this.sql.unsafe(
        `UPDATE setup_history h SET result_r = t.r_multiple, net_pnl = t.net_pnl, mfe_r = t.mfe_r, mae_r = t.mae_r, exit_reason = t.exit_reason, updated_at = now()
         FROM ${from} t WHERE t.position_id = h.position_id AND h.status = 'CLOSED' AND h.net_pnl IS NULL AND t.net_pnl IS NOT NULL`);
    }
    const [n] = await this.sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM setup_history WHERE status = 'CLOSED' AND net_pnl IS NULL AND last_seen > now() - interval '1 hour'`;
    return n?.n ?? 0;
  }
}

// ───────────── reading it back ─────────────

export interface HistoryFilter {
  readonly from: string;
  readonly to: string;
  readonly engine: string | null;
  readonly ledger: string | null;
  readonly status: string | null;
  readonly symbol: string | null;
  readonly strategy: string | null;
  readonly limit: number;
  readonly offset: number;
}

const ENGINES = ['equity', 'fno', 'us'];
const LEDGERS = ['PAPER', 'LIVE'];
const STATUSES = ['BRIEF', 'BLOCKED', 'PASSED', 'REFUSED', 'ORDERED', 'UNFILLED', 'FAILED', 'OPEN', 'CLOSED'];
const oneOf = (v: string | null, all: readonly string[]): string | null => (v !== null && all.includes(v) ? v : null);
const int = (v: string | null, fallback: number, max: number): number => {
  const n = Number(v ?? fallback);
  return Number.isInteger(n) && n >= 0 ? Math.min(n, max) : fallback;
};

export function historyFilter(q: URLSearchParams, today: string): HistoryFilter {
  const day = (v: string | null): string | null => (v !== null && DAY_RE.test(v) && !Number.isNaN(Date.parse(v)) ? v : null);
  const to = day(q.get('to')) ?? day(q.get('from')) ?? today;
  const from = day(q.get('from')) ?? to;
  return {
    from: from <= to ? from : to, to,
    engine: oneOf(q.get('engine'), ENGINES), ledger: oneOf(q.get('ledger'), LEDGERS), status: oneOf(q.get('status'), STATUSES),
    symbol: q.get('symbol')?.trim().toUpperCase().slice(0, 40) || null, strategy: q.get('strategy')?.trim().slice(0, 60) || null,
    limit: Math.max(1, int(q.get('limit'), 100, 1_000)), offset: int(q.get('offset'), 0, 1_000_000),
  };
}

/** GET /history/*: read only. Null when the path is not one of ours. */
export async function historyRoute(sql: Sql, path: string, q: URLSearchParams, today: string): Promise<[number, unknown] | null> {
  const f = historyFilter(q, today);
  // A short name is the start of a symbol; nothing typed here is a pattern.
  const like = f.symbol === null ? null : `${f.symbol.replace(/[\\%_]/g, '\\$&')}%`;
  const where = sql`day BETWEEN ${f.from}::date AND ${f.to}::date
    AND (${f.engine}::text IS NULL OR engine = ${f.engine}) AND (${f.ledger}::text IS NULL OR ledger = ${f.ledger})
    AND (${like}::text IS NULL OR symbol LIKE ${like}) AND (${f.strategy}::text IS NULL OR strategy_id = ${f.strategy})`;

  switch (path) {
    case '/history/days': {
      const days = await sql`
        SELECT day::text, count(*) FILTER (WHERE status <> 'BRIEF')::int AS setups, count(*) FILTER (WHERE status IN ('OPEN','CLOSED'))::int AS trades,
          count(DISTINCT symbol)::int AS stocks
        FROM setup_history GROUP BY day ORDER BY day DESC LIMIT 400`;
      return [200, { days }];
    }
    case '/history/setups': {
      const [rows, counts] = await Promise.all([
        sql`SELECT key, day::text, engine, ledger, symbol, side, strategy_id, style, first_seen, last_seen, seen_count, anchor_at, entry, stop, target,
              reward_risk, quality, context, rules, blockers, status, gate, reason, position_id, would_r, would_end, result_r, net_pnl, mfe_r, mae_r, exit_reason
            FROM setup_history WHERE ${where} AND (${f.status}::text IS NULL OR status = ${f.status})
            ORDER BY first_seen DESC, key LIMIT ${f.limit} OFFSET ${f.offset}`,
        sql<{ status: string; n: number; net: number | null }[]>`SELECT status, count(*)::int AS n, sum(net_pnl) AS net FROM setup_history WHERE ${where} GROUP BY status`,
      ]);
      return [200, { filter: f, counts: Object.fromEntries(counts.map((c) => [c.status, c.n])), rows }];
    }
    case '/history/stocks': {
      const rows = await sql`
        WITH l AS (
          SELECT day, engine, symbol, min(at) FILTER (WHERE kind = 'STOCK_ADDED') AS added_at,
            (array_agg(kind ORDER BY at DESC, kind DESC))[1] = 'STOCK_REMOVED' AS gone, max(at) AS last_at
          FROM history_events WHERE kind IN ('STOCK_ADDED','STOCK_REMOVED') AND day BETWEEN ${f.from}::date AND ${f.to}::date
          GROUP BY day, engine, symbol),
        s AS (
          SELECT day, engine, symbol, count(*) FILTER (WHERE status <> 'BRIEF')::int AS setups, count(*) FILTER (WHERE status IN ('OPEN','CLOSED'))::int AS trades,
            sum(net_pnl) AS net FROM setup_history WHERE ${where} GROUP BY day, engine, symbol)
        SELECT day::text, engine, symbol, added_at, CASE WHEN gone THEN last_at END AS left_at, COALESCE(setups, 0) AS setups, COALESCE(trades, 0) AS trades, net
        FROM l FULL JOIN s USING (day, engine, symbol)
        WHERE (${f.engine}::text IS NULL OR engine = ${f.engine}) AND (${like}::text IS NULL OR symbol LIKE ${like})
        ORDER BY day DESC, trades DESC, setups DESC, symbol LIMIT ${f.limit} OFFSET ${f.offset}`;
      return [200, { filter: f, rows }];
    }
    case '/history/missed': {
      const [rows, failed] = await Promise.all([
        sql`
          WITH m AS (
            SELECT DISTINCT ON (day, engine, symbol) day, engine, symbol, at, text, data FROM history_events
            WHERE kind = 'STOCK_LEFT_OUT' AND day BETWEEN ${f.from}::date AND ${f.to}::date
              AND (${f.engine}::text IS NULL OR engine = ${f.engine}) AND (${like}::text IS NULL OR symbol LIKE ${like})
            ORDER BY day, engine, symbol, at DESC, uid DESC),
          l AS (
            SELECT day, engine, symbol, min(at) AS added_at FROM history_events
            WHERE kind = 'STOCK_ADDED' AND day BETWEEN ${f.from}::date AND ${f.to}::date GROUP BY day, engine, symbol)
          SELECT m.day::text, m.engine, m.symbol, m.at, m.text AS reason, (m.data->>'changePct')::float8 AS change_pct, l.added_at
          FROM m LEFT JOIN l USING (day, engine, symbol)
          ORDER BY m.day DESC, abs((m.data->>'changePct')::float8) DESC NULLS LAST, m.symbol LIMIT ${f.limit} OFFSET ${f.offset}`,
        sql`SELECT at, engine, text FROM history_events WHERE kind = 'SCAN_FAILED' AND day BETWEEN ${f.from}::date AND ${f.to}::date
          AND (${f.engine}::text IS NULL OR engine = ${f.engine}) ORDER BY at DESC LIMIT 20`,
      ]);
      return [200, { filter: f, rows, failed }];
    }
    case '/history/rules': {
      // PAPER and LIVE judge the same setup by the same rules: count it once.
      const rows = await sql`
        WITH one AS (
          SELECT DISTINCT ON (day, engine, symbol, side, strategy_id, style) * FROM setup_history
          WHERE ${where} AND status = 'BLOCKED' AND jsonb_array_length(rules) > 0
          ORDER BY day, engine, symbol, side, strategy_id, style, (would_r IS NULL), ledger)
        SELECT engine, rule, count(*)::int AS blocked, count(would_r)::int AS graded, avg(would_r) AS avg_r,
          count(*) FILTER (WHERE jsonb_array_length(rules) = 1)::int AS alone,
          count(would_r) FILTER (WHERE jsonb_array_length(rules) = 1)::int AS alone_graded,
          avg(would_r) FILTER (WHERE jsonb_array_length(rules) = 1) AS alone_avg_r
        FROM one, jsonb_array_elements_text(rules) AS rule GROUP BY engine, rule ORDER BY blocked DESC LIMIT 200`;
      return [200, { filter: f, rows }];
    }
    case '/history/timeline': {
      const key = q.get('key') ?? '';
      const [setup] = await sql<{ key: string; day: string; engine: string; symbol: string; position_id: string | null; first_seen: Date }[]>`
        SELECT *, day::text FROM setup_history WHERE key = ${key}`;
      if (!setup) return [404, { error: 'no such setup in the history' }];
      const events = await sql`
        SELECT at, kind, text, data FROM history_events
        WHERE (setup_key = ${key} AND (position_id IS NULL OR position_id = ${setup.position_id})) OR (position_id IS NOT NULL AND position_id = ${setup.position_id})
          OR (day = ${setup.day}::date AND engine = ${setup.engine} AND symbol = ${setup.symbol} AND kind IN ('STOCK_ADDED','STOCK_REMOVED'))
        ORDER BY at, length(uid), uid`;
      // Trades from before the history began still have their order steps in the audit log.
      const old = events.some((e) => e['kind'] !== 'STOCK_ADDED' && e['kind'] !== 'STOCK_REMOVED') || !setup.position_id ? [] : await sql`
        SELECT at, kind, payload FROM audit_log WHERE position_id = ${setup.position_id} ORDER BY seq LIMIT 100`;
      return [200, { setup, events, audit: old }];
    }
    default:
      return null;
  }
}
