import { Module } from '@nestjs/common';

import { PaymentsModule } from '../payments/payments.module';
import { OutboxDispatcher } from './outbox.dispatcher';
import { OutboxRelay } from './outbox.relay';

@Module({
  imports: [PaymentsModule],
  providers: [OutboxDispatcher, OutboxRelay],
})
export class OutboxModule {}
