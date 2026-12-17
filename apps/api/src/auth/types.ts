import type { UserRole } from '@cinescale/contracts';

/** The authenticated principal attached to a request by JwtAuthGuard. */
export interface Actor {
  id: string;
  role: UserRole;
}

export interface JwtClaims {
  sub: string;
  role: UserRole;
}
