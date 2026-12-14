import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { CustomerAuthModule } from '../customer-auth/customer-auth.module';
import { MessagingModule } from '../messaging/messaging.module';
import { SchedulesModule } from '../schedules/schedules.module';
import { VoiceModule } from '../voice/voice.module';
import { FeatureRequestsController } from './feature-requests.controller';
import { FeatureRequestsService } from './feature-requests.service';

/**
 * step12e: what customers asked the AI for that the app does not do yet. The rows are
 * written by the assistant's `request_feature` tool (`feature-requests.store.ts`); staff
 * mark them in the internal app; this module lists them, deletes a customer's own, plays their
 * videos and sends a message on every status change.
 */
@Module({
  imports: [
    CustomerAuthModule,
    MessagingModule,
    SchedulesModule,
    // 2026-12-13: a status update by phone call.
    VoiceModule,
    // The video links (2026-12-09, back 2026-12-12) — the customer secret, like every customer token.
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        secret: config.getOrThrow<string>('CUSTOMER_JWT_SECRET'),
      }),
    }),
  ],
  controllers: [FeatureRequestsController],
  providers: [FeatureRequestsService],
})
export class FeatureRequestsModule {}
