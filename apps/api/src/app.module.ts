import { Module } from '@nestjs/common';

import { AdminModule } from './admin/admin.module';
import { AuthModule } from './auth/auth.module';
import { BookingModule } from './booking/booking.module';
import { CatalogModule } from './catalog/catalog.module';
import { CoreModule } from './core/core.module';
import { HealthModule } from './health/health.module';
import { OutboxModule } from './outbox/outbox.module';
import { PaymentsModule } from './payments/payments.module';
import { SandboxModule } from './sandbox/sandbox.module';

@Module({
  imports: [
    CoreModule,
    AuthModule,
    CatalogModule,
    BookingModule,
    PaymentsModule,
    OutboxModule,
    SandboxModule,
    AdminModule,
    HealthModule,
  ],
})
export class AppModule {}
