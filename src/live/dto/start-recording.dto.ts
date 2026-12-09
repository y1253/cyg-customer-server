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
}
