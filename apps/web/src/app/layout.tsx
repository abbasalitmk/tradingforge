import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'TradeForger | 2-Engine Autonomous Trading Terminal',
  description: 'Simultaneous Equity (Intraday & Swing) and F&O (Futures & Options) autonomous trading terminal with Upstox execution',
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <meta name="color-scheme" content="light dark" />
        {/* Prevent flash of un-themed content before React hydrates */}
        <script
          dangerouslySetInnerHTML={{
            __html: `
              (function() {
                try {
                  var stored = localStorage.getItem('tf-theme');
                  var meta = document.querySelector('meta[name="color-scheme"]');
                  if (stored === 'dark' || stored === 'light') {
                    document.documentElement.dataset.theme = stored;
                    if (meta) meta.content = stored;
                  } else {
                    document.documentElement.dataset.theme = 'system';
                    if (meta) meta.content = 'light dark';
                  }
                } catch(e) {}
              })();
            `,
          }}
        />
      </head>
      <body>{children}</body>
    </html>
  );
}
