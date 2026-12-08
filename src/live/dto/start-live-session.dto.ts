import { Type } from 'class-transformer';
import {
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';

/** The browser's WebRTC offer for a live assistance session, and the book it is on. */
export class StartLiveSessionDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(20_000)
  sdp!: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  bookId?: number;
}
