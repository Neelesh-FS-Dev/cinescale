import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import type { Booking } from '@cinescale/contracts';

import { JwtAuthGuard, Roles, RolesGuard } from '../auth/guards';
import { toBookingDto, bookingViewInclude } from '../booking/booking-view';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { PrismaService } from '../prisma/prisma.service';

const bookingStatusFilter = z
  .enum(['RESERVED', 'CONFIRMED', 'EXPIRED', 'CANCELLED', 'FAILED'])
  .optional();
const outboxStatusFilter = z.enum(['PENDING', 'PUBLISHED', 'DEAD']).optional();

@Controller('admin')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('SUPER_ADMIN')
export class AdminController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('bookings')
  async bookings(
    @Query('status', new ZodValidationPipe(bookingStatusFilter))
    status: z.infer<typeof bookingStatusFilter>,
  ): Promise<Booking[]> {
    const rows = await this.prisma.booking.findMany({
      where: status ? { status } : {},
      include: bookingViewInclude,
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return rows.map(toBookingDto);
  }

  @Get('outbox')
  outbox(
    @Query('status', new ZodValidationPipe(outboxStatusFilter))
    status: z.infer<typeof outboxStatusFilter>,
  ) {
    return this.prisma.outboxEvent.findMany({
      where: status ? { status } : {},
      orderBy: { createdAt: 'desc' },
      take: 100,
      select: {
        id: true,
        type: true,
        aggregateId: true,
        status: true,
        attempts: true,
        lastError: true,
        createdAt: true,
        publishedAt: true,
      },
    });
  }
}
