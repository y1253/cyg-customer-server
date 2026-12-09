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
exports.LiveController = void 0;
const common_1 = require("@nestjs/common");
const customer_jwt_guard_1 = require("../customer-auth/customer-jwt.guard");
const start_live_session_dto_1 = require("./dto/start-live-session.dto");
const start_recording_dto_1 = require("./dto/start-recording.dto");
const live_service_1 = require("./live.service");
let LiveController = class LiveController {
    live;
    constructor(live) {
        this.live = live;
    }
    list(req) {
        return this.live.list(req.user.customerId);
    }
    start(req, dto) {
        return this.live.start(req.user.customerId, dto);
    }
    record(req, dto) {
        return this.live.startRecording(req.user.customerId, dto);
    }
    stop(req, id) {
        this.live.stop(req.user.customerId, id);
    }
    transcript(req, id) {
        return this.live.transcript(req.user.customerId, id);
    }
};
exports.LiveController = LiveController;
__decorate([
    (0, common_1.Get)(),
    __param(0, (0, common_1.Req)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object]),
    __metadata("design:returntype", Promise)
], LiveController.prototype, "list", null);
__decorate([
    (0, common_1.Post)(),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, start_live_session_dto_1.StartLiveSessionDto]),
    __metadata("design:returntype", Promise)
], LiveController.prototype, "start", null);
__decorate([
    (0, common_1.Post)('record'),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Body)()),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, start_recording_dto_1.StartRecordingDto]),
    __metadata("design:returntype", Promise)
], LiveController.prototype, "record", null);
__decorate([
    (0, common_1.Post)(':id/stop'),
    (0, common_1.HttpCode)(204),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Param)('id', common_1.ParseIntPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Number]),
    __metadata("design:returntype", void 0)
], LiveController.prototype, "stop", null);
__decorate([
    (0, common_1.Get)(':id/transcript'),
    __param(0, (0, common_1.Req)()),
    __param(1, (0, common_1.Param)('id', common_1.ParseIntPipe)),
    __metadata("design:type", Function),
    __metadata("design:paramtypes", [Object, Number]),
    __metadata("design:returntype", Promise)
], LiveController.prototype, "transcript", null);
exports.LiveController = LiveController = __decorate([
    (0, common_1.Controller)('live/sessions'),
    (0, common_1.UseGuards)(customer_jwt_guard_1.CustomerJwtGuard),
    __metadata("design:paramtypes", [live_service_1.LiveService])
], LiveController);
//# sourceMappingURL=live.controller.js.map