import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export class ExchangeDto {
  /** Plaid Link's `public_token` (`public-<env>-<uuid>`). */
  @IsString()
  @MaxLength(200)
  @Matches(/^public-[a-z]+-[A-Za-z0-9-]+$/, {
    message: 'Invalid bank connection token',
  })
  publicToken!: string;
}

export class StartDateDto {
  @IsInt()
  @Min(1)
  id!: number;

  /** YYYY-MM-DD; null or absent = all the history Plaid gives. */
  @IsOptional()
  @IsISO8601({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'A start date is YYYY-MM-DD' })
  startDate?: string | null;
}

export class StartDatesDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => StartDateDto)
  accounts!: StartDateDto[];
}

/** Request #46 (2026-12-22): a new account to make in QuickBooks. */
export class QboCreateDto {
  /** QuickBooks takes 100 characters and no ":" (its sub-account separator). */
  @IsString()
  @MaxLength(100)
  @Matches(/^\s*[^\s:][^:]*$/, {
    message: 'An account name cannot be empty or contain ":"',
  })
  name!: string;

  @IsIn(['Bank', 'Credit Card'])
  type!: 'Bank' | 'Credit Card';
}

/**
 * Request #46: STAFF only — the start date plus the QuickBooks account the bank posts to:
 * `qboAccountId` (absent = as it is, null = automatic) or `qboCreate`.
 */
export class StaffAccountSetupDto extends StartDateDto {
  @IsOptional()
  @IsString()
  @Matches(/^\d{1,20}$/, { message: 'Invalid QuickBooks account' })
  qboAccountId?: string | null;

  @IsOptional()
  @ValidateNested()
  @Type(() => QboCreateDto)
  qboCreate?: QboCreateDto;

  /** step12 (request #48): move what was already sent to the picked account (absent = it stays). */
  @IsOptional()
  @IsBoolean()
  moveSent?: boolean;
}

export class StaffAccountsSetupDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => StaffAccountSetupDto)
  accounts!: StaffAccountSetupDto[];
}
