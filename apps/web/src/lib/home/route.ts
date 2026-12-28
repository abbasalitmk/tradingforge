/** Where the dashboard is, read from the address (`#...`), so links and the phone's back button work. */
export type EqTab = 'desk' | 'breakouts' | 'scanner' | 'analysis' | 'lab';
export type FnoTab = 'settings' | 'chain' | 'positions' | 'lab';
export type View = 'home' | 'trades' | 'work' | 'more' | 'system' | 'history' | 'setups';

export interface Route { view: View; engine: 'equity' | 'fno'; us: boolean; eq: EqTab; fno: FnoTab }

const EQ: readonly string[] = ['desk', 'breakouts', 'scanner', 'analysis', 'lab'];
const FNO: readonly string[] = ['settings', 'chain', 'positions', 'lab'];
const HOME: Route = { view: 'home', engine: 'equity', us: false, eq: 'desk', fno: 'settings' };

/** Every address the old dashboard used still opens the same panel. */
export function parseRoute(hash: string): Route {
  const h = hash.replace(/^#/, '').toLowerCase();
  const [head = '', sub = ''] = h.split('/');
  if (head === 'trades' || head === 'more' || head === 'system' || head === 'history' || head === 'setups') return { ...HOME, view: head };
  if (head === 'us') return { ...HOME, view: 'work', us: true };
  if (head === 'fno') return { ...HOME, view: 'work', engine: 'fno', fno: FNO.includes(sub) ? (sub as FnoTab) : 'settings' };
  if (head === 'equity') return { ...HOME, view: 'work', eq: EQ.includes(sub) ? (sub as EqTab) : 'desk' };
  if (['scanner', 'breakouts', 'analysis'].includes(head)) return { ...HOME, view: 'work', eq: head as EqTab };
  if (['positions', 'autopilot', 'overview'].includes(head)) return { ...HOME, view: 'work' };
  return HOME;
}

export type NavId = 'home' | 'setups' | 'trades' | 'more';

/** The stock finder, the watchlist and a single stock: one group of tabs, opened from More. */
export const isStocks = (r: Route): boolean => r.view === 'work' && !r.us && r.engine === 'equity' && r.eq !== 'desk' && r.eq !== 'lab';
export const navOf = (r: Route): NavId => (r.view === 'home' || r.view === 'trades' || r.view === 'setups' ? r.view : 'more');
