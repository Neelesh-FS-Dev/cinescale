'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type SubmitEvent } from 'react';
import type { AuthResponse } from '@cinescale/contracts';

import { apiRequest, messageOf } from '../../lib/api';
import { safeNextPath } from '../../lib/navigation';
import { saveSession } from '../../lib/session';

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      const auth = await apiRequest<AuthResponse>('/auth/login', {
        method: 'POST',
        body: { email, password },
      });
      saveSession({ token: auth.accessToken, user: auth.user });
      router.push(safeNextPath(new URLSearchParams(window.location.search).get('next')));
    } catch (err) {
      setError(messageOf(err));
      setBusy(false);
    }
  }

  function handleSubmit(event: SubmitEvent<HTMLFormElement>): void {
    event.preventDefault();
    void submit();
  }

  return (
    <div className="card auth">
      <h1>Sign in</h1>
      <p className="lead">Sign in to hold seats and manage your bookings.</p>
      <form onSubmit={handleSubmit}>
        <div className="field">
          <label htmlFor="email">Email</label>
          <input
            id="email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(event) => {
              setEmail(event.target.value);
            }}
          />
        </div>
        <div className="field">
          <label htmlFor="password">Password</label>
          <input
            id="password"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(event) => {
              setPassword(event.target.value);
            }}
          />
        </div>
        <button type="submit" className="button block" disabled={busy}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
      {error ? <div className="alert error">{error}</div> : null}
      <p className="meta" style={{ marginTop: 18 }}>
        New here? <Link href="/register">Create an account</Link>
      </p>
      <p className="meta">Development demo customer: demo@cinescale.local / Demo@12345</p>
    </div>
  );
}
