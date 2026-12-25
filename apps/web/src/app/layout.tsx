import type { Metadata, Viewport } from 'next';
import './globals.css';
import './home.css';

export const metadata: Metadata = {
  title: 'TradeForger',
  description: 'Automatic trading on Upstox: stocks and F&O',
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: [{ media: '(prefers-color-scheme: light)', color: '#eef1f4' }, { media: '(prefers-color-scheme: dark)', color: '#0a121b' }],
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
