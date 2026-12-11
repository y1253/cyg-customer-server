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
exports.StartRecordingDto = void 0;
const class_transformer_1 = require("class-transformer");
const class_validator_1 = require("class-validator");
const feature_requests_store_1 = require("../../feature-requests/feature-requests.store");
const live_util_1 = require("../live.util");
const trim = ({ value }) => typeof value === 'string' ? value.trim() : value;
class StartRecordingDto {
    type;
    summary;
    details;
    bookId;
    voice;
    lang;
}
exports.StartRecordingDto = StartRecordingDto;
__decorate([
    (0, class_validator_1.IsIn)(feature_requests_store_1.FEATURE_TYPES),
    __metadata("design:type", String)
], StartRecordingDto.prototype, "type", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_transformer_1.Transform)(trim),
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.MaxLength)(feature_requests_store_1.SUMMARY_MAX),
    __metadata("design:type", String)
], StartRecordingDto.prototype, "summary", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_transformer_1.Transform)(trim),
    (0, class_validator_1.IsString)(),
    (0, class_validator_1.MaxLength)(feature_requests_store_1.REQUEST_MAX),
    __metadata("design:type", String)
], StartRecordingDto.prototype, "details", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_transformer_1.Type)(() => Number),
    (0, class_validator_1.IsInt)(),
    (0, class_validator_1.Min)(1),
    __metadata("design:type", Number)
], StartRecordingDto.prototype, "bookId", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsIn)(live_util_1.LIVE_VOICES),
    __metadata("design:type", String)
], StartRecordingDto.prototype, "voice", void 0);
__decorate([
    (0, class_validator_1.IsOptional)(),
    (0, class_validator_1.IsIn)(['en', 'fr']),
    __metadata("design:type", String)
], StartRecordingDto.prototype, "lang", void 0);
//# sourceMappingURL=start-recording.dto.js.map