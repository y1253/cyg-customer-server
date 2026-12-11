import { Global, Module } from '@nestjs/common';
import { OpenAiClient } from '../ai/openai.client';
import { RequestFilerService } from './request-filer.service';
import { RequestQueueService } from './request-queue.service';

/**
 * step8 (2026-12-10): filing a request (the AI match, the shared rows, the queue) — global,
 * because the assistant, the live agent and the requests page all file them and the
 * assistant module cannot import the requests module (it imports the schedules, which import
 * the assistant).
 */
@Global()
@Module({
  providers: [RequestFilerService, RequestQueueService, OpenAiClient],
  exports: [RequestFilerService, RequestQueueService],
})
export class RequestFilingModule {}
