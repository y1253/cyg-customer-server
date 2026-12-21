import {
  Body,
  Controller,
  HttpCode,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { CustomerJwtGuard } from '../customer-auth/customer-jwt.guard';
import type { CustomerRequestUser } from '../customer-auth/customer-jwt.strategy';
import { NoSubscriptionNeeded } from '../customer-auth/no-subscription-needed.decorator';
import { CustomerLocationService } from './customer-location.service';
import { CreateCustomerLocationDto } from './dto/create-customer-location.dto';

type AuthedRequest = Request & { user: CustomerRequestUser };

/**
 * `/api/customer-location` — the browser's location, sent once after sign-in when the customer
 * allows it. Needs no subscription: a 402 here would send the customer to the Subscribe page.
 */
@Controller('customer-location')
@UseGuards(CustomerJwtGuard)
@NoSubscriptionNeeded()
export class CustomerLocationController {
  constructor(private readonly locations: CustomerLocationService) {}

  @Post()
  @HttpCode(204)
  async create(
    @Req() req: AuthedRequest,
    @Body() dto: CreateCustomerLocationDto,
  ): Promise<void> {
    await this.locations.create(
      req.user.customerId,
      dto,
      req.ip,
      req.get('user-agent'),
    );
  }
}
