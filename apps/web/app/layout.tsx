import type { Metadata } from 'next';
import type { ReactNode } from 'react';

import './globals.css';
import { SiteHeader } from '../components/SiteHeader';

export const metadata: Metadata = {
  title: 'CineScale · Book movie tickets',
  description: 'Pick your seats, hold them while you pay, and manage your bookings.',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <SiteHeader />
        <main>{children}</main>
      </body>
    </html>
  );
}
