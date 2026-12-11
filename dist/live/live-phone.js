"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.LivePhoneLine = void 0;
const fs_1 = require("fs");
const voice_util_1 = require("../voice/voice.util");
class LivePhoneLine {
    ws;
    onStart = () => undefined;
    onAudio = () => undefined;
    onStop = () => undefined;
    streamSid = null;
    callSid = null;
    startedAt = null;
    customer = new voice_util_1.MuLawTrack();
    agent = new voice_util_1.MuLawTrack();
    stopped = false;
    constructor(ws) {
        this.ws = ws;
        ws.on('message', (raw, isBinary) => {
            if (!isBinary)
                this.onMessage(String(raw));
        });
        ws.on('close', () => this.stop());
        ws.on('error', () => undefined);
    }
    get open() {
        return !this.stopped && this.ws.readyState === 1;
    }
    onMessage(text) {
        let msg;
        try {
            msg = JSON.parse(text);
        }
        catch {
            return;
        }
        switch (msg.event) {
            case 'start': {
                if (this.startedAt !== null)
                    return;
                this.startedAt = Date.now();
                this.streamSid = msg.start?.streamSid ?? msg.streamSid ?? null;
                this.callSid = msg.start?.callSid ?? null;
                this.onStart(msg.start?.customParameters?.token ?? null, this.callSid);
                return;
            }
            case 'media': {
                const payload = msg.media?.payload;
                if (!payload || this.startedAt === null)
                    return;
                if (msg.media?.track && msg.media.track !== 'inbound')
                    return;
                this.customer.writeAt(this.customer.samples, Buffer.from(payload, 'base64'));
                this.onAudio(payload);
                return;
            }
            case 'stop':
                this.stop();
                return;
            default:
                return;
        }
    }
    play(delta) {
        if (!this.open)
            return;
        this.agent.writeAt(Math.max(this.customer.samples, this.agent.samples), Buffer.from(delta, 'base64'));
        this.send({
            event: 'media',
            streamSid: this.streamSid,
            media: { payload: delta },
        });
    }
    clear() {
        if (this.open)
            this.send({ event: 'clear', streamSid: this.streamSid });
    }
    close() {
        try {
            this.ws.close();
        }
        catch {
        }
        this.stop();
    }
    stop() {
        if (this.stopped)
            return;
        this.stopped = true;
        this.onStop();
    }
    send(msg) {
        if (this.ws.readyState === 1)
            this.ws.send(JSON.stringify(msg));
    }
    get seconds() {
        return Math.max(this.customer.samples, this.agent.samples) / 8000;
    }
    async writeWav(path, recordingStartedAt) {
        const len = Math.max(this.customer.samples, this.agent.samples);
        if (!len || this.startedAt === null)
            return null;
        await fs_1.promises.writeFile(path, (0, voice_util_1.muLawStereoWav)(this.customer.toBuffer(len), this.agent.toBuffer(len)));
        const zero = recordingStartedAt ?? this.startedAt;
        return { path, offsetSec: (this.startedAt - zero) / 1000 };
    }
}
exports.LivePhoneLine = LivePhoneLine;
//# sourceMappingURL=live-phone.js.map