import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { ERROR_CODES, type ApiErrorBody, type ErrorCode } from '@cinescale/contracts';
import { Prisma } from '@prisma/client';
import type { Request, Response } from 'express';

import { AppError, Errors } from './app-error';

/** Postgres error codes that mean "try again": lock timeout, deadlock, serialization failure. */
const RETRYABLE_PG_CODES = new Set(['40P01', '40001', '55P03']);

/**
 * Single place where every error becomes the public error envelope. Unknown errors are logged
 * with full detail but returned as a generic 500 so internals never leak to clients.
 */
@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('HTTP');

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const req = ctx.getRequest<Request & { requestId?: string }>();
    const res = ctx.getResponse<Response>();
    const requestId = req.requestId;

    const normalized = this.normalize(exception);

    if (normalized.status === 503) {
      // Expected backpressure (busy database, open breaker): worth counting, not an incident.
      this.logger.warn(
        `${req.method} ${req.url} -> 503 ${normalized.code} rid=${requestId ?? '-'}`,
      );
    } else if (normalized.status >= 500) {
      this.logger.error(
        `${req.method} ${req.url} -> ${normalized.status} ${normalized.code} rid=${requestId ?? '-'}`,
        exception instanceof Error ? exception.stack : String(exception),
      );
    }
    if (normalized.status === 503) {
      res.setHeader('Retry-After', '1');
    }

    const body: ApiErrorBody = {
      error: {
        code: normalized.code,
        message: normalized.message,
        ...(requestId ? { requestId } : {}),
        ...(normalized.details !== undefined ? { details: normalized.details } : {}),
      },
    };
    res.status(normalized.status).json(body);
  }

  private normalize(exception: unknown): {
    status: number;
    code: ErrorCode;
    message: string;
    details?: unknown;
  } {
    if (exception instanceof AppError) {
      return {
        status: exception.status,
        code: exception.code,
        message: exception.message,
        details: exception.details,
      };
    }

    if (exception instanceof Prisma.PrismaClientKnownRequestError) {
      // P2028: interactive transaction could not start or timed out under lock contention.
      if (exception.code === 'P2028' || exception.code === 'P2034') {
        const busy = Errors.serviceBusy();
        return { status: busy.status, code: busy.code, message: busy.message };
      }
      if (exception.code === 'P2002') {
        return { status: 409, code: ERROR_CODES.CONFLICT, message: 'A conflicting record exists' };
      }
    }

    if (this.isRetryablePgError(exception)) {
      const busy = Errors.serviceBusy();
      return { status: busy.status, code: busy.code, message: busy.message };
    }

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      return {
        status,
        code: this.codeForHttpStatus(status),
        message: this.messageFromHttpException(exception),
      };
    }

    return {
      status: HttpStatus.INTERNAL_SERVER_ERROR,
      code: ERROR_CODES.INTERNAL,
      message: 'An unexpected error occurred',
    };
  }

  private isRetryablePgError(exception: unknown): boolean {
    if (!(exception instanceof Error)) return false;
    const cause = (exception as Error & { cause?: { code?: string } }).cause;
    const code = (exception as Error & { code?: string }).code ?? cause?.code;
    return typeof code === 'string' && RETRYABLE_PG_CODES.has(code);
  }

  private codeForHttpStatus(status: number): ErrorCode {
    switch (status) {
      case 400:
        return ERROR_CODES.VALIDATION_FAILED;
      case 401:
        return ERROR_CODES.UNAUTHENTICATED;
      case 403:
        return ERROR_CODES.FORBIDDEN;
      case 404:
        return ERROR_CODES.NOT_FOUND;
      case 429:
        return ERROR_CODES.RATE_LIMITED;
      case 409:
        return ERROR_CODES.CONFLICT;
      default:
        return status >= 500 ? ERROR_CODES.INTERNAL : ERROR_CODES.VALIDATION_FAILED;
    }
  }

  private messageFromHttpException(exception: HttpException): string {
    const response = exception.getResponse();
    if (typeof response === 'string') return response;
    if (typeof response === 'object') {
      const message: unknown = Reflect.get(response, 'message');
      if (typeof message === 'string') return message;
      if (Array.isArray(message)) return message.join('; ');
    }
    return exception.message;
  }
}
