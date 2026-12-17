import { AccrualType } from '@prisma/client';
import { Transform } from 'class-transformer';
import {
  IsEnum,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
} from 'class-validator';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * step8 (2026-12-17): `POST /api/bookkeeping/accruals` — an invoice / estimate / bill /
 * purchase order added by hand. `amount` is positive; the type decides the sign.
 */
export class CreateAccrualDto {
  @IsEnum(AccrualType)
  type!: AccrualType;

  /** The other party — the customer invoiced / the vendor billed ("Acme"). */
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  party!: string;

  @Matches(ISO_DATE)
  date!: string;

  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  amount!: number;

  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(191)
  category!: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(512)
  description?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(64)
  docNumber?: string;

  /** '' clears it. */
  @IsOptional()
  @Matches(/^(\d{4}-\d{2}-\d{2})?$/)
  dueDate?: string;
}

/** `PATCH /api/bookkeeping/accruals/:id` — only the fields sent change; the type never does. */
export class EditAccrualDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  party?: string;

  @IsOptional()
  @Matches(ISO_DATE)
  date?: string;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  amount?: number;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(191)
  category?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(512)
  description?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(64)
  docNumber?: string;

  @IsOptional()
  @Matches(/^(\d{4}-\d{2}-\d{2})?$/)
  dueDate?: string;
}
