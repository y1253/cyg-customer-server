import { IsString, MaxLength, MinLength } from 'class-validator';

/** step11 (2026-12-28): a customer's message to the team in their request's private chat. */
export class SendRequestChatDto {
  @IsString()
  @MinLength(1)
  @MaxLength(4000)
  text!: string;
}
