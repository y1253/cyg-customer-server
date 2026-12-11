import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { OpenAiClient } from '../ai/openai.client';
import { AssistantModule } from '../assistant/assistant.module';
import { CustomerAuthModule } from '../customer-auth/customer-auth.module';
import { MessagingModule } from '../messaging/messaging.module';
import { VoiceModule } from '../voice/voice.module';
import { LiveController } from './live.controller';
import { LiveGateway } from './live.gateway';
import { LiveService } from './live.service';

/**
 * 2026-12-08: live assistance — the customer shares the tab with the AI agent and talks to
 * it (OpenAI Realtime over WebRTC + a server sideband); every session is saved as a video
 * with the AI's summary (`LiveSession`), linked to the request that came out of it.
 */
@Module({
  imports: [
    AssistantModule,
    CustomerAuthModule,
    // 2026-12-11: the phone call beside the shared screen (SignalWire).
    MessagingModule,
    VoiceModule,
    // Only to verify the customer token on the websocket (the secret is passed per call).
    JwtModule.register({}),
  ],
  controllers: [LiveController],
  providers: [LiveService, LiveGateway, OpenAiClient],
})
export class LiveModule {}
