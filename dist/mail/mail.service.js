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
var MailService_1;
Object.defineProperty(exports, "__esModule", { value: true });
exports.MailService = exports.CUSTOMER_SYSTEM_TOKEN_TYPE = void 0;
exports.systemAddresses = systemAddresses;
const common_1 = require("@nestjs/common");
const config_1 = require("@nestjs/config");
const jwt_1 = require("@nestjs/jwt");
exports.CUSTOMER_SYSTEM_TOKEN_TYPE = 'customer-system';
let MailService = MailService_1 = class MailService {
    config;
    logger = new common_1.Logger(MailService_1.name);
    constructor(config) {
        this.config = config;
    }
    get configured() {
        return !!this.secret();
    }
    async send(opts) {
        if (!this.configured)
            throw new Error('CUSTOMER_JWT_SECRET is not set');
        const kind = opts.kind ?? 'NOTIFICATION';
        const form = new FormData();
        form.append('kind', kind);
        form.append('to', opts.to);
        form.append('subject', opts.subject);
        form.append('text', opts.text);
        if (opts.html)
            form.append('html', opts.html);
        if (opts.replyTo)
            form.append('replyTo', opts.replyTo);
        form.append('fromName', opts.fromName ?? 'CYG Finance');
        for (const a of opts.attachments ?? [])
            form.append('files', new Blob([new Uint8Array(a.content)], {
                type: a.contentType || 'application/octet-stream',
            }), a.filename);
        const started = Date.now();
        let res;
        try {
            res = await fetch(`${this.base()}/system-mail/send`, {
                method: 'POST',
                headers: { Authorization: `Bearer ${this.token()}` },
                body: form,
                signal: AbortSignal.timeout(60_000),
            });
        }
        catch (err) {
            throw new Error(`the internal mail service is unreachable: ${err instanceof Error ? err.message : String(err)}`);
        }
        if (!res.ok) {
            const body = (await res.json().catch(() => null));
            const reason = Array.isArray(body?.message)
                ? body.message.join('; ')
                : (body?.message ?? '');
            throw new Error(`the internal mail service answered ${res.status}${reason ? `: ${reason}` : ''}`);
        }
        this.logger.log(`sent ${kind.toLowerCase()} mail to ${mask(opts.to)} in ${Date.now() - started}ms`);
    }
    addresses() {
        return systemAddresses(this.config);
    }
    secret() {
        return (this.config.get('CUSTOMER_JWT_SECRET') ?? '').trim();
    }
    base() {
        return internalBase(this.config);
    }
    token() {
        return systemToken(this.secret());
    }
};
exports.MailService = MailService;
exports.MailService = MailService = MailService_1 = __decorate([
    (0, common_1.Injectable)(),
    __metadata("design:paramtypes", [config_1.ConfigService])
], MailService);
function internalBase(config) {
    return (config.get('INTERNAL_API_URL') ?? 'http://localhost:3000/api').replace(/\/+$/, '');
}
function systemToken(secret) {
    return new jwt_1.JwtService({ secret }).sign({ typ: exports.CUSTOMER_SYSTEM_TOKEN_TYPE }, { expiresIn: '2m' });
}
let addressCache = null;
const ADDRESS_TTL_MS = 10 * 60_000;
const addressLogger = new common_1.Logger('SystemAddresses');
async function systemAddresses(config) {
    if (addressCache && Date.now() - addressCache.at < ADDRESS_TTL_MS)
        return addressCache.value;
    try {
        const secret = (config.get('CUSTOMER_JWT_SECRET') ?? '').trim();
        if (!secret)
            throw new Error('CUSTOMER_JWT_SECRET is not set');
        const res = await fetch(`${internalBase(config)}/system-mail/addresses`, {
            headers: { Authorization: `Bearer ${systemToken(secret)}` },
            signal: AbortSignal.timeout(10_000),
        });
        if (!res.ok)
            throw new Error(`answered ${res.status}`);
        const body = (await res.json());
        const value = {
            agent: body.agent ?? null,
            notification: body.notification ?? null,
        };
        addressCache = { at: Date.now(), value };
        return value;
    }
    catch (err) {
        addressLogger.warn(`system mail addresses not read: ${err instanceof Error ? err.message : String(err)}`);
        return addressCache?.value ?? { agent: null, notification: null };
    }
}
function mask(email) {
    const [user, domain] = email.split('@');
    return domain ? `${(user ?? '').slice(0, 1)}***@${domain}` : '***';
}
//# sourceMappingURL=mail.service.js.map