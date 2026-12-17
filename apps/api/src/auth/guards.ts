import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
  SetMetadata,
  createParamDecorator,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { UserRole } from '@cinescale/contracts';
import type { Request } from 'express';

import { Errors } from '../common/app-error';
import type { Actor, JwtClaims } from './types';

export type AuthedRequest = Request & { actor?: Actor; requestId?: string };

export const ROLES_KEY = 'roles';
export const Roles = (...roles: UserRole[]) => SetMetadata(ROLES_KEY, roles);

/** Verifies the Bearer token and attaches the principal to the request. */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(private readonly jwt: JwtService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<AuthedRequest>();
    const header = req.header('authorization') ?? '';
    const match = /^Bearer\s+(.+)$/i.exec(header);
    if (!match?.[1]) throw Errors.unauthenticated();
    try {
      const claims = await this.jwt.verifyAsync<JwtClaims>(match[1]);
      req.actor = { id: claims.sub, role: claims.role };
      return true;
    } catch {
      throw Errors.unauthenticated('Your session has expired. Please sign in again.');
    }
  }
}

/** Enforces role metadata set by @Roles(). Routes without @Roles are open to any signed-in user. */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const required = this.reflector.getAllAndOverride<UserRole[] | undefined>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!required || required.length === 0) return true;
    const req = context.switchToHttp().getRequest<AuthedRequest>();
    if (!req.actor || !required.includes(req.actor.role)) {
      throw Errors.forbidden();
    }
    return true;
  }
}

export const CurrentActor = createParamDecorator((_: unknown, context: ExecutionContext): Actor => {
  const req = context.switchToHttp().getRequest<AuthedRequest>();
  if (!req.actor) throw Errors.unauthenticated();
  return req.actor;
});
