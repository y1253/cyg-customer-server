import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { AiContactsModule } from './ai-contacts/ai-contacts.module';
import { AiUsageModule } from './ai-usage/ai-usage.module';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { AssistantModule } from './assistant/assistant.module';
import { BankFeedsModule } from './bank-feeds/bank-feeds.module';
import { BillingModule } from './billing/billing.module';
import { BookkeepingModule } from './bookkeeping/bookkeeping.module';
import { CommUsageModule } from './comm-usage/comm-usage.module';
import { ContactModule } from './contact/contact.module';
import { CustomerAuthModule } from './customer-auth/customer-auth.module';
import { CustomerLocationModule } from './customer-location/customer-location.module';
import { FeatureRequestsModule } from './feature-requests/feature-requests.module';
import { RequestFilingModule } from './feature-requests/request-filing.module';
import { MailModule } from './mail/mail.module';
import { PrismaModule } from './prisma/prisma.module';
import { SchedulesModule } from './schedules/schedules.module';
import { SalesModule } from './sales/sales.module';
import { LiveModule } from './live/live.module';
import { VoiceModule } from './voice/voice.module';
import { StorageModule } from './storage/storage.module';
import { SubscriptionModule } from './billing/subscription.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    ScheduleModule.forRoot(),
    PrismaModule,
    AiUsageModule,
    CommUsageModule,
    StorageModule,
    MailModule,
    SubscriptionModule,
    ContactModule,
    CustomerAuthModule,
    CustomerLocationModule,
    BookkeepingModule,
    BillingModule,
    AiContactsModule,
    AssistantModule,
    BankFeedsModule,
    SchedulesModule,
    FeatureRequestsModule,
    RequestFilingModule,
    SalesModule,
    VoiceModule,
    LiveModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
