"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.LiveRun = void 0;
exports.spokenAnswer = spokenAnswer;
const common_1 = require("@nestjs/common");
const fs_1 = require("fs");
const ws_1 = __importDefault(require("ws"));
const live_util_1 = require("./live.util");
const RECORDING_MAX_BYTES = 800 * 1024 * 1024;
const RECORDING_GRACE_MS = 15_000;
const str = (v, fallback = '') => typeof v === 'string' ? v : fallback;
class LiveRun {
    id;
    customerId;
    scope;
    callId;
    model;
    recordingPath;
    host;
    opening;
    logger = new common_1.Logger(`LiveRun`);
    startedAt = Date.now();
    transcript = [];
    page = null;
    pointer = null;
    featureRequestId = null;
    ending = false;
    ws = null;
    frame = null;
    sentFrame = null;
    sentFrameAt = 0;
    responding = false;
    wantResponse = null;
    timers = [];
    recording = null;
    recordingBytes = 0;
    recordingClosed = null;
    recordingDone;
    recordingEnded;
    constructor(id, customerId, scope, callId, model, recordingPath, host, opening) {
        this.id = id;
        this.customerId = customerId;
        this.scope = scope;
        this.callId = callId;
        this.model = model;
        this.recordingPath = recordingPath;
        this.host = host;
        this.opening = opening;
        this.recordingEnded = new Promise((resolve) => {
            this.recordingDone = resolve;
        });
    }
    get elapsed() {
        return Math.round((Date.now() - this.startedAt) / 1000);
    }
    get hasRecording() {
        return this.recordingBytes > 0;
    }
    connect(key, connect) {
        const url = `wss://api.openai.com/v1/realtime?call_id=${encodeURIComponent(this.callId)}`;
        const headers = { Authorization: `Bearer ${key}` };
        this.ws = connect ? connect(url, headers) : new ws_1.default(url, { headers });
        this.ws.on('open', () => {
            if (this.browserReady)
                this.greet();
            else
                this.timers.push(setTimeout(() => this.greet(), 8_000));
        });
        this.ws.on('message', (raw) => {
            void this.onEvent(String(raw)).catch((err) => this.logger.warn(`session ${this.id}: ${err instanceof Error ? err.message : String(err)}`));
        });
        this.ws.on('close', () => this.host.ended(this, 'the call ended'));
        this.ws.on('error', (err) => {
            this.logger.warn(`session ${this.id} sideband: ${err.message}`);
        });
        const max = live_util_1.LIVE_MAX_MINUTES * 60_000;
        this.timers.push(setTimeout(() => this.respond({
            instructions: 'Tell the customer, briefly, that the live session ends in two minutes, and offer to file what they asked for now.',
        }), max - live_util_1.LIVE_WARN_BEFORE_MS), setTimeout(() => this.host.ended(this, 'time limit'), max));
    }
    confirming = false;
    greeted = false;
    browserReady = false;
    greet() {
        this.browserReady = true;
        if (this.greeted || this.ws?.readyState !== ws_1.default.OPEN)
            return;
        this.greeted = true;
        this.addScreen(true);
        this.respond({ instructions: this.opening });
    }
    onPointer(raw) {
        const p = (0, live_util_1.cleanPointer)(raw);
        if (p)
            this.pointer = p;
    }
    onPage(raw) {
        const p = (0, live_util_1.cleanPage)(raw);
        if (p)
            this.page = p;
    }
    onFrame(raw) {
        const f = (0, live_util_1.cleanFrame)(raw);
        if (f)
            this.frame = f;
    }
    onRecording(chunk) {
        if (this.recordingClosed ||
            this.recordingBytes + chunk.length > RECORDING_MAX_BYTES)
            return;
        if (!this.recording) {
            this.recording = (0, fs_1.createWriteStream)(this.recordingPath);
            this.recording.on('error', (err) => this.logger.warn(`session ${this.id} recording: ${err.message}`));
        }
        this.recording.write(chunk);
        this.recordingBytes += chunk.length;
    }
    endRecording() {
        if (!this.recordingClosed) {
            const stream = this.recording;
            this.recordingClosed = stream
                ? new Promise((resolve) => stream.end(() => resolve()))
                : Promise.resolve();
            void this.recordingClosed.then(() => this.recordingDone());
        }
        return this.recordingClosed;
    }
    async waitForRecording() {
        await Promise.race([
            this.recordingEnded,
            new Promise((r) => setTimeout(r, RECORDING_GRACE_MS)),
        ]);
        await this.endRecording();
    }
    close() {
        this.ending = true;
        for (const t of this.timers)
            clearTimeout(t);
        this.timers = [];
        try {
            this.ws?.close();
        }
        catch {
        }
    }
    note(who, text) {
        const t = text.trim();
        if (t)
            this.transcript.push({ t: this.elapsed, who, text: t.slice(0, 2000) });
    }
    send(ev) {
        if (this.ws?.readyState === ws_1.default.OPEN)
            this.ws.send(JSON.stringify(ev));
    }
    respond(response = {}) {
        if (this.ending)
            return;
        if (this.responding) {
            this.wantResponse = response;
            return;
        }
        this.responding = true;
        this.send({ type: 'response.create', response });
    }
    addScreen(force = false, extra = '') {
        const note = [extra, (0, live_util_1.contextNote)(this.page, this.pointer)]
            .filter(Boolean)
            .join('\n');
        const content = [];
        if (note)
            content.push({ type: 'input_text', text: note });
        const fresh = this.frame &&
            (force ||
                this.frame !== this.sentFrame ||
                Date.now() - this.sentFrameAt > live_util_1.FRAME_RESEND_MS);
        if (fresh && this.frame) {
            content.push({ type: 'input_image', image_url: this.frame });
            this.sentFrame = this.frame;
            this.sentFrameAt = Date.now();
        }
        if (!content.length)
            return;
        this.send({
            type: 'conversation.item.create',
            item: { type: 'message', role: 'user', content },
        });
    }
    async onEvent(text) {
        let ev;
        try {
            ev = JSON.parse(text);
        }
        catch {
            return;
        }
        switch (ev.type) {
            case 'input_audio_buffer.committed':
                this.addScreen();
                this.respond();
                return;
            case 'conversation.item.input_audio_transcription.completed':
                if (typeof ev.transcript === 'string') {
                    this.note('USER', ev.transcript);
                    const answer = this.confirming ? spokenAnswer(ev.transcript) : null;
                    if (answer !== null)
                        this.host.confirm(this, answer);
                }
                this.host.usage(this, 'transcribe', ev.usage);
                return;
            case 'response.output_audio_transcript.done':
            case 'response.audio_transcript.done':
                if (typeof ev.transcript === 'string')
                    this.note('AGENT', ev.transcript);
                return;
            case 'response.created':
                this.responding = true;
                return;
            case 'response.done': {
                this.responding = false;
                const response = ev.response;
                this.host.usage(this, 'realtime', response?.usage);
                const next = this.wantResponse;
                this.wantResponse = null;
                if (next)
                    this.respond(next);
                return;
            }
            case 'response.function_call_arguments.done':
                await this.runTool(str(ev.name), str(ev.arguments, '{}'), str(ev.call_id));
                return;
            case 'error': {
                const err = ev.error;
                const msg = str(err?.message, 'error');
                if (/active response/i.test(msg))
                    return;
                this.logger.warn(`session ${this.id} OpenAI: ${msg}`);
                return;
            }
            default:
                return;
        }
    }
    async runTool(name, rawArgs, callId) {
        let args = {};
        try {
            args = JSON.parse(rawArgs || '{}') ?? {};
        }
        catch {
        }
        let output;
        let picture = false;
        try {
            if (name === 'navigate' && !(0, live_util_1.navigablePath)(args.path)) {
                output = JSON.stringify({
                    error: 'Only a page of the dashboard (/dashboard/…).',
                });
            }
            else if (live_util_1.BROWSER_TOOLS.has(name)) {
                const asks = name === live_util_1.CLICK_TOOL.name || name === live_util_1.TYPE_TEXT_TOOL.name;
                this.confirming = asks;
                const answer = await this.host
                    .command(this, { action: name, ...args }, asks ? live_util_1.CONFIRM_TIMEOUT_MS : live_util_1.COMMAND_TIMEOUT_MS)
                    .finally(() => {
                    this.confirming = false;
                });
                output = this.browserOutput(name, answer);
                picture = name === 'see_screen' && !!answer?.ok;
            }
            else if (name === 'end_session') {
                output = JSON.stringify({ ok: true });
                this.note('ACTION', 'ended the session');
                setTimeout(() => this.host.ended(this, 'the agent ended it'), 6_000);
            }
            else {
                output = await this.host.tool(this, name, args);
            }
        }
        catch (err) {
            output = JSON.stringify({
                error: err instanceof Error ? err.message : String(err),
            });
        }
        this.send({
            type: 'conversation.item.create',
            item: { type: 'function_call_output', call_id: callId, output },
        });
        if (picture)
            this.addScreen(true, 'The picture of the screen you asked for:');
        this.respond();
    }
    browserOutput(name, answer) {
        if (!answer) {
            this.note('ACTION', `${name}: the browser did not answer`);
            return JSON.stringify({
                error: 'The customer’s browser did not answer. The tab may be in the background.',
            });
        }
        if (name === 'see_screen') {
            this.onPage(answer.page);
            this.onPointer(answer.pointer);
            this.onFrame(answer.frame);
            const page = this.page;
            return JSON.stringify({
                ok: true,
                page: page?.path ?? null,
                title: page?.title ?? null,
                pointer: (0, live_util_1.contextNote)(null, this.pointer) || null,
                elements: page ? (0, live_util_1.elementList)(page) : '',
            });
        }
        const label = typeof answer.label === 'string' ? answer.label : '';
        if (answer.ok) {
            this.note('ACTION', `${name}${label ? ` ${label}` : ''}${typeof answer.path === 'string' ? ` → ${answer.path}` : ''}`);
        }
        else {
            this.note('ACTION', `${name} not done: ${str(answer.error, 'refused')}`);
        }
        return JSON.stringify(answer);
    }
}
exports.LiveRun = LiveRun;
function spokenAnswer(text) {
    const t = ` ${text
        .toLowerCase()
        .replace(/[^\p{L}'-]+/gu, ' ')
        .trim()} `;
    const has = (words) => words.some((w) => t.includes(` ${w} `));
    if (has([
        'no',
        'nope',
        "don't",
        'do not',
        'stop',
        'wait',
        'non',
        'pas',
        'arrête',
        'arrete',
        'attends',
    ]))
        return false;
    if (has([
        'yes',
        'yeah',
        'yep',
        'sure',
        'ok',
        'okay',
        'go ahead',
        'do it',
        'please do',
        'oui',
        'ouais',
        'vas-y',
        'allez-y',
        "d'accord",
    ]))
        return true;
    return null;
}
//# sourceMappingURL=live-run.js.map