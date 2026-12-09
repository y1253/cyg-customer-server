import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  ParseIntPipe,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { CustomerJwtGuard } from '../customer-auth/customer-jwt.guard';
import type { CustomerRequestUser } from '../customer-auth/customer-jwt.strategy';
import { CreateFeatureRequestDto } from './dto/create-feature-request.dto';
import {
  FeatureRequestsService,
  type FeatureRequestView,
} from './feature-requests.service';

type AuthedRequest = Request & { user: CustomerRequestUser };

/**
 * step12e: `/api/feature-requests` — the customer's "My requests" page: the list, and a
 * request typed there directly (the AI's `request_feature` saves the others).
 */
@Controller('feature-requests')
export class FeatureRequestsController {
  constructor(private readonly requests: FeatureRequestsService) {}

  @Get()
  @UseGuards(CustomerJwtGuard)
  list(@Req() req: AuthedRequest): Promise<FeatureRequestView[]> {
    return this.requests.listForCustomer(req.user.customerId);
  }

  @Post()
  @UseGuards(CustomerJwtGuard)
  create(
    @Req() req: AuthedRequest,
    @Body() dto: CreateFeatureRequestDto,
  ): Promise<FeatureRequestView> {
    return this.requests.createForCustomer(req.user.customerId, dto);
  }

  /** 2026-12-09: a URL that plays the request's video (screen recording / live session). */
  @Get(':id/video-link')
  @UseGuards(CustomerJwtGuard)
  videoLink(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<{ url: string }> {
    return this.requests.videoLink(req.user.customerId, id);
  }

  /** The video itself — no guard: the `t` token from `video-link` is the sign-in. */
  @Get(':id/video')
  async video(
    @Param('id', ParseIntPipe) id: number,
    @Query('t') token: string | undefined,
    @Headers('range') range: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    await this.requests.streamVideo(id, token ?? '', range, res);
  }
}
