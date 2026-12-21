import type { Request } from 'express';
import type { CustomerRequestUser } from '../customer-auth/customer-jwt.strategy';
import { CustomerLocationService } from './customer-location.service';
import { CreateCustomerLocationDto } from './dto/create-customer-location.dto';
type AuthedRequest = Request & {
    user: CustomerRequestUser;
};
export declare class CustomerLocationController {
    private readonly locations;
    constructor(locations: CustomerLocationService);
    create(req: AuthedRequest, dto: CreateCustomerLocationDto): Promise<void>;
}
export {};
