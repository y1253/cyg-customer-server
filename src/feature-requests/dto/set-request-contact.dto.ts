import { IsIn, IsOptional } from 'class-validator';
import {
  REQUEST_CONTACT_METHODS,
  type RequestContactMethod,
} from '../feature-requests.store';

/** 2026-12-13: how a request's status updates reach them — null / absent = their account's choice. */
export class SetRequestContactDto {
  @IsOptional()
  @IsIn(REQUEST_CONTACT_METHODS)
  method?: RequestContactMethod | null;
}
