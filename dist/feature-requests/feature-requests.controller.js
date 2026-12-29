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
const platform_express_1 = require("@nestjs/platform-express");
const customer_jwt_guard_1 = require("../customer-auth/customer-jwt.guard");
const create_feature_request_dto_1 = require("./dto/create-feature-request.dto");
const send_request_chat_dto_1 = require("./dto/send-request-chat.dto");
const set_request_contact_dto_1 = require("./dto/set-request-contact.dto");
const feature_requests_service_1 = require("./feature-requests.service");
const request_attachments_1 = require("./request-attachments");
function inlineName(filename) {
    const ascii = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '');
    return `inline; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}
let FeatureRequestsController = class FeatureRequestsController {
    requests;
    constructor(requests) {
        this.requests = requests;
    }
    list(req) {
        return this.requests.listForCustomer(req.user.customerId);
    }
    create(req, dto, files) {
        return this.requests.createForCustomer(req.user.customerId, dto, files ?? []);
    }
    async attachment(req, attachmentId, res) {
        const f = await this.requests.attachmentFile(req.user.customerId, attachmentId);
        res.set({
            'Content-Type': f.mimeType,
            'Content-Length': String(f.size),
            'Content-Disposition': inlineName(f.filename),
            'Cache-Control': 'private, no-store',
        });
        return new common_1.StreamableFile(f.stream);
    }
    async removeAttachment(req, attachmentId) {
        await this.requests.removeAttachment(req.user.customerId, attachmentId);
        return { ok: true };
    }
    addAttachments(req, id, files) {
        return this.requests.addAttachments(req.user.customerId, id, files ?? []);
    }
    setContact(req, id, dto) {
        return this.requests.setContact(req.user.customerId, id, dto.method ?? null);
    }
    chat(req, id) {
        return this.requests.chatForCustomer(req.user.customerId, id);
    }
    sendChat(req, id, dto) {
        return this.requests.sendChatForCustomer(req.user.customerId, id, dto.text);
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
    (0, common_1.UseInterceptors)((0, platform_express_1.FilesInterceptor)('files', request_attachments_1.MAX_FILES_PER_LINK, request_attachments_1.REQUEST_UPLOAD_OPTIONS)),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Body)()),
    __param(2, (0, common_1.UploadedFiles)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, create_feature_request_dto_1.CreateFeatureRequestDto, Object]),
    __metadata("design:returntype", Promise)
], FeatureRequestsController.prototype, "create", null);
__decorate([
    (0, common_1.Get)('attachments/:attachmentId'),
    (0, common_1.UseGuards)(customer_jwt_guard_1.CustomerJwtGuard),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Param)('attachmentId', common_1.ParseIntPipe)),
    __param(2, (0, common_1.Res)({ passthrough: true })),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Number, Object]),
    __metadata("design:returntype", Promise)
], FeatureRequestsController.prototype, "attachment", null);
__decorate([
    (0, common_1.Delete)('attachments/:attachmentId'),
    (0, common_1.UseGuards)(customer_jwt_guard_1.CustomerJwtGuard),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Param)('attachmentId', common_1.ParseIntPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Number]),
    __metadata("design:returntype", Promise)
], FeatureRequestsController.prototype, "removeAttachment", null);
__decorate([
    (0, common_1.Post)(':id/attachments'),
    (0, common_1.UseGuards)(customer_jwt_guard_1.CustomerJwtGuard),
    (0, common_1.UseInterceptors)((0, platform_express_1.FilesInterceptor)('files', request_attachments_1.MAX_FILES_PER_LINK, request_attachments_1.REQUEST_UPLOAD_OPTIONS)),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Param)('id', common_1.ParseIntPipe)),
    __param(2, (0, common_1.UploadedFiles)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Number, Object]),
    __metadata("design:returntype", Promise)
], FeatureRequestsController.prototype, "addAttachments", null);
__decorate([
    (0, common_1.Patch)(':id/contact'),
    (0, common_1.UseGuards)(customer_jwt_guard_1.CustomerJwtGuard),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Param)('id', common_1.ParseIntPipe)),
    __param(2, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Number, set_request_contact_dto_1.SetRequestContactDto]),
    __metadata("design:returntype", Promise)
], FeatureRequestsController.prototype, "setContact", null);
__decorate([
    (0, common_1.Get)(':id/chat'),
    (0, common_1.UseGuards)(customer_jwt_guard_1.CustomerJwtGuard),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Param)('id', common_1.ParseIntPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Number]),
    __metadata("design:returntype", Promise)
], FeatureRequestsController.prototype, "chat", null);
__decorate([
    (0, common_1.Post)(':id/chat'),
    (0, common_1.UseGuards)(customer_jwt_guard_1.CustomerJwtGuard),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Param)('id', common_1.ParseIntPipe)),
    __param(2, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Number, send_request_chat_dto_1.SendRequestChatDto]),
    __metadata("design:returntype", Promise)
], FeatureRequestsController.prototype, "sendChat", null);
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