import {
  Body,
  Controller,
  Delete,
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
 * step12e: `/api/feature-requests` — the customer's "Building together" page: the list, and a
 * request typed there directly (the AI's `request_feature` saves the others). 2026-12-12:
 * deleting their own request, and playing their own videos of it.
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

  /** The only one who asked → the request goes; else only their link. */
  @Delete(':id')
  @UseGuards(CustomerJwtGuard)
  remove(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<{ deleted: 'REQUEST' | 'LINK' }> {
    return this.requests.removeForCustomer(req.user.customerId, id);
  }

  /** A URL that plays one of their own video pieces. */
  @Get('videos/:videoId/link')
  @UseGuards(CustomerJwtGuard)
  videoLink(
    @Req() req: AuthedRequest,
    @Param('videoId', ParseIntPipe) videoId: number,
  ): Promise<{ url: string }> {
    return this.requests.videoLink(req.user.customerId, videoId);
  }

  /** The video itself — no guard: the `t` token from `videos/:videoId/link` is the sign-in. */
  @Get('videos/:videoId')
  async video(
    @Param('videoId', ParseIntPipe) videoId: number,
    @Query('t') token: string | undefined,
    @Headers('range') range: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    await this.requests.streamVideo(videoId, token ?? '', range, res);
  }
}
