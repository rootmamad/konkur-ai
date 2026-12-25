import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

/**
 * Admin reply on a support ticket (spec 3.8). Limits mirror the new
 * `support_ticket` reply columns; `repliedBy` is the self-reported admin
 * name/handle shown to the ticket owner.
 */
export class ReplyTicketDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000, { message: 'reply must be at most 2000 characters' })
  reply: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(100, { message: 'repliedBy must be at most 100 characters' })
  repliedBy: string;
}
