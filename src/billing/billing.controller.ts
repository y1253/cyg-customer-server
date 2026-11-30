import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Post,
  Req,
  UseGuards,
  type RawBodyRequest,
} from '@nestjs/common';
import type { Request } from 'express';
import { CustomerJwtGuard } from '../customer-auth/customer-jwt.guard';
import type { CustomerRequestUser } from '../customer-auth/customer-jwt.strategy';
import { NoSubscriptionNeeded } from '../customer-auth/no-subscription-needed.decorator';
import { DefaultCardDto, RedeemDto } from './dto/billing.dto';
import {
  StripeBillingService,
  type PlanPrice,
  type SubscriptionView,
} from './stripe-billing.service';

type AuthedRequest = Request & { user: CustomerRequestUser };

/**
 * `/api/billing` — the monthly subscription (2026-11-25). Open to a LOCKED customer (it is
 * how they unlock); every route acts only on the signed-in customer.
 */
@Controller('billing')
@UseGuards(CustomerJwtGuard)
@NoSubscriptionNeeded()
export class BillingController {
  constructor(private readonly billing: StripeBillingService) {}

  @Get('config')
  async config(): Promise<{
    price: PlanPrice | null;
    publishableKey: string | null;
  }> {
    return {
      price: await this.billing.price(),
      publishableKey: this.billing.publishableKey(),
    };
  }

  @Get('subscription')
  subscription(@Req() req: AuthedRequest): Promise<SubscriptionView> {
    return this.billing.view(req.user.customerId);
  }

  /** The plan's first payment, confirmed on our page with Stripe's Payment Element. */
  @Post('subscribe')
  @HttpCode(200)
  subscribe(
    @Req() req: AuthedRequest,
  ): Promise<{ clientSecret: string; subscriptionId: string }> {
    return this.billing.startSubscription(req.user.customerId);
  }

  /** Re-read from Stripe now (after the page confirmed a payment / card). */
  @Post('subscription/refresh')
  @HttpCode(200)
  refresh(@Req() req: AuthedRequest): Promise<SubscriptionView> {
    return this.billing.refresh(req.user.customerId);
  }

  /** Cancel at the end of the paid cycle. */
  @Post('cancel')
  @HttpCode(200)
  cancel(@Req() req: AuthedRequest): Promise<SubscriptionView> {
    return this.billing.cancel(req.user.customerId);
  }

  /** Keep the plan after a cancel, before the cycle ends. */
  @Post('resume')
  @HttpCode(200)
  resume(@Req() req: AuthedRequest): Promise<SubscriptionView> {
    return this.billing.resume(req.user.customerId);
  }

  /** A SetupIntent for the Change card form. */
  @Post('card')
  @HttpCode(200)
  card(@Req() req: AuthedRequest): Promise<{ clientSecret: string }> {
    return this.billing.startCardUpdate(req.user.customerId);
  }

  @Post('card/default')
  @HttpCode(200)
  defaultCard(
    @Req() req: AuthedRequest,
    @Body() dto: DefaultCardDto,
  ): Promise<SubscriptionView> {
    return this.billing.setDefaultCard(
      req.user.customerId,
      dto.paymentMethodId,
    );
  }

  @Post('redeem')
  @HttpCode(200)
  redeem(
    @Req() req: AuthedRequest,
    @Body() dto: RedeemDto,
  ): Promise<{ freeUntil: string | null; freeForever: boolean }> {
    return this.billing.redeemPromo(req.user.customerId, dto.promoCode);
  }
}

/**
 * `POST /api/billing/webhook` — Stripe calls it, so no customer guard; the signature
 * (`STRIPE_WEBHOOK_SECRET`) over the RAW body is the authentication. 404 when unset.
 */
@Controller('billing')
export class BillingWebhookController {
  constructor(private readonly billing: StripeBillingService) {}

  @Post('webhook')
  @HttpCode(200)
  async webhook(
    @Req() req: RawBodyRequest<Request>,
    @Headers('stripe-signature') signature: string | undefined,
  ): Promise<{ received: true }> {
    if (!req.rawBody || !signature)
      throw new BadRequestException('Missing signature');
    await this.billing.handleWebhook(req.rawBody, signature);
    return { received: true };
  }
}
