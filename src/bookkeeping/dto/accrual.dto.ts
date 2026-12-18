import { AccrualType } from '@prisma/client';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * step8 (2026-12-17): `POST /api/bookkeeping/accruals` — an invoice / estimate / bill /
 * purchase order added by hand. `amount` is positive; the type decides the sign.
 * step8 (2026-12-18, request #26): only the type and the name are needed — the row starts dated
 * today at $0.00 in its name's category, and the rest is filled in on the ledger.
 */
export class CreateAccrualDto {
  @IsEnum(AccrualType)
  type!: AccrualType;

  /** The customer's own type (`AccrualKind`); its base type wins over `type`. */
  @IsOptional()
  @IsInt()
  kindId?: number;

  /** The other party — the customer invoiced / the vendor billed ("Acme"). */
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  party!: string;

  @IsOptional()
  @Matches(ISO_DATE)
  date?: string;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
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
  @Min(0)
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

/**
 * step8 (2026-12-18, request #25): `POST /api/bookkeeping/accrual-kinds` — the customer's own
 * accrual type: a name, money in (receivable) or out (payable), and whether it affects the books.
 */
export class CreateAccrualKindDto {
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  name!: string;

  @IsBoolean()
  incoming!: boolean;

  @IsBoolean()
  posts!: boolean;
}

/** `PATCH /api/bookkeeping/accrual-kinds/:id` — its new name. */
export class RenameAccrualKindDto {
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  name!: string;
}

/** step8 (2026-12-18, request #29): Split → how many identical $0.00 rows. */
export class DuplicateSplitDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(50)
  count?: number;
}
