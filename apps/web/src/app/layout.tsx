import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'TradeForger · Institutional Trading Desk',
  description: 'Concurrent 3-engine NSE Equity, NFO F&O, and MCX Commodities trading platform',
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
