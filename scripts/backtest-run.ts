/** Runs the replay month by month with several workers, and shows how far it is. */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { DIR, NIFTY, json, monthBars, monthBefore, save, type Stock } from './backtest-prices.ts';
import { sessionDays, type DayLine } from './backtest-replay.ts';

const plan = (): Record<string, Stock[]> => json('plan.json');
/** A month can run when its own prices and those of the month before are there. */
const ready = (m: string, p: Record<string, Stock[]>): boolean =>
  [m, monthBefore(m)].every((x) => existsSync(`${DIR}bars/${x}/${NIFTY.symbol}.gz`) && p[m]!.every((s) => existsSync(`${DIR}bars/${x}/${s.symbol}.gz`)));
const doneDays = (m: string): DayLine[] => (existsSync(`${DIR}signals/${m}.jsonl`) ? readFileSync(`${DIR}signals/${m}.jsonl`, 'utf8').split('\n').flatMap((l) => { try { return l ? [JSON.parse(l) as DayLine] : []; } catch { return []; } }) : []);

export async function runAll(workers: number): Promise<void> {
  save('run.json', JSON.stringify({ workers, startedAt: Date.now(), pid: process.pid }));
  const left = Object.keys(plan()).sort().reverse();
  const failed: string[] = [];
  await Promise.all(Array.from({ length: workers }, async () => {
    while (left.length > 0) {
      const p = plan();
      const m = left.find((x) => ready(x, p));
      if (!m) { await new Promise((r) => setTimeout(r, 5_000)); continue; }
      left.splice(left.indexOf(m), 1);
      const code = await new Promise<number>((done) => {
        spawn('nice', ['-n', '10', process.execPath, '--experimental-strip-types', '--no-warnings', '--max-old-space-size=1100', new URL('./backtest-replay.ts', import.meta.url).pathname, m], { stdio: 'inherit' }).on('exit', (c) => done(c ?? 1));
      });
      if (code !== 0) failed.push(m);
    }
  }));
  if (failed.length) throw new Error(`${failed.join(', ')} stopped early: run the same command again to continue`);
  console.log('run finished');
}

const bar = (p: number): string => '█'.repeat(Math.round(p * 20)).padEnd(20, '░');
export function status(): void {
  const f = json<{ step: string; done: number; of: number; msEach?: number | null; finished?: boolean }>('fetch.json');
  console.log(`1. Prices    ${bar(f.done / f.of)} ${f.done}/${f.of} ${f.step}${f.finished ? ' · done' : f.msEach ? ` · about ${Math.ceil(((f.of - f.done) * f.msEach) / 60_000)} min left` : ''}`);
  if (!existsSync(`${DIR}run.json`)) return;
  const { workers, pid } = json<{ workers: number; pid: number }>('run.json');
  let alive = true;
  try { process.kill(pid, 0); } catch { alive = false; }
  const months = Object.keys(plan()).sort();
  const lines = months.map((m) => doneDays(m));
  const days = lines.reduce((a, l) => a + l.length, 0);
  // A month not fetched yet counts as 20.5 sessions.
  const total = months.reduce((a, m) => a + (monthBars(m, NIFTY.symbol).length ? sessionDays(m).length : 20.5), 0);
  const ms = lines.flat().reduce((a, l) => a + l.ms, 0) / Math.max(1, days);
  console.log(`2. Replay    ${bar(days / total)} ${days}/${Math.round(total)} days · ${days >= total - 1 ? 'done' : alive ? `about ${Math.ceil(((total - days) * ms) / workers / 60_000)} min of work left` : 'STOPPED: run it again to continue'} · ${Math.round(ms / 1000)} s a day`);
  console.log(`   ${months.map((m, i) => `${m.slice(2)}:${lines[i]!.length}`).join(' ')}`);
}

if (process.argv[1] === new URL(import.meta.url).pathname) await (process.argv[2] === 'status' ? status() : runAll(Number(process.argv[2] ?? 6)));
