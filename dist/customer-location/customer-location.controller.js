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
var __param = (this && this.__param) || function (paramIndex, decorator) {
    return function (target, key) { decorator(target, key, paramIndex); }
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.CustomerLocationController = void 0;
const common_1 = require("@nestjs/common");
const customer_jwt_guard_1 = require("../customer-auth/customer-jwt.guard");
const no_subscription_needed_decorator_1 = require("../customer-auth/no-subscription-needed.decorator");
const customer_location_service_1 = require("./customer-location.service");
const create_customer_location_dto_1 = require("./dto/create-customer-location.dto");
let CustomerLocationController = class CustomerLocationController {
    locations;
    constructor(locations) {
        this.locations = locations;
    }
    async create(req, dto) {
        await this.locations.create(req.user.customerId, dto, req.ip, req.get('user-agent'));
    }
};
exports.CustomerLocationController = CustomerLocationController;
__decorate([
    (0, common_1.Post)(),
    (0, common_1.HttpCode)(204),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, create_customer_location_dto_1.CreateCustomerLocationDto]),
    __metadata("design:returntype", Promise)
], CustomerLocationController.prototype, "create", null);
exports.CustomerLocationController = CustomerLocationController = __decorate([
    (0, common_1.Controller)('customer-location'),
    (0, common_1.UseGuards)(customer_jwt_guard_1.CustomerJwtGuard),
    (0, no_subscription_needed_decorator_1.NoSubscriptionNeeded)(),
    __metadata("design:paramtypes", [customer_location_service_1.CustomerLocationService])
], CustomerLocationController);
//# sourceMappingURL=customer-location.controller.js.map