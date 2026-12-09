import { Transform } from 'class-transformer';
import {
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import {
  FEATURE_TYPES,
  REQUEST_MAX,
  SUMMARY_MAX,
  type FeatureType,
} from '../feature-requests.store';

const trim = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

/** A request the customer typed on the My requests page (not through the AI). */
export class CreateFeatureRequestDto {
  @Transform(trim)
  @IsString()
  @IsNotEmpty({ message: 'Say what you would like' })
  @MaxLength(SUMMARY_MAX)
  summary!: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(REQUEST_MAX)
  request?: string;

  /** 2026-12-09: BUG | FEATURE (default FEATURE). */
  @IsOptional()
  @IsIn(FEATURE_TYPES)
  type?: FeatureType;
}
