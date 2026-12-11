import { OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import type { Server } from 'http';
import { CustomerAuthService } from '../customer-auth/customer-auth.service';
import { LiveService } from './live.service';
export declare class LiveGateway implements OnModuleDestroy {
    private readonly live;
    private readonly auth;
    private readonly jwt;
    private readonly config;
    private readonly logger;
    private readonly wss;
    private readonly phones;
    private ping;
    constructor(live: LiveService, auth: CustomerAuthService, jwt: JwtService, config: ConfigService);
    attach(server: Server): void;
    private acceptPhone;
    private accept;
    private verify;
    onModuleDestroy(): void;
}
