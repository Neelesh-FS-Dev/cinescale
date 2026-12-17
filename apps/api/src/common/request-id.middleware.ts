import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

const SAFE_REQUEST_ID = /^[A-Za-z0-9._-]{8,128}$/;

/**
 * Assigns every request an id (honouring a safe inbound X-Request-Id) for log correlation.
 * Registered application-wide in configureApp.
 */
export function requestIdHandler(
  req: Request & { requestId?: string },
  res: Response,
  next: NextFunction,
): void {
  const inbound = req.header('x-request-id');
  const requestId = inbound && SAFE_REQUEST_ID.test(inbound) ? inbound : randomUUID();
  req.requestId = requestId;
  res.setHeader('X-Request-Id', requestId);
  next();
}
