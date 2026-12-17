import { type PipeTransform, Injectable } from '@nestjs/common';
import type { ZodType } from 'zod';

import { Errors } from './app-error';

/** Validates a request body/query against a zod schema and returns the parsed value. */
@Injectable()
export class ZodValidationPipe<T> implements PipeTransform<unknown, T> {
  constructor(private readonly schema: ZodType<T>) {}

  transform(value: unknown): T {
    const result = this.schema.safeParse(value);
    if (!result.success) {
      const details = result.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      }));
      throw Errors.validation('Request validation failed', details);
    }
    return result.data;
  }
}
