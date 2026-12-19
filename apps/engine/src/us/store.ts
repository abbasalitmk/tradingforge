import { audit, type AuditKind, type JsonObject, type Sql } from '@tradeforger/db';
import type { UsPosition } from './engine.ts';

export interface UsStrategyStat {
  readonly strategyId: string;
  readonly trades: number;
  readonly expectancyR: number;
  readonly winRate: number;
  readonly netPnl: number;
}

/** What the US engine persists. Postgres in production, in memory in tests. */
export interface UsStore {
  savePosition(p: UsPosition): Promise<void>;
  recordTrade(p: UsPosition, mode: 'PAPER' | 'LIVE'): Promise<void>;
  loadOpen(): Promise<UsPosition[]>;
  /** Closed-trade record per strategy over the last `days`, for one broker. */
  strategyStats(broker: 'PAPER' | 'UPSTOX', days: number): Promise<UsStrategyStat[]>;
  recentTrades(limit: number): Promise<Array<Record<string, unknown>>>;
  getSettings<T>(): Promise<T | null>;
  setSettings(value: unknown): Promise<void>;
  audit(kind: AuditKind, mode: 'PAPER' | 'LIVE', payload: JsonObject, positionId?: string): Promise<void>;
}

const TERMINAL = ['CLOSED', 'REJECTED', 'CANCELLED'];
const SETTINGS_KEY = 'settings:us';

export class PgUsStore implements UsStore {
  private readonly sql: Sql;
  constructor(sql: Sql) {
    this.sql = sql;
  }

  async savePosition(p: UsPosition): Promise<void> {
    const snapshot = JSON.parse(JSON.stringify(p));
    await this.sql`
      INSERT INTO us_positions (id, broker, symbol, instrument_key, strategy_id, state, opened_at, closed_at, snapshot)
      VALUES (${p.id}, ${p.broker}, ${p.symbol}, ${p.instrumentKey}, ${p.strategyId}, ${p.state},
              ${new Date(p.openedAt)}, ${p.closedAt === null ? null : new Date(p.closedAt)}, ${this.sql.json(snapshot)})
      ON CONFLICT (id) DO UPDATE SET
        state = EXCLUDED.state, closed_at = EXCLUDED.closed_at, snapshot = EXCLUDED.snapshot, updated_at = now()`;
  }

  async recordTrade(p: UsPosition, mode: 'PAPER' | 'LIVE'): Promise<void> {
    if (p.entryPrice === null || p.exitPrice === null || p.closedAt === null || p.filledAt === null) return;
    await this.sql`
      INSERT INTO us_trades (
        position_id, broker, mode, strategy_id, symbol, instrument_key, side, quantity,
        entry_time, entry_price, planned_entry, stop_loss, target, exit_time, exit_price, exit_reason,
        charges, gross_pnl, net_pnl, r_multiple, mae_r, mfe_r, quality, tags, metadata
      ) VALUES (
        ${p.id}, ${p.broker}, ${mode}, ${p.strategyId}, ${p.symbol}, ${p.instrumentKey}, 'BUY', ${p.quantity},
        ${new Date(p.filledAt)}, ${p.entryPrice}, ${p.plannedEntry}, ${p.initialStop}, ${p.target},
        ${new Date(p.closedAt)}, ${p.exitPrice}, ${p.exitReason ?? 'UNKNOWN'},
        ${p.charges}, ${p.grossPnl}, ${p.netPnl}, ${p.rMultiple}, ${p.maeR}, ${p.mfeR}, ${p.quality},
        ${this.sql.array([...p.tags])}, ${this.sql.json({ reasons: [...p.reasons], agreeing: [...p.agreeing], rewardRisk: p.rewardRisk })}
      )
      ON CONFLICT (position_id) DO NOTHING`;
  }

  async loadOpen(): Promise<UsPosition[]> {
    const rows = await this.sql<{ snapshot: UsPosition }[]>`
      SELECT snapshot FROM us_positions WHERE state NOT IN ${this.sql(TERMINAL)} ORDER BY opened_at`;
    return rows.map((r) => r.snapshot);
  }

  async strategyStats(broker: 'PAPER' | 'UPSTOX', days: number): Promise<UsStrategyStat[]> {
    const rows = await this.sql<{ strategy_id: string; trades: number; exp_r: string | null; win_rate: string | null; net: string | null }[]>`
      SELECT strategy_id, count(*)::int AS trades, avg(r_multiple) AS exp_r,
             avg(CASE WHEN net_pnl > 0 THEN 1 ELSE 0 END) AS win_rate, sum(net_pnl) AS net
      FROM us_trades
      WHERE broker = ${broker} AND exit_time > now() - make_interval(days => ${days})
      GROUP BY strategy_id`;
    return rows.map((r) => ({
      strategyId: r.strategy_id,
      trades: r.trades,
      expectancyR: Number(r.exp_r ?? 0),
      winRate: Number(r.win_rate ?? 0),
      netPnl: Number(r.net ?? 0),
    }));
  }

  async recentTrades(limit: number): Promise<Array<Record<string, unknown>>> {
    const rows = await this.sql<Record<string, unknown>[]>`
      SELECT position_id, broker, mode, strategy_id, symbol, quantity, entry_time, entry_price, exit_time, exit_price,
             exit_reason, charges, net_pnl, r_multiple, tags
      FROM us_trades ORDER BY exit_time DESC LIMIT ${limit}`;
    return rows.map((r) => ({
      ...r,
      quantity: Number(r['quantity']),
      entry_price: Number(r['entry_price']),
      exit_price: Number(r['exit_price']),
      charges: Number(r['charges']),
      net_pnl: Number(r['net_pnl']),
      r_multiple: r['r_multiple'] === null ? null : Number(r['r_multiple']),
    }));
  }

  async getSettings<T>(): Promise<T | null> {
    const [row] = await this.sql<{ value: T }[]>`SELECT value FROM engine_state WHERE key = ${SETTINGS_KEY}`;
    return row?.value ?? null;
  }

  async setSettings(value: unknown): Promise<void> {
    await this.sql`
      INSERT INTO engine_state (key, value) VALUES (${SETTINGS_KEY}, ${this.sql.json(JSON.parse(JSON.stringify(value)))})
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`;
  }

  async audit(kind: AuditKind, mode: 'PAPER' | 'LIVE', payload: JsonObject, positionId?: string): Promise<void> {
    await audit(this.sql, {
      kind,
      actor: 'engine',
      mode,
      engine: 'us',
      ledger: mode === 'LIVE' ? 'us_live' : 'us_paper',
      positionId,
      payload: { engine: 'us', ...payload },
    });
  }
}

/** For tests and for running without a database. */
export class MemoryUsStore implements UsStore {
  readonly positions = new Map<string, UsPosition>();
  readonly trades: Array<{ p: UsPosition; mode: 'PAPER' | 'LIVE' }> = [];
  readonly audits: Array<{ kind: AuditKind; mode: string; payload: JsonObject }> = [];
  settings: unknown = null;
  stats: UsStrategyStat[] = [];

  async savePosition(p: UsPosition): Promise<void> {
    this.positions.set(p.id, JSON.parse(JSON.stringify(p)));
  }
  async recordTrade(p: UsPosition, mode: 'PAPER' | 'LIVE'): Promise<void> {
    this.trades.push({ p: JSON.parse(JSON.stringify(p)), mode });
  }
  async loadOpen(): Promise<UsPosition[]> {
    return [...this.positions.values()].filter((p) => !TERMINAL.includes(p.state));
  }
  async strategyStats(): Promise<UsStrategyStat[]> {
    return this.stats;
  }
  async recentTrades(limit: number): Promise<Array<Record<string, unknown>>> {
    return this.trades.slice(-limit).reverse().map(({ p, mode }) => ({ position_id: p.id, mode, symbol: p.symbol, net_pnl: p.netPnl }));
  }
  async getSettings<T>(): Promise<T | null> {
    return this.settings as T | null;
  }
  async setSettings(value: unknown): Promise<void> {
    this.settings = JSON.parse(JSON.stringify(value));
  }
  async audit(kind: AuditKind, mode: 'PAPER' | 'LIVE', payload: JsonObject): Promise<void> {
    this.audits.push({ kind, mode, payload });
  }
}
