import React from 'react';
import { onTrack, price, rupees, tone, trailWords } from './format.ts';

/** Where an open trade stands: the bar from the first stop to the target, the three prices, and what the moving stop does. */
export default function TradeLevels({ side, quantity, entry, now, pnl, stop, movingStop, trailStartsAt, target, real }: {
  side: 'BUY' | 'SELL'; quantity: number; entry: number; now: number; pnl: number;
  /** The stop the trade began with; `movingStop` is the one that counts once it exists. */
  stop: number; movingStop: number | null; trailStartsAt: number | null; target: number; real: boolean;
}) {
  const priced = now > 0;
  const pct = (p: number) => onTrack({ stop, target }, p) * 100;
  const at = pct(now);
  const from = pct(entry);
  const t = tone(pnl);
  const trail = trailWords({ side, quantity, entry, movingStop, trailStartsAt });
  return (
    <>
      <div className="trade-track" role="img" aria-label={`${priced ? `Price ${price(now)}` : 'No price yet'}, ${movingStop !== null ? 'moving stop' : 'stop'} ${price(movingStop ?? stop)}, target ${price(target)}`}>
        {movingStop !== null && <s style={{ left: `${pct(movingStop)}%` }} />}
        {priced && <i className={t} style={{ left: `${Math.min(at, from)}%`, width: `${Math.abs(at - from)}%` }} />}
        {priced && <b className={t} style={{ left: `${at}%` }} />}
      </div>
      <dl className="trade-levels">
        <div className={movingStop !== null ? 'is-moving' : ''}><dt>{movingStop !== null ? 'Moving stop' : 'Stop'}</dt><dd>{price(movingStop ?? stop)}</dd></div>
        <div className="is-now"><dt>Price now</dt><dd>{priced ? price(now) : 'Not yet'}</dd></div>
        <div><dt>Target</dt><dd>{price(target)}</dd></div>
      </dl>
      {trail && (
        <p className="trade-trail">
          {trail.text}{trail.keeps !== null && <> If the price turns, it keeps about <b>{rupees(trail.keeps)}</b> before charges.</>}
          {movingStop !== null && real && <> The first stop, {price(stop)}, stays at Upstox.</>}
        </p>
      )}
    </>
  );
}
