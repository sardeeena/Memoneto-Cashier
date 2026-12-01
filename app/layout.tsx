import type { Metadata } from 'next';
import { Plus_Jakarta_Sans, DM_Sans, JetBrains_Mono, Cairo } from 'next/font/google';
import './globals.css';

const jakarta = Plus_Jakarta_Sans({
  subsets: ['latin'],
  weight: ['500', '600', '700'],
  variable: '--font-jakarta',
});

const dmSans = DM_Sans({
  subsets: ['latin'],
  weight: ['400', '500', '600'],
  variable: '--font-dm-sans',
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ['latin'],
  weight: ['400', '500', '600'],
  variable: '--font-mono',
});

const cairo = Cairo({
  subsets: ['arabic', 'latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-cairo',
});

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
    <html
      lang="en"
      dir="ltr"
      className={`${jakarta.variable} ${dmSans.variable} ${jetbrainsMono.variable} ${cairo.variable}`}
      suppressHydrationWarning
    >
      <body
        className="bg-stone-50 text-stone-900 dark:bg-stone-950 dark:text-stone-100 antialiased selection:bg-amber-900/15 dark:selection:bg-amber-400/20"
        suppressHydrationWarning
      >
        {children}
      </body>
    </html>
  );
}
