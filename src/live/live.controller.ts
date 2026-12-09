import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { CustomerJwtGuard } from '../customer-auth/customer-jwt.guard';
import type { CustomerRequestUser } from '../customer-auth/customer-jwt.strategy';
import { StartLiveSessionDto } from './dto/start-live-session.dto';
import { StartRecordingDto } from './dto/start-recording.dto';
import { LiveService, type LiveSessionView } from './live.service';
import type { TranscriptLine } from './live.util';

type AuthedRequest = Request & { user: CustomerRequestUser };

/**
 * 2026-12-08: `/api/live/sessions` — start / stop a live assistance session (the browser's
 * WebRTC offer goes to OpenAI through here, so our key never reaches the browser) and the
 * customer's own list on Building together.
 */
@Controller('live/sessions')
@UseGuards(CustomerJwtGuard)
export class LiveController {
  constructor(private readonly live: LiveService) {}

  @Get()
  list(@Req() req: AuthedRequest): Promise<LiveSessionView[]> {
    return this.live.list(req.user.customerId);
  }

  @Post()
  start(
    @Req() req: AuthedRequest,
    @Body() dto: StartLiveSessionDto,
  ): Promise<{ sessionId: number; sdp: string }> {
    return this.live.start(req.user.customerId, dto);
  }

  /**
   * 2026-12-09: a screen recording from the bug button (no AI). Stopped with `:id/stop`;
   * the request is filed then.
   */
  @Post('record')
  record(
    @Req() req: AuthedRequest,
    @Body() dto: StartRecordingDto,
  ): Promise<{ sessionId: number; maxMinutes: number }> {
    return this.live.startRecording(req.user.customerId, dto);
  }

  @Post(':id/stop')
  @HttpCode(204)
  stop(@Req() req: AuthedRequest, @Param('id', ParseIntPipe) id: number): void {
    this.live.stop(req.user.customerId, id);
  }

  @Get(':id/transcript')
  transcript(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<TranscriptLine[]> {
    return this.live.transcript(req.user.customerId, id);
  }
}
