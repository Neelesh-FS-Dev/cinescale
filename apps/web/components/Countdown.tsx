'use client';

import { useEffect, useState } from 'react';

interface CountdownProps {
  /** ISO timestamp at which the hold runs out. */
  until: string;
  onElapsed: () => void;
}

/** Counts down to a deadline. Starts blank on the server so the markup matches on hydration. */
export function Countdown({ until, onElapsed }: CountdownProps) {
  const [now, setNow] = useState<number | null>(null);

  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => {
      clearInterval(timer);
    };
  }, []);

  const remaining = now === null ? null : Math.max(0, Math.ceil((Date.parse(until) - now) / 1000));

  useEffect(() => {
    if (remaining === 0) onElapsed();
  }, [remaining, onElapsed]);

  if (remaining === null) return <span className="countdown">--:--</span>;
  if (remaining === 0) return <span className="countdown">Expired</span>;
  const minutes = Math.floor(remaining / 60);
  const seconds = remaining % 60;
  return (
    <span className="countdown">
      {String(minutes).padStart(2, '0')}:{String(seconds).padStart(2, '0')}
    </span>
  );
}
