import { Module } from '@nestjs/common';
import { CustomerAuthModule } from '../customer-auth/customer-auth.module';
import { CustomerLocationController } from './customer-location.controller';
import { CustomerLocationService } from './customer-location.service';

/** 2026-12-20: the customer's browser location after sign-in (`CustomerLocation`). */
@Module({
  imports: [CustomerAuthModule],
  controllers: [CustomerLocationController],
  providers: [CustomerLocationService],
})
export class CustomerLocationModule {}
