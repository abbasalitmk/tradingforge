import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: [
      'packages/**/*.test.ts',
      'core/**/*.test.ts',
      'engines/**/*.test.ts',
      'apps/**/*.test.ts',
      'tests/**/*.test.ts',
    ],
    environment: 'node',
    testTimeout: 15_000,
  },
  resolve: {
    alias: {
      '@tradeforger/core': new URL('./packages/core/src/index.ts', import.meta.url).pathname,
      '@tradeforger/db': new URL('./packages/db/src/index.ts', import.meta.url).pathname,
      '@tradeforger/upstox': new URL('./packages/upstox/src/index.ts', import.meta.url).pathname,
      '@tradeforger/broker': new URL('./packages/broker/src/index.ts', import.meta.url).pathname,
      '@tradeforger/risk': new URL('./packages/risk/src/index.ts', import.meta.url).pathname,
      '@tradeforger/feed': new URL('./packages/feed/src/index.ts', import.meta.url).pathname,
      '@tradeforger/data': new URL('./packages/data/src/index.ts', import.meta.url).pathname,
      '@tradeforger/indicators': new URL('./packages/indicators/src/index.ts', import.meta.url).pathname,
      '@tradeforger/strategy': new URL('./packages/strategy/src/index.ts', import.meta.url).pathname,
      '@tradeforger/execution': new URL('./packages/execution/src/index.ts', import.meta.url).pathname,
      '@tradeforger/ai': new URL('./packages/ai/src/index.ts', import.meta.url).pathname,
      '@tradeforger/safety': new URL('./packages/safety/src/index.ts', import.meta.url).pathname,
      '@tradeforger/backtest': new URL('./packages/backtest/src/index.ts', import.meta.url).pathname,
      '@tradeforger/fno': new URL('./packages/fno/src/index.ts', import.meta.url).pathname,
      '@tradeforger/platform': new URL('./core/src/index.ts', import.meta.url).pathname,
      '@tradeforger/engine-equity': new URL('./engines/equity/src/index.ts', import.meta.url).pathname,
      '@tradeforger/engine-fno': new URL('./engines/fno/src/index.ts', import.meta.url).pathname,
      '@tradeforger/engine-commodities': new URL('./engines/commodities/src/index.ts', import.meta.url).pathname,
    },
  },
});
