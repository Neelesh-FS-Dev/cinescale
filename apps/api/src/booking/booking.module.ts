import { Module } from '@nestjs/common';

import { PaymentsModule } from '../payments/payments.module';
import { BookingsController, HoldsController } from './booking.controllers';
import { BookingsService } from './bookings.service';
import { HoldExpiryWorker } from './hold-expiry.worker';
import { HoldsService } from './holds.service';

@Module({
  imports: [PaymentsModule],
  controllers: [HoldsController, BookingsController],
  providers: [HoldsService, BookingsService, HoldExpiryWorker],
  exports: [BookingsService],
})
export class BookingModule {}
