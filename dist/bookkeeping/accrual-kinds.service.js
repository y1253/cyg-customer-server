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
exports.AccrualKindsService = void 0;
exports.baseTypeOf = baseTypeOf;
const common_1 = require("@nestjs/common");
const client_1 = require("@prisma/client");
const prisma_service_1 = require("../prisma/prisma.service");
const scope_1 = require("./scope");
const BUILT_IN = [
    'invoice',
    'estimate',
    'bill',
    'purchase order',
    'facture',
    'soumission',
    'facture fournisseur',
    'bon de commande',
];
function baseTypeOf(incoming, posts) {
    if (incoming)
        return posts ? client_1.AccrualType.INVOICE : client_1.AccrualType.ESTIMATE;
    return posts ? client_1.AccrualType.BILL : client_1.AccrualType.PURCHASE_ORDER;
}
let AccrualKindsService = class AccrualKindsService {
    prisma;
    constructor(prisma) {
        this.prisma = prisma;
    }
    list(scope) {
        return this.prisma.accrualKind.findMany({
            where: { ...(0, scope_1.scopeWhere)(scope), deletedAt: null },
            select: { id: true, name: true, baseType: true },
            orderBy: { name: 'asc' },
        });
    }
    async create(scope, input) {
        const name = await this.freeName(scope, input.name);
        return this.prisma.accrualKind.create({
            data: {
                ...(0, scope_1.scopeWhere)(scope),
                name,
                baseType: baseTypeOf(input.incoming, input.posts),
            },
            select: { id: true, name: true, baseType: true },
        });
    }
    async rename(scope, id, raw) {
        await this.find(scope, id);
        const name = await this.freeName(scope, raw, id);
        await this.prisma.accrualKind.update({ where: { id }, data: { name } });
    }
    async remove(scope, id) {
        await this.find(scope, id);
        await this.prisma.accrualKind.update({
            where: { id },
            data: { deletedAt: new Date() },
        });
    }
    async find(scope, id) {
        const kind = await this.prisma.accrualKind.findFirst({
            where: { id, ...(0, scope_1.scopeWhere)(scope), deletedAt: null },
            select: { id: true, name: true, baseType: true },
        });
        if (!kind)
            throw new common_1.NotFoundException('Accrual type not found');
        return kind;
    }
    async freeName(scope, raw, exceptId) {
        const name = raw.trim().replace(/\s+/g, ' ');
        if (!name)
            throw new common_1.BadRequestException('Give the type a name');
        if (BUILT_IN.includes(name.toLowerCase())) {
            throw new common_1.BadRequestException(`“${name}” is already a built-in type`);
        }
        const live = await this.list(scope);
        if (live.some((k) => k.id !== exceptId && k.name.toLowerCase() === name.toLowerCase())) {
            throw new common_1.BadRequestException(`You already have a type “${name}”`);
        }
        return name;
    }
};
exports.AccrualKindsService = AccrualKindsService;
exports.AccrualKindsService = AccrualKindsService = __decorate([
    (0, common_1.Injectable)(),
    __metadata("design:paramtypes", [prisma_service_1.PrismaService])
], AccrualKindsService);
//# sourceMappingURL=accrual-kinds.service.js.map