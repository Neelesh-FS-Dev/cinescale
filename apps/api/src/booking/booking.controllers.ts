import {
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Body,
  Res,
  UseGuards,
} from '@nestjs/common';
import { createHoldRequestSchema, type CreateHoldRequest } from '@cinescale/contracts';
import type { Response } from 'express';

import { CurrentActor, JwtAuthGuard } from '../auth/guards';
import type { Actor } from '../auth/types';
import { requireIdempotencyKey } from '../common/http-helpers';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { PaymentsService } from '../payments/payments.service';
import { BookingsService } from './bookings.service';
import { HoldsService } from './holds.service';

@Controller('shows')
@UseGuards(JwtAuthGuard)
export class HoldsController {
  constructor(private readonly holds: HoldsService) {}

  /** Reserves seats for a show. Requires an Idempotency-Key so a retried request cannot hold twice. */
  @Post(':showId/holds')
  async reserve(
    @CurrentActor() actor: Actor,
    @Param('showId', ParseUUIDPipe) showId: string,
    @Body(new ZodValidationPipe(createHoldRequestSchema)) body: CreateHoldRequest,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const outcome = await this.holds.reserve(
      actor.id,
      showId,
      body,
      requireIdempotencyKey(idempotencyKey),
    );
    res.status(outcome.status);
    if (outcome.replayed) res.setHeader('Idempotent-Replayed', 'true');
    return outcome.body;
  }
}

@Controller('bookings')
@UseGuards(JwtAuthGuard)
export class BookingsController {
  constructor(
    private readonly bookings: BookingsService,
    private readonly payments: PaymentsService,
  ) {}

  @Get()
  listMine(@CurrentActor() actor: Actor) {
    return this.bookings.listForUser(actor.id);
  }

  @Get(':bookingId')
  get(@CurrentActor() actor: Actor, @Param('bookingId', ParseUUIDPipe) bookingId: string) {
    return this.bookings.getForActor(actor, bookingId);
  }

  @Post(':bookingId/checkout')
  @HttpCode(200)
  checkout(@CurrentActor() actor: Actor, @Param('bookingId', ParseUUIDPipe) bookingId: string) {
    return this.payments.checkout(actor, bookingId);
  }

  @Post(':bookingId/cancel')
  @HttpCode(200)
  cancel(@CurrentActor() actor: Actor, @Param('bookingId', ParseUUIDPipe) bookingId: string) {
    return this.bookings.cancel(actor, bookingId);
  }
}
