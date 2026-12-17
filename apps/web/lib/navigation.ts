/** Only same-site relative paths may be used as a post-login destination. */
export function safeNextPath(value: string | null): string {
  if (value !== null && value.startsWith('/') && !value.startsWith('//')) return value;
  return '/';
}

export function signInHref(returnTo: string): string {
  return `/login?next=${encodeURIComponent(returnTo)}`;
}
