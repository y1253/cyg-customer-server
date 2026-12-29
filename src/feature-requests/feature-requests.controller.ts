import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  Req,
  Res,
  StreamableFile,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import type { Request, Response } from 'express';
import { CustomerJwtGuard } from '../customer-auth/customer-jwt.guard';
import type { CustomerRequestUser } from '../customer-auth/customer-jwt.strategy';
import { CreateFeatureRequestDto } from './dto/create-feature-request.dto';
import { SendRequestChatDto } from './dto/send-request-chat.dto';
import { SetRequestContactDto } from './dto/set-request-contact.dto';
import {
  FeatureRequestsService,
  type FeatureRequestView,
  type RequestChatMessageView,
} from './feature-requests.service';
import {
  MAX_FILES_PER_LINK,
  REQUEST_UPLOAD_OPTIONS,
} from './request-attachments';

/** RFC 5987 filename for Content-Disposition, safe for any characters. */
function inlineName(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '');
  return `inline; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

type AuthedRequest = Request & { user: CustomerRequestUser };

/**
 * step12e: `/api/feature-requests` — the customer's "Building together" page: the list, and a
 * request typed there directly (the AI's `request_feature` saves the others). 2026-12-12:
 * deleting their own request, and playing their own videos of it. 2026-12-13: files they attach
 * (with a typed request, or later from its card), and how each request's status reaches them.
 */
@Controller('feature-requests')
export class FeatureRequestsController {
  constructor(private readonly requests: FeatureRequestsService) {}

  @Get()
  @UseGuards(CustomerJwtGuard)
  list(@Req() req: AuthedRequest): Promise<FeatureRequestView[]> {
    return this.requests.listForCustomer(req.user.customerId);
  }

  /** JSON, or multipart with up to 10 `files`. */
  @Post()
  @UseGuards(CustomerJwtGuard)
  @UseInterceptors(
    FilesInterceptor('files', MAX_FILES_PER_LINK, REQUEST_UPLOAD_OPTIONS),
  )
  create(
    @Req() req: AuthedRequest,
    @Body() dto: CreateFeatureRequestDto,
    @UploadedFiles() files: Express.Multer.File[] | undefined,
  ): Promise<FeatureRequestView> {
    return this.requests.createForCustomer(
      req.user.customerId,
      dto,
      files ?? [],
    );
  }

  /** One of their files on a request, to open (fetched as a blob). */
  @Get('attachments/:attachmentId')
  @UseGuards(CustomerJwtGuard)
  async attachment(
    @Req() req: AuthedRequest,
    @Param('attachmentId', ParseIntPipe) attachmentId: number,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const f = await this.requests.attachmentFile(
      req.user.customerId,
      attachmentId,
    );
    res.set({
      'Content-Type': f.mimeType,
      'Content-Length': String(f.size),
      'Content-Disposition': inlineName(f.filename),
      'Cache-Control': 'private, no-store',
    });
    return new StreamableFile(f.stream as never);
  }

  @Delete('attachments/:attachmentId')
  @UseGuards(CustomerJwtGuard)
  async removeAttachment(
    @Req() req: AuthedRequest,
    @Param('attachmentId', ParseIntPipe) attachmentId: number,
  ): Promise<{ ok: true }> {
    await this.requests.removeAttachment(req.user.customerId, attachmentId);
    return { ok: true };
  }

  /** More files on a request they asked (at most 10 in all). */
  @Post(':id/attachments')
  @UseGuards(CustomerJwtGuard)
  @UseInterceptors(
    FilesInterceptor('files', MAX_FILES_PER_LINK, REQUEST_UPLOAD_OPTIONS),
  )
  addAttachments(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @UploadedFiles() files: Express.Multer.File[] | undefined,
  ): Promise<FeatureRequestView> {
    return this.requests.addAttachments(req.user.customerId, id, files ?? []);
  }

  /** 2026-12-13: how they hear about this request's status (null = their account's choice). */
  @Patch(':id/contact')
  @UseGuards(CustomerJwtGuard)
  setContact(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: SetRequestContactDto,
  ): Promise<FeatureRequestView> {
    return this.requests.setContact(
      req.user.customerId,
      id,
      dto.method ?? null,
    );
  }

  /** step11 (2026-12-28): their private chat with the team on a request they asked. */
  @Get(':id/chat')
  @UseGuards(CustomerJwtGuard)
  chat(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<RequestChatMessageView[]> {
    return this.requests.chatForCustomer(req.user.customerId, id);
  }

  @Post(':id/chat')
  @UseGuards(CustomerJwtGuard)
  sendChat(
    @Req() req: AuthedRequest,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: SendRequestChatDto,
  ): Promise<RequestChatMessageView[]> {
    return this.requests.sendChatForCustomer(req.user.customerId, id, dto.text);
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
