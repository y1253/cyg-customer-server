"use strict";
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
var __metadata = (this && this.__metadata) || function (k, v) {
    if (typeof Reflect === "object" && typeof Reflect.metadata === "function") return Reflect.metadata(k, v);
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.CustomerLocationService = exports.LOCATION_MIN_GAP_MS = void 0;
const common_1 = require("@nestjs/common");
const prisma_service_1 = require("../prisma/prisma.service");
exports.LOCATION_MIN_GAP_MS = 60_000;
let CustomerLocationService = class CustomerLocationService {
    prisma;
    constructor(prisma) {
        this.prisma = prisma;
    }
    async create(customerId, dto, ip, userAgent) {
        const recent = await this.prisma.customerLocation.findFirst({
            where: {
                customerId,
                createdAt: { gt: new Date(Date.now() - exports.LOCATION_MIN_GAP_MS) },
            },
            select: { id: true },
        });
        if (recent)
            return false;
        await this.prisma.customerLocation.create({
            data: {
                customerId,
                latitude: dto.latitude,
                longitude: dto.longitude,
                accuracy: dto.accuracy ?? null,
                ip: ip ? ip.slice(0, 64) : null,
                userAgent: userAgent ? userAgent.slice(0, 512) : null,
            },
        });
        return true;
    }
};
exports.CustomerLocationService = CustomerLocationService;
exports.CustomerLocationService = CustomerLocationService = __decorate([
    (0, common_1.Injectable)(),
    __metadata("design:paramtypes", [prisma_service_1.PrismaService])
], CustomerLocationService);
//# sourceMappingURL=customer-location.service.js.map