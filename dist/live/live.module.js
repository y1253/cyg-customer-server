"use strict";
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.LiveModule = void 0;
const common_1 = require("@nestjs/common");
const jwt_1 = require("@nestjs/jwt");
const openai_client_1 = require("../ai/openai.client");
const assistant_module_1 = require("../assistant/assistant.module");
const customer_auth_module_1 = require("../customer-auth/customer-auth.module");
const messaging_module_1 = require("../messaging/messaging.module");
const voice_module_1 = require("../voice/voice.module");
const live_controller_1 = require("./live.controller");
const live_gateway_1 = require("./live.gateway");
const live_service_1 = require("./live.service");
let LiveModule = class LiveModule {
};
exports.LiveModule = LiveModule;
exports.LiveModule = LiveModule = __decorate([
    (0, common_1.Module)({
        imports: [
            assistant_module_1.AssistantModule,
            customer_auth_module_1.CustomerAuthModule,
            messaging_module_1.MessagingModule,
            voice_module_1.VoiceModule,
            jwt_1.JwtModule.register({}),
        ],
        controllers: [live_controller_1.LiveController],
        providers: [live_service_1.LiveService, live_gateway_1.LiveGateway, openai_client_1.OpenAiClient],
    })
], LiveModule);
//# sourceMappingURL=live.module.js.map