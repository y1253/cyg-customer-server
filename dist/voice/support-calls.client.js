"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SupportCallsClient = void 0;
const jwt_1 = require("@nestjs/jwt");
const mail_service_1 = require("../mail/mail.service");
class SupportCallsClient {
    config;
    constructor(config) {
        this.config = config;
    }
    start(callSid) {
        return this.post(callSid, 'start', {});
    }
    async tool(callSid, name, args) {
        let parsed;
        try {
            parsed = JSON.parse(args || '{}');
        }
        catch {
            return 'The arguments were not valid JSON.';
        }
        const { result } = (await this.post(callSid, 'tool', {
            name,
            args: parsed,
        }));
        return JSON.stringify(result ?? null);
    }
    async said(callSid, who, text) {
        await this.post(callSid, 'said', { who, text: text.slice(0, 5000) });
    }
    async ended(callSid, durationSec) {
        await this.post(callSid, 'ended', { durationSec });
    }
    async post(callSid, step, body) {
        const secret = (this.config.get('CUSTOMER_JWT_SECRET') ?? '').trim();
        if (!secret)
            throw new Error('CUSTOMER_JWT_SECRET is not set');
        const base = (this.config.get('INTERNAL_API_URL') ?? 'http://localhost:3000/api').replace(/\/+$/, '');
        const token = new jwt_1.JwtService({ secret }).sign({ typ: mail_service_1.CUSTOMER_SYSTEM_TOKEN_TYPE }, { expiresIn: '2m' });
        const res = await fetch(`${base}/ai-support-system/calls/${encodeURIComponent(callSid)}/${step}`, {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${token}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(30_000),
        });
        if (!res.ok)
            throw new Error(`the internal API answered ${res.status} to "${step}"`);
        return res.status === 204 ? null : res.json();
    }
}
exports.SupportCallsClient = SupportCallsClient;
//# sourceMappingURL=support-calls.client.js.map