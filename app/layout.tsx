import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'MOMENTO — Café POS & Management System',
  description:
    'Offline-first café point of sale, floor tables, kitchen display, inventory, purchasing, cash reconciliation, and owner reporting system.',
  openGraph: {
    title: 'MOMENTO — Café POS & Management System',
    description:
      'Offline-first café point of sale, floor tables, kitchen display, inventory, purchasing, cash reconciliation, and owner reporting system.',
    type: 'website',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'MOMENTO — Café POS & Management System',
    description:
      'Offline-first café point of sale, floor tables, kitchen display, inventory, purchasing, cash reconciliation, and owner reporting system.',
  },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" dir="ltr" suppressHydrationWarning>
      <body
        className="bg-stone-50 text-stone-900 dark:bg-stone-950 dark:text-stone-100 antialiased selection:bg-amber-900/15 dark:selection:bg-amber-400/20"
        suppressHydrationWarning
      >
        {children}
      </body>
    </html>
  );
}
