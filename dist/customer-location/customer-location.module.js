"use strict";
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.CustomerLocationModule = void 0;
const common_1 = require("@nestjs/common");
const customer_auth_module_1 = require("../customer-auth/customer-auth.module");
const customer_location_controller_1 = require("./customer-location.controller");
const customer_location_service_1 = require("./customer-location.service");
let CustomerLocationModule = class CustomerLocationModule {
};
exports.CustomerLocationModule = CustomerLocationModule;
exports.CustomerLocationModule = CustomerLocationModule = __decorate([
    (0, common_1.Module)({
        imports: [customer_auth_module_1.CustomerAuthModule],
        controllers: [customer_location_controller_1.CustomerLocationController],
        providers: [customer_location_service_1.CustomerLocationService],
    })
], CustomerLocationModule);
//# sourceMappingURL=customer-location.module.js.map