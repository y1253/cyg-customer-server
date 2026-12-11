import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { LIVE_VOICES, type LiveVoice } from '../live.util';

/**
 * The browser's WebRTC offer for a live assistance session, and the book it is on. 2026-12-11:
 * `voice: 'PHONE'` = we call the customer instead (no offer).
 */
export class StartLiveSessionDto {
  @IsOptional()
  @IsIn(LIVE_VOICES)
  voice?: LiveVoice;

  @ValidateIf((o: StartLiveSessionDto) => o.voice !== 'PHONE')
  @IsString()
  @IsNotEmpty()
  @MaxLength(20_000)
  sdp?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  bookId?: number;
}
