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
exports.SubNameSettingsDto = exports.SetNameFieldsDto = exports.NameFieldDto = exports.NAME_FIELD_KINDS = exports.NameGroupDto = exports.SetNameGroupDto = exports.RenameAccountDto = exports.MergeAccountsDto = exports.MergeNamesDto = exports.MergeDto = exports.MoveStatementDto = exports.SetAttachmentTransactionDto = exports.SetSubNameParentDto = exports.SetSubNameCategoryDto = exports.SetMemoDto = exports.SetProductDto = exports.ApplySplitRuleDto = exports.EditSplitDto = exports.SaveSplitsDto = exports.SplitDto = exports.ResetAccountTypeDto = exports.SetAccountCurrencyDto = exports.SetAccountTypeDto = exports.SetCurrencyDto = exports.CreateAccountDto = exports.EditTransactionDto = exports.ResetProductRuleDto = exports.MergeProductsDto = exports.SaveProductRuleDto = exports.ResetNameRuleDto = exports.SaveNameRuleDto = exports.SetNameAgenciesDto = exports.UpdateSplitGroupDto = exports.SplitGroupDto = exports.UpdateAgencyDto = exports.CreateAgencyDto = exports.AgencyRateDto = void 0;
const client_1 = require("@prisma/client");
const class_transformer_1 = require("class-transformer");
const class_validator_1 = require("class-validator");
const trim = ({ value }) => typeof value === 'string' ? value.trim() : value;
class AgencyRateDto {
    kind;
    mode;
    rate;
    amount;
}
exports.AgencyRateDto = AgencyRateDto;
__decorate([
    (0, class_validator_1.IsEnum)(client_1.TaxKind),
    __metadata("design:type", String)
], AgencyRateDto.prototype, "kind", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsEnum)(client_1.SplitRateMode),
    __metadata("design:type", String)
], AgencyRateDto.prototype, "mode", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsNumber)({ maxDecimalPlaces: 3 }, { message: 'Rate must be a number' }),
    (0, class_validator_1.Min)(0),
    (0, class_validator_1.Max)(100),
    __metadata("design:type", Number)
], AgencyRateDto.prototype, "rate", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsNumber)({ maxDecimalPlaces: 2 }, { message: 'Amount must be a number' }),
    (0, class_validator_1.Min)(0.01, { message: 'A fixed amount must be more than 0' }),
    (0, class_validator_1.Max)(999999999),
    __metadata("design:type", Number)
], AgencyRateDto.prototype, "amount", void 0);
class CreateAgencyDto {
    name;
    rates;
    category;
    active;
    groupId;
}
exports.CreateAgencyDto = CreateAgencyDto;
__decorate([
    (0, class_transformer_1.Transform)(trim),
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.IsNotEmpty)({ message: 'Give the split rule a name' }),
    (0, class_validator_1.MaxLength)(191),
    __metadata("design:type", String)
], CreateAgencyDto.prototype, "name", void 0);
__decorate([
    (0, class_validator_1.IsArray)(),
    (0, class_validator_1.ArrayMinSize)(1, { message: 'Give the split rule an In or an Out rate' }),
    (0, class_validator_1.ArrayMaxSize)(2),
    (0, class_validator_1.ValidateNested)({ each: true }),
    (0, class_transformer_1.Type)(() => AgencyRateDto),
    __metadata("design:type", Array)
], CreateAgencyDto.prototype, "rates", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_transformer_1.Transform)(trim),
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.MaxLength)(191),
    __metadata("design:type", Object)
], CreateAgencyDto.prototype, "category", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsBoolean)(),
    __metadata("design:type", Boolean)
], CreateAgencyDto.prototype, "active", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsInt)(),
    __metadata("design:type", Object)
], CreateAgencyDto.prototype, "groupId", void 0);
class UpdateAgencyDto {
    name;
    rates;
    category;
    active;
    groupId;
}
exports.UpdateAgencyDto = UpdateAgencyDto;
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_transformer_1.Transform)(trim),
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.IsNotEmpty)({ message: 'Give the split rule a name' }),
    (0, class_validator_1.MaxLength)(191),
    __metadata("design:type", String)
], UpdateAgencyDto.prototype, "name", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsArray)(),
    (0, class_validator_1.ArrayMinSize)(1, { message: 'Give the split rule an In or an Out rate' }),
    (0, class_validator_1.ArrayMaxSize)(2),
    (0, class_validator_1.ValidateNested)({ each: true }),
    (0, class_transformer_1.Type)(() => AgencyRateDto),
    __metadata("design:type", Array)
], UpdateAgencyDto.prototype, "rates", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_transformer_1.Transform)(trim),
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.MaxLength)(191),
    __metadata("design:type", Object)
], UpdateAgencyDto.prototype, "category", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsBoolean)(),
    __metadata("design:type", Boolean)
], UpdateAgencyDto.prototype, "active", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsInt)(),
    __metadata("design:type", Object)
], UpdateAgencyDto.prototype, "groupId", void 0);
class SplitGroupDto {
    name;
    active;
}
exports.SplitGroupDto = SplitGroupDto;
__decorate([
    (0, class_transformer_1.Transform)(trim),
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.IsNotEmpty)({ message: 'Give the group a name' }),
    (0, class_validator_1.MaxLength)(191),
    __metadata("design:type", String)
], SplitGroupDto.prototype, "name", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsBoolean)(),
    __metadata("design:type", Boolean)
], SplitGroupDto.prototype, "active", void 0);
class UpdateSplitGroupDto {
    name;
    active;
}
exports.UpdateSplitGroupDto = UpdateSplitGroupDto;
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_transformer_1.Transform)(trim),
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.IsNotEmpty)({ message: 'Give the group a name' }),
    (0, class_validator_1.MaxLength)(191),
    __metadata("design:type", String)
], UpdateSplitGroupDto.prototype, "name", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsBoolean)(),
    __metadata("design:type", Boolean)
], UpdateSplitGroupDto.prototype, "active", void 0);
class SetNameAgenciesDto {
    name;
    agencyIds;
    alone;
}
exports.SetNameAgenciesDto = SetNameAgenciesDto;
__decorate([
    (0, class_transformer_1.Transform)(trim),
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.IsNotEmpty)(),
    (0, class_validator_1.MaxLength)(191),
    __metadata("design:type", String)
], SetNameAgenciesDto.prototype, "name", void 0);
__decorate([
    (0, class_validator_1.IsArray)(),
    (0, class_validator_1.ArrayMaxSize)(50),
    (0, class_validator_1.IsInt)({ each: true }),
    __metadata("design:type", Array)
], SetNameAgenciesDto.prototype, "agencyIds", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsBoolean)(),
    __metadata("design:type", Boolean)
], SetNameAgenciesDto.prototype, "alone", void 0);
class SaveNameRuleDto {
    matchType;
    matchKey;
    name;
    category;
    scope;
    replace;
    subNameId;
}
exports.SaveNameRuleDto = SaveNameRuleDto;
__decorate([
    (0, class_validator_1.IsIn)(['NAME', 'DESCRIPTION', 'CONTAINS']),
    __metadata("design:type", String)
], SaveNameRuleDto.prototype, "matchType", void 0);
__decorate([
    (0, class_transformer_1.Transform)(trim),
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.IsNotEmpty)(),
    (0, class_validator_1.MaxLength)(191),
    __metadata("design:type", String)
], SaveNameRuleDto.prototype, "matchKey", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_transformer_1.Transform)(trim),
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.MaxLength)(191),
    __metadata("design:type", Object)
], SaveNameRuleDto.prototype, "name", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.MaxLength)(191),
    __metadata("design:type", Object)
], SaveNameRuleDto.prototype, "category", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsIn)(['ALWAYS', 'ONCE']),
    __metadata("design:type", String)
], SaveNameRuleDto.prototype, "scope", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsBoolean)(),
    __metadata("design:type", Boolean)
], SaveNameRuleDto.prototype, "replace", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsInt)(),
    __metadata("design:type", Object)
], SaveNameRuleDto.prototype, "subNameId", void 0);
class ResetNameRuleDto {
    matchType;
    matchKey;
}
exports.ResetNameRuleDto = ResetNameRuleDto;
__decorate([
    (0, class_validator_1.IsIn)(['NAME', 'DESCRIPTION', 'CONTAINS']),
    __metadata("design:type", String)
], ResetNameRuleDto.prototype, "matchType", void 0);
__decorate([
    (0, class_transformer_1.Transform)(trim),
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.IsNotEmpty)(),
    (0, class_validator_1.MaxLength)(191),
    __metadata("design:type", String)
], ResetNameRuleDto.prototype, "matchKey", void 0);
class SaveProductRuleDto {
    itemKey;
    category;
}
exports.SaveProductRuleDto = SaveProductRuleDto;
__decorate([
    (0, class_transformer_1.Transform)(trim),
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.IsNotEmpty)(),
    (0, class_validator_1.MaxLength)(191),
    __metadata("design:type", String)
], SaveProductRuleDto.prototype, "itemKey", void 0);
__decorate([
    (0, class_transformer_1.Transform)(trim),
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.IsNotEmpty)(),
    (0, class_validator_1.MaxLength)(191),
    __metadata("design:type", String)
], SaveProductRuleDto.prototype, "category", void 0);
class MergeProductsDto {
    from;
    into;
}
exports.MergeProductsDto = MergeProductsDto;
__decorate([
    (0, class_transformer_1.Transform)(trim),
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.IsNotEmpty)(),
    (0, class_validator_1.MaxLength)(191),
    __metadata("design:type", String)
], MergeProductsDto.prototype, "from", void 0);
__decorate([
    (0, class_transformer_1.Transform)(trim),
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.IsNotEmpty)(),
    (0, class_validator_1.MaxLength)(191),
    __metadata("design:type", String)
], MergeProductsDto.prototype, "into", void 0);
class ResetProductRuleDto {
    itemKey;
}
exports.ResetProductRuleDto = ResetProductRuleDto;
__decorate([
    (0, class_transformer_1.Transform)(trim),
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.IsNotEmpty)(),
    (0, class_validator_1.MaxLength)(191),
    __metadata("design:type", String)
], ResetProductRuleDto.prototype, "itemKey", void 0);
class EditTransactionDto {
    name;
    category;
    scope;
    replace;
}
exports.EditTransactionDto = EditTransactionDto;
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_transformer_1.Transform)(trim),
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.MaxLength)(191),
    __metadata("design:type", Object)
], EditTransactionDto.prototype, "name", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.MaxLength)(191),
    __metadata("design:type", Object)
], EditTransactionDto.prototype, "category", void 0);
__decorate([
    (0, class_validator_1.IsIn)(['ALWAYS', 'ONCE']),
    __metadata("design:type", String)
], EditTransactionDto.prototype, "scope", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsBoolean)(),
    __metadata("design:type", Boolean)
], EditTransactionDto.prototype, "replace", void 0);
class CreateAccountDto {
    name;
    type;
}
exports.CreateAccountDto = CreateAccountDto;
__decorate([
    (0, class_transformer_1.Transform)(trim),
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.IsNotEmpty)(),
    (0, class_validator_1.MaxLength)(191),
    __metadata("design:type", String)
], CreateAccountDto.prototype, "name", void 0);
__decorate([
    (0, class_validator_1.IsIn)(['INCOME', 'EXPENSE', 'ASSET', 'LIABILITY', 'EQUITY']),
    __metadata("design:type", String)
], CreateAccountDto.prototype, "type", void 0);
class SetCurrencyDto {
    home;
}
exports.SetCurrencyDto = SetCurrencyDto;
__decorate([
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.Matches)(/^[A-Za-z]{3}$/),
    __metadata("design:type", String)
], SetCurrencyDto.prototype, "home", void 0);
class SetAccountTypeDto {
    account;
    type;
}
exports.SetAccountTypeDto = SetAccountTypeDto;
__decorate([
    (0, class_transformer_1.Transform)(trim),
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.IsNotEmpty)(),
    (0, class_validator_1.MaxLength)(191),
    __metadata("design:type", String)
], SetAccountTypeDto.prototype, "account", void 0);
__decorate([
    (0, class_validator_1.IsIn)(['INCOME', 'EXPENSE', 'ASSET', 'LIABILITY', 'EQUITY']),
    __metadata("design:type", String)
], SetAccountTypeDto.prototype, "type", void 0);
class SetAccountCurrencyDto {
    account;
    currency;
}
exports.SetAccountCurrencyDto = SetAccountCurrencyDto;
__decorate([
    (0, class_transformer_1.Transform)(trim),
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.IsNotEmpty)(),
    (0, class_validator_1.MaxLength)(191),
    __metadata("design:type", String)
], SetAccountCurrencyDto.prototype, "account", void 0);
__decorate([
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.Matches)(/^[A-Za-z]{3}$/),
    __metadata("design:type", String)
], SetAccountCurrencyDto.prototype, "currency", void 0);
class ResetAccountTypeDto {
    account;
}
exports.ResetAccountTypeDto = ResetAccountTypeDto;
__decorate([
    (0, class_transformer_1.Transform)(trim),
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.IsNotEmpty)(),
    (0, class_validator_1.MaxLength)(191),
    __metadata("design:type", String)
], ResetAccountTypeDto.prototype, "account", void 0);
class SplitDto {
    id;
    name;
    itemName;
    category;
    amount;
    always;
}
exports.SplitDto = SplitDto;
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsNumber)(),
    __metadata("design:type", Number)
], SplitDto.prototype, "id", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_transformer_1.Transform)(trim),
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.MaxLength)(191),
    __metadata("design:type", Object)
], SplitDto.prototype, "name", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_transformer_1.Transform)(trim),
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.MaxLength)(191),
    __metadata("design:type", Object)
], SplitDto.prototype, "itemName", void 0);
__decorate([
    (0, class_transformer_1.Transform)(trim),
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.IsNotEmpty)(),
    (0, class_validator_1.MaxLength)(191),
    __metadata("design:type", String)
], SplitDto.prototype, "category", void 0);
__decorate([
    (0, class_validator_1.IsNumber)({ maxDecimalPlaces: 2 }),
    (0, class_validator_1.Min)(0),
    __metadata("design:type", Number)
], SplitDto.prototype, "amount", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsBoolean)(),
    __metadata("design:type", Boolean)
], SplitDto.prototype, "always", void 0);
class SaveSplitsDto {
    splits;
}
exports.SaveSplitsDto = SaveSplitsDto;
__decorate([
    (0, class_validator_1.IsArray)(),
    (0, class_validator_1.ArrayMaxSize)(50),
    (0, class_validator_1.ValidateNested)({ each: true }),
    (0, class_transformer_1.Type)(() => SplitDto),
    __metadata("design:type", Array)
], SaveSplitsDto.prototype, "splits", void 0);
class EditSplitDto {
    amount;
    name;
    nameScope;
    replace;
    category;
    categoryScope;
    itemName;
    always;
}
exports.EditSplitDto = EditSplitDto;
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsNumber)({ maxDecimalPlaces: 2 }),
    (0, class_validator_1.Min)(0),
    __metadata("design:type", Number)
], EditSplitDto.prototype, "amount", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_transformer_1.Transform)(trim),
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.IsNotEmpty)(),
    (0, class_validator_1.MaxLength)(191),
    __metadata("design:type", String)
], EditSplitDto.prototype, "name", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsIn)(['ALWAYS', 'ONCE']),
    __metadata("design:type", String)
], EditSplitDto.prototype, "nameScope", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsBoolean)(),
    __metadata("design:type", Boolean)
], EditSplitDto.prototype, "replace", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_transformer_1.Transform)(trim),
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.IsNotEmpty)(),
    (0, class_validator_1.MaxLength)(191),
    __metadata("design:type", String)
], EditSplitDto.prototype, "category", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsIn)(['ALL', 'SUB']),
    __metadata("design:type", String)
], EditSplitDto.prototype, "categoryScope", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_transformer_1.Transform)(trim),
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.MaxLength)(191),
    __metadata("design:type", String)
], EditSplitDto.prototype, "itemName", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsBoolean)(),
    __metadata("design:type", Boolean)
], EditSplitDto.prototype, "always", void 0);
class ApplySplitRuleDto {
    agencyId;
    groupId;
    scope;
}
exports.ApplySplitRuleDto = ApplySplitRuleDto;
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsInt)(),
    (0, class_validator_1.Min)(1),
    __metadata("design:type", Number)
], ApplySplitRuleDto.prototype, "agencyId", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsInt)(),
    (0, class_validator_1.Min)(1),
    __metadata("design:type", Number)
], ApplySplitRuleDto.prototype, "groupId", void 0);
__decorate([
    (0, class_validator_1.IsIn)(['ONE', 'NAME']),
    __metadata("design:type", String)
], ApplySplitRuleDto.prototype, "scope", void 0);
class SetProductDto {
    itemName;
}
exports.SetProductDto = SetProductDto;
__decorate([
    (0, class_transformer_1.Transform)(trim),
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.MaxLength)(191),
    __metadata("design:type", String)
], SetProductDto.prototype, "itemName", void 0);
class SetMemoDto {
    memo;
}
exports.SetMemoDto = SetMemoDto;
__decorate([
    (0, class_transformer_1.Transform)(trim),
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.MaxLength)(512),
    __metadata("design:type", String)
], SetMemoDto.prototype, "memo", void 0);
class SetSubNameCategoryDto {
    category;
}
exports.SetSubNameCategoryDto = SetSubNameCategoryDto;
__decorate([
    (0, class_transformer_1.Transform)(trim),
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.IsNotEmpty)(),
    (0, class_validator_1.MaxLength)(191),
    __metadata("design:type", String)
], SetSubNameCategoryDto.prototype, "category", void 0);
class SetSubNameParentDto {
    name;
}
exports.SetSubNameParentDto = SetSubNameParentDto;
__decorate([
    (0, class_transformer_1.Transform)(trim),
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.IsNotEmpty)(),
    (0, class_validator_1.MaxLength)(191),
    __metadata("design:type", String)
], SetSubNameParentDto.prototype, "name", void 0);
class SetAttachmentTransactionDto {
    transactionId;
}
exports.SetAttachmentTransactionDto = SetAttachmentTransactionDto;
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsInt)(),
    (0, class_validator_1.Min)(1),
    __metadata("design:type", Object)
], SetAttachmentTransactionDto.prototype, "transactionId", void 0);
class MoveStatementDto {
    accountName;
}
exports.MoveStatementDto = MoveStatementDto;
__decorate([
    (0, class_transformer_1.Transform)(trim),
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.IsNotEmpty)({ message: 'Enter an account name' }),
    (0, class_validator_1.MaxLength)(191),
    __metadata("design:type", String)
], MoveStatementDto.prototype, "accountName", void 0);
class MergeDto {
    from;
    into;
}
exports.MergeDto = MergeDto;
__decorate([
    (0, class_transformer_1.Transform)(trim),
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.IsNotEmpty)(),
    (0, class_validator_1.MaxLength)(191),
    __metadata("design:type", String)
], MergeDto.prototype, "from", void 0);
__decorate([
    (0, class_transformer_1.Transform)(trim),
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.IsNotEmpty)(),
    (0, class_validator_1.MaxLength)(191),
    __metadata("design:type", String)
], MergeDto.prototype, "into", void 0);
class MergeNamesDto {
    from;
    fromSubNameId;
    into;
    intoSubNameId;
}
exports.MergeNamesDto = MergeNamesDto;
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_transformer_1.Transform)(trim),
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.IsNotEmpty)(),
    (0, class_validator_1.MaxLength)(191),
    __metadata("design:type", String)
], MergeNamesDto.prototype, "from", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsInt)(),
    __metadata("design:type", Number)
], MergeNamesDto.prototype, "fromSubNameId", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_transformer_1.Transform)(trim),
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.IsNotEmpty)(),
    (0, class_validator_1.MaxLength)(191),
    __metadata("design:type", String)
], MergeNamesDto.prototype, "into", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsInt)(),
    __metadata("design:type", Number)
], MergeNamesDto.prototype, "intoSubNameId", void 0);
class MergeAccountsDto extends MergeDto {
    name;
}
exports.MergeAccountsDto = MergeAccountsDto;
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_transformer_1.Transform)(trim),
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.MaxLength)(191),
    __metadata("design:type", String)
], MergeAccountsDto.prototype, "name", void 0);
class RenameAccountDto {
    from;
    to;
}
exports.RenameAccountDto = RenameAccountDto;
__decorate([
    (0, class_transformer_1.Transform)(trim),
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.IsNotEmpty)(),
    (0, class_validator_1.MaxLength)(191),
    __metadata("design:type", String)
], RenameAccountDto.prototype, "from", void 0);
__decorate([
    (0, class_transformer_1.Transform)(trim),
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.IsNotEmpty)(),
    (0, class_validator_1.MaxLength)(191),
    __metadata("design:type", String)
], RenameAccountDto.prototype, "to", void 0);
class SetNameGroupDto {
    name;
    group;
}
exports.SetNameGroupDto = SetNameGroupDto;
__decorate([
    (0, class_transformer_1.Transform)(trim),
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.IsNotEmpty)(),
    (0, class_validator_1.MaxLength)(191),
    __metadata("design:type", String)
], SetNameGroupDto.prototype, "name", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.Matches)(/^(CUSTOMER|SUPPLIER|OTHER|g\d+)$/, { message: 'Pick a group' }),
    __metadata("design:type", Object)
], SetNameGroupDto.prototype, "group", void 0);
class NameGroupDto {
    name;
}
exports.NameGroupDto = NameGroupDto;
__decorate([
    (0, class_transformer_1.Transform)(trim),
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.IsNotEmpty)(),
    (0, class_validator_1.MaxLength)(64),
    __metadata("design:type", String)
], NameGroupDto.prototype, "name", void 0);
exports.NAME_FIELD_KINDS = [
    'PHONE',
    'EMAIL',
    'ADDRESS',
    'WEBSITE',
    'NOTE',
    'TEXT',
];
class NameFieldDto {
    kind;
    label;
    value;
}
exports.NameFieldDto = NameFieldDto;
__decorate([
    (0, class_validator_1.IsIn)(exports.NAME_FIELD_KINDS),
    __metadata("design:type", String)
], NameFieldDto.prototype, "kind", void 0);
__decorate([
    (0, class_transformer_1.Transform)(trim),
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.MaxLength)(64),
    __metadata("design:type", String)
], NameFieldDto.prototype, "label", void 0);
__decorate([
    (0, class_transformer_1.Transform)(trim),
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.MaxLength)(500),
    __metadata("design:type", String)
], NameFieldDto.prototype, "value", void 0);
class SetNameFieldsDto {
    name;
    fields;
}
exports.SetNameFieldsDto = SetNameFieldsDto;
__decorate([
    (0, class_transformer_1.Transform)(trim),
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.IsNotEmpty)(),
    (0, class_validator_1.MaxLength)(191),
    __metadata("design:type", String)
], SetNameFieldsDto.prototype, "name", void 0);
__decorate([
    (0, class_validator_1.IsArray)(),
    (0, class_validator_1.ArrayMaxSize)(30),
    (0, class_validator_1.ValidateNested)({ each: true }),
    (0, class_transformer_1.Type)(() => NameFieldDto),
    __metadata("design:type", Array)
], SetNameFieldsDto.prototype, "fields", void 0);
class SubNameSettingsDto {
    name;
    group;
    fields;
    agencyIds;
    alone;
}
exports.SubNameSettingsDto = SubNameSettingsDto;
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_transformer_1.Transform)(trim),
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.MaxLength)(191),
    __metadata("design:type", String)
], SubNameSettingsDto.prototype, "name", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.Matches)(/^(CUSTOMER|SUPPLIER|OTHER|g\d+)$/, { message: 'Pick a group' }),
    __metadata("design:type", Object)
], SubNameSettingsDto.prototype, "group", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsArray)(),
    (0, class_validator_1.ArrayMaxSize)(30),
    (0, class_validator_1.ValidateNested)({ each: true }),
    (0, class_transformer_1.Type)(() => NameFieldDto),
    __metadata("design:type", Array)
], SubNameSettingsDto.prototype, "fields", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsArray)(),
    (0, class_validator_1.ArrayMaxSize)(50),
    (0, class_validator_1.IsInt)({ each: true }),
    __metadata("design:type", Object)
], SubNameSettingsDto.prototype, "agencyIds", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsBoolean)(),
    __metadata("design:type", Boolean)
], SubNameSettingsDto.prototype, "alone", void 0);
//# sourceMappingURL=agency.dto.js.map