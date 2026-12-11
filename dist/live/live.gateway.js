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
var LiveGateway_1;
Object.defineProperty(exports, "__esModule", { value: true });
exports.LiveGateway = void 0;
const common_1 = require("@nestjs/common");
const config_1 = require("@nestjs/config");
const jwt_1 = require("@nestjs/jwt");
const ws_1 = require("ws");
const customer_auth_service_1 = require("../customer-auth/customer-auth.service");
const live_phone_1 = require("./live-phone");
const live_service_1 = require("./live.service");
const live_util_1 = require("./live.util");
const AUTH_TIMEOUT_MS = 10_000;
const MAX_FRAME_BYTES = 8 * 1024 * 1024;
let LiveGateway = LiveGateway_1 = class LiveGateway {
    live;
    auth;
    jwt;
    config;
    logger = new common_1.Logger(LiveGateway_1.name);
    wss = new ws_1.WebSocketServer({
        noServer: true,
        maxPayload: MAX_FRAME_BYTES,
    });
    phones = new ws_1.WebSocketServer({ noServer: true });
    ping = null;
    constructor(live, auth, jwt, config) {
        this.live = live;
        this.auth = auth;
        this.jwt = jwt;
        this.config = config;
    }
    attach(server) {
        server.on('upgrade', (req, socket, head) => {
            const path = (req.url ?? '').split('?')[0];
            if (path === live_util_1.LIVE_PHONE_PATH) {
                this.phones.handleUpgrade(req, socket, head, (ws) => this.acceptPhone(ws));
                return;
            }
            if (path !== live_util_1.LIVE_WS_PATH)
                return;
            this.wss.handleUpgrade(req, socket, head, (ws) => this.accept(ws));
        });
        this.ping = setInterval(() => {
            for (const c of this.wss.clients)
                c.ping();
        }, 30_000);
        this.logger.log(`live socket on ${live_util_1.LIVE_WS_PATH}`);
    }
    acceptPhone(ws) {
        const line = new live_phone_1.LivePhoneLine(ws);
        const timer = setTimeout(() => {
            if (line.startedAt === null)
                line.close();
        }, AUTH_TIMEOUT_MS);
        line.onStart = (token) => {
            clearTimeout(timer);
            this.live.phoneStarted(line, token);
        };
    }
    accept(ws) {
        let client = null;
        const timer = setTimeout(() => {
            if (!client)
                ws.close(4001, 'auth');
        }, AUTH_TIMEOUT_MS);
        ws.on('message', (data, isBinary) => {
            if (isBinary) {
                if (client)
                    this.live.onBinary(client, toBuffer(data));
                return;
            }
            let msg;
            try {
                msg = JSON.parse(toBuffer(data).toString('utf8'));
            }
            catch {
                return;
            }
            if (!client) {
                if (msg.type !== 'auth')
                    return;
                void this.verify(msg.token).then((customerId) => {
                    if (customerId === null || ws.readyState !== ws.OPEN) {
                        ws.close(4001, 'auth');
                        return;
                    }
                    clearTimeout(timer);
                    client = { ws, customerId, recordingFor: null };
                    this.live.addSocket(client);
                    ws.send(JSON.stringify({ type: 'ready' }));
                });
                return;
            }
            this.live.onMessage(client, msg);
        });
        ws.on('close', () => {
            clearTimeout(timer);
            if (client)
                this.live.removeSocket(client);
        });
        ws.on('error', () => undefined);
    }
    async verify(token) {
        if (typeof token !== 'string' || !token)
            return null;
        try {
            const payload = await this.jwt.verifyAsync(token, {
                secret: this.config.getOrThrow('CUSTOMER_JWT_SECRET'),
            });
            if (payload.typ !== customer_auth_service_1.CUSTOMER_TOKEN_TYPE ||
                typeof payload.sub !== 'number')
                return null;
            const customer = await this.auth.findActive(payload.sub);
            if (!customer)
                return null;
            if (customer.passwordChangedAt &&
                (payload.iat ?? 0) <
                    Math.floor(customer.passwordChangedAt.getTime() / 1000))
                return null;
            return customer.id;
        }
        catch {
            return null;
        }
    }
    onModuleDestroy() {
        if (this.ping)
            clearInterval(this.ping);
        for (const c of this.wss.clients)
            c.terminate();
        for (const c of this.phones.clients)
            c.terminate();
        this.wss.close();
        this.phones.close();
    }
};
exports.LiveGateway = LiveGateway;
exports.LiveGateway = LiveGateway = LiveGateway_1 = __decorate([
    (0, common_1.Injectable)(),
    __metadata("design:paramtypes", [live_service_1.LiveService,
        customer_auth_service_1.CustomerAuthService,
        jwt_1.JwtService,
        config_1.ConfigService])
], LiveGateway);
function toBuffer(data) {
    if (Buffer.isBuffer(data))
        return data;
    if (Array.isArray(data))
        return Buffer.concat(data);
    return Buffer.from(data);
}
//# sourceMappingURL=live.gateway.js.map