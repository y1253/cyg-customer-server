import { PrismaService } from '../prisma/prisma.service';
import type { CreateCustomerLocationDto } from './dto/create-customer-location.dto';
export declare const LOCATION_MIN_GAP_MS = 60000;
export declare class CustomerLocationService {
    private readonly prisma;
    constructor(prisma: PrismaService);
    create(customerId: number, dto: CreateCustomerLocationDto, ip: string | undefined, userAgent: string | undefined): Promise<boolean>;
}
