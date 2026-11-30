import { IsString, Matches, MaxLength, MinLength } from 'class-validator';

export class RedeemDto {
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  promoCode!: string;
}

export class DefaultCardDto {
  @IsString()
  @Matches(/^pm_[A-Za-z0-9]+$/)
  @MaxLength(64)
  paymentMethodId!: string;
}
