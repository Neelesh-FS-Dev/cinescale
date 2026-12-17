'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';

import { clearSession, useSession } from '../lib/session';

export function SiteHeader() {
  const { session, ready } = useSession();
  const router = useRouter();

  function signOut(): void {
    clearSession();
    router.push('/');
  }

  return (
    <header className="site-header">
      <Link href="/" className="brand">
        Cine<span>Scale</span>
      </Link>
      <nav aria-label="Primary">
        <Link href="/">Movies</Link>
        {ready && session ? <Link href="/bookings">My bookings</Link> : null}
      </nav>
      <div className="account">
        {!ready ? null : session ? (
          <>
            <span>{session.user.name}</span>
            <button type="button" className="button ghost" onClick={signOut}>
              Sign out
            </button>
          </>
        ) : (
          <Link className="button ghost" href="/login">
            Sign in
          </Link>
        )}
      </div>
    </header>
  );
}
