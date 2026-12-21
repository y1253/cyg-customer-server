import { IsNumber, IsOptional, Max, Min } from 'class-validator';

/** What the browser's `navigator.geolocation` reported. */
export class CreateCustomerLocationDto {
  @IsNumber()
  @Min(-90)
  @Max(90)
  latitude!: number;

  @IsNumber()
  @Min(-180)
  @Max(180)
  longitude!: number;

  /** Meters. */
  @IsOptional()
  @IsNumber()
  @Min(0)
  accuracy?: number;
}
