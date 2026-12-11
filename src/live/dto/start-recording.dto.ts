import { Transform, Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';
import {
  FEATURE_TYPES,
  REQUEST_MAX,
  SUMMARY_MAX,
  type FeatureType,
} from '../../feature-requests/feature-requests.store';
import { LIVE_VOICES, type LiveVoice } from '../live.util';

const trim = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

/** 2026-12-09: a screen recording from the bug button — what it is about, typed before it starts. */
export class StartRecordingDto {
  @IsIn(FEATURE_TYPES)
  type!: FeatureType;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(SUMMARY_MAX)
  summary?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(REQUEST_MAX)
  details?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  bookId?: number;

  /** 2026-12-11: PHONE = we call them and the phone records their voice. */
  @IsOptional()
  @IsIn(LIVE_VOICES)
  voice?: LiveVoice;

  /** The site's language — what the phone says "Recording started" in. */
  @IsOptional()
  @IsIn(['en', 'fr'])
  lang?: string;
}
