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
exports.StaffAccountsSetupDto = exports.StaffAccountSetupDto = exports.QboCreateDto = exports.StartDatesDto = exports.StartDateDto = exports.ExchangeDto = void 0;
const class_transformer_1 = require("class-transformer");
const class_validator_1 = require("class-validator");
class ExchangeDto {
    publicToken;
}
exports.ExchangeDto = ExchangeDto;
__decorate([
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.MaxLength)(200),
    (0, class_validator_1.Matches)(/^public-[a-z]+-[A-Za-z0-9-]+$/, {
        message: 'Invalid bank connection token',
    }),
    __metadata("design:type", String)
], ExchangeDto.prototype, "publicToken", void 0);
class StartDateDto {
    id;
    startDate;
}
exports.StartDateDto = StartDateDto;
__decorate([
    (0, class_validator_1.IsInt)(),
    (0, class_validator_1.Min)(1),
    __metadata("design:type", Number)
], StartDateDto.prototype, "id", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsISO8601)({ strict: true }),
    (0, class_validator_1.Matches)(/^\d{4}-\d{2}-\d{2}$/, { message: 'A start date is YYYY-MM-DD' }),
    __metadata("design:type", Object)
], StartDateDto.prototype, "startDate", void 0);
class StartDatesDto {
    accounts;
}
exports.StartDatesDto = StartDatesDto;
__decorate([
    (0, class_validator_1.IsArray)(),
    (0, class_validator_1.ArrayMinSize)(1),
    (0, class_validator_1.ArrayMaxSize)(100),
    (0, class_validator_1.ValidateNested)({ each: true }),
    (0, class_transformer_1.Type)(() => StartDateDto),
    __metadata("design:type", Array)
], StartDatesDto.prototype, "accounts", void 0);
class QboCreateDto {
    name;
    type;
}
exports.QboCreateDto = QboCreateDto;
__decorate([
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.MaxLength)(100),
    (0, class_validator_1.Matches)(/^\s*[^\s:][^:]*$/, {
        message: 'An account name cannot be empty or contain ":"',
    }),
    __metadata("design:type", String)
], QboCreateDto.prototype, "name", void 0);
__decorate([
    (0, class_validator_1.IsIn)(['Bank', 'Credit Card']),
    __metadata("design:type", String)
], QboCreateDto.prototype, "type", void 0);
class StaffAccountSetupDto extends StartDateDto {
    qboAccountId;
    qboCreate;
    moveSent;
}
exports.StaffAccountSetupDto = StaffAccountSetupDto;
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.Matches)(/^\d{1,20}$/, { message: 'Invalid QuickBooks account' }),
    __metadata("design:type", Object)
], StaffAccountSetupDto.prototype, "qboAccountId", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.ValidateNested)(),
    (0, class_transformer_1.Type)(() => QboCreateDto),
    __metadata("design:type", QboCreateDto)
], StaffAccountSetupDto.prototype, "qboCreate", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsBoolean)(),
    __metadata("design:type", Boolean)
], StaffAccountSetupDto.prototype, "moveSent", void 0);
class StaffAccountsSetupDto {
    accounts;
}
exports.StaffAccountsSetupDto = StaffAccountsSetupDto;
__decorate([
    (0, class_validator_1.IsArray)(),
    (0, class_validator_1.ArrayMinSize)(1),
    (0, class_validator_1.ArrayMaxSize)(100),
    (0, class_validator_1.ValidateNested)({ each: true }),
    (0, class_transformer_1.Type)(() => StaffAccountSetupDto),
    __metadata("design:type", Array)
], StaffAccountsSetupDto.prototype, "accounts", void 0);
//# sourceMappingURL=bank-feeds.dto.js.map