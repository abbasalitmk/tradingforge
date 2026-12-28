import { describe, expect, it } from 'vitest';
import { navOf, parseRoute } from './route.ts';

describe('parseRoute', () => {
  it('opens Home without an address or with an unknown one', () => {
    expect(parseRoute('').view).toBe('home');
    expect(parseRoute('#nonsense').view).toBe('home');
  });

  it('keeps every address of the old dashboard working', () => {
    expect(parseRoute('#equity/desk')).toMatchObject({ view: 'work', engine: 'equity', eq: 'desk', us: false });
    expect(parseRoute('#equity/positions')).toMatchObject({ view: 'work', eq: 'desk' });
    for (const t of ['breakouts', 'scanner', 'analysis', 'lab']) expect(parseRoute(`#equity/${t}`)).toMatchObject({ view: 'work', engine: 'equity', eq: t });
    for (const t of ['settings', 'chain', 'positions', 'lab']) expect(parseRoute(`#fno/${t}`)).toMatchObject({ view: 'work', engine: 'fno', fno: t });
    for (const t of ['scanner', 'breakouts', 'analysis']) expect(parseRoute(`#${t}`)).toMatchObject({ view: 'work', eq: t });
    for (const t of ['positions', 'autopilot', 'overview']) expect(parseRoute(`#${t}`)).toMatchObject({ view: 'work', eq: 'desk' });
    expect(parseRoute('#fno')).toMatchObject({ view: 'work', engine: 'fno', fno: 'settings' });
    expect(parseRoute('#us')).toMatchObject({ view: 'work', us: true });
  });

  it('marks the right button', () => {
    expect(navOf(parseRoute('#trades'))).toBe('trades');
    expect(navOf(parseRoute('#setups'))).toBe('setups');
    expect(navOf(parseRoute('#setups/claude'))).toBe('setups');
    // The stock tools left the menu on 28 Dec 2026; they open from More.
    expect(navOf(parseRoute('#equity/scanner'))).toBe('more');
    expect(navOf(parseRoute('#equity/desk'))).toBe('more');
    expect(navOf(parseRoute('#system'))).toBe('more');
    expect(parseRoute('#history').view).toBe('history');
    expect(navOf(parseRoute('#history'))).toBe('more');
    expect(navOf(parseRoute('#us'))).toBe('more');
  });
});
