import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadPriorBars, loadTodayBars, savePriorBars, saveTodayBars } from './bar-cache.ts';

const bar = (ts: number) => ({ ts, open: 100, high: 101.5, low: 99, close: 100.5, volume: 1000 });

describe('prior bars on disk', () => {
  let dir = '';
  let path = '';
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'bars-'));
    path = join(dir, 'sub', 'prior.json.gz');
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it('gives back what was saved for the same day', async () => {
    const bars = new Map([['NSE_EQ|A', { history: [bar(1), bar(2)], daily: [bar(3)] }]]);
    await savePriorBars(path, '2026-12-23', bars);
    expect(await loadPriorBars(path, '2026-12-23')).toEqual(bars);
  });

  it('ignores bars from another day', async () => {
    await savePriorBars(path, '2026-12-22', new Map([['NSE_EQ|A', { history: [bar(1)], daily: [bar(3)] }]]));
    expect((await loadPriorBars(path, '2026-12-23')).size).toBe(0);
  });

  it('skips a stock with either series empty, so it is fetched', async () => {
    await savePriorBars(path, '2026-12-23', new Map([
      ['NSE_EQ|A', { history: [], daily: [bar(3)] }],
      ['NSE_EQ|B', { history: [bar(1)], daily: [bar(3)] }],
    ]));
    expect([...(await loadPriorBars(path, '2026-12-23')).keys()]).toEqual(['NSE_EQ|B']);
  });

  it('keeps today\'s bars for the same day only', async () => {
    const bars = new Map([['NSE_EQ|A', [bar(1), bar(2)]]]);
    await saveTodayBars(path, '2026-12-24', bars);
    expect(await loadTodayBars(path, '2026-12-24')).toEqual(bars);
    expect((await loadTodayBars(path, '2026-12-25')).size).toBe(0);
    expect((await loadTodayBars(join(dir, 'none.gz'), '2026-12-24')).size).toBe(0);
  });

  it('is empty when the file is missing or damaged', async () => {
    expect((await loadPriorBars(path, '2026-12-23')).size).toBe(0);
    const bad = join(dir, 'bad.gz');
    await writeFile(bad, 'not gzip');
    expect((await loadPriorBars(bad, '2026-12-23')).size).toBe(0);
  });
});
