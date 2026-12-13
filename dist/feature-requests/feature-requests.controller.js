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
exports.FeatureRequestsController = void 0;
const common_1 = require("@nestjs/common");
const customer_jwt_guard_1 = require("../customer-auth/customer-jwt.guard");
const create_feature_request_dto_1 = require("./dto/create-feature-request.dto");
const feature_requests_service_1 = require("./feature-requests.service");
let FeatureRequestsController = class FeatureRequestsController {
    requests;
    constructor(requests) {
        this.requests = requests;
    }
    list(req) {
        return this.requests.listForCustomer(req.user.customerId);
    }
    create(req, dto) {
        return this.requests.createForCustomer(req.user.customerId, dto);
    }
    remove(req, id) {
        return this.requests.removeForCustomer(req.user.customerId, id);
    }
    videoLink(req, videoId) {
        return this.requests.videoLink(req.user.customerId, videoId);
    }
    async video(videoId, token, range, res) {
        await this.requests.streamVideo(videoId, token ?? '', range, res);
    }
};
exports.FeatureRequestsController = FeatureRequestsController;
__decorate([
    (0, common_1.Get)(),
    (0, common_1.UseGuards)(customer_jwt_guard_1.CustomerJwtGuard),
    __param(0, (0, common_1.Req)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object]),
    __metadata("design:returntype", Promise)
], FeatureRequestsController.prototype, "list", null);
__decorate([
    (0, common_1.Post)(),
    (0, common_1.UseGuards)(customer_jwt_guard_1.CustomerJwtGuard),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, create_feature_request_dto_1.CreateFeatureRequestDto]),
    __metadata("design:returntype", Promise)
], FeatureRequestsController.prototype, "create", null);
__decorate([
    (0, common_1.Delete)(':id'),
    (0, common_1.UseGuards)(customer_jwt_guard_1.CustomerJwtGuard),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Param)('id', common_1.ParseIntPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Number]),
    __metadata("design:returntype", Promise)
], FeatureRequestsController.prototype, "remove", null);
__decorate([
    (0, common_1.Get)('videos/:videoId/link'),
    (0, common_1.UseGuards)(customer_jwt_guard_1.CustomerJwtGuard),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Param)('videoId', common_1.ParseIntPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Number]),
    __metadata("design:returntype", Promise)
], FeatureRequestsController.prototype, "videoLink", null);
__decorate([
    (0, common_1.Get)('videos/:videoId'),
    __param(0, (0, common_1.Param)('videoId', common_1.ParseIntPipe)),
    __param(1, (0, common_1.Query)('t')),
    __param(2, (0, common_1.Headers)('range')),
    __param(3, (0, common_1.Res)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Number, Object, Object, Object]),
    __metadata("design:returntype", Promise)
], FeatureRequestsController.prototype, "video", null);
exports.FeatureRequestsController = FeatureRequestsController = __decorate([
    (0, common_1.Controller)('feature-requests'),
    __metadata("design:paramtypes", [feature_requests_service_1.FeatureRequestsService])
], FeatureRequestsController);
//# sourceMappingURL=feature-requests.controller.js.map