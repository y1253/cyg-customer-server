"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.LiveRecording = exports.RECORDING_GRACE_MS = exports.RECORDING_MAX_BYTES = void 0;
const common_1 = require("@nestjs/common");
const fs_1 = require("fs");
exports.RECORDING_MAX_BYTES = 800 * 1024 * 1024;
exports.RECORDING_GRACE_MS = 15_000;
class LiveRecording {
    sessionId;
    path;
    logger = new common_1.Logger('LiveRecording');
    stream = null;
    bytes = 0;
    startedAt = null;
    closed = null;
    done;
    ended;
    constructor(sessionId, path) {
        this.sessionId = sessionId;
        this.path = path;
        this.ended = new Promise((resolve) => {
            this.done = resolve;
        });
    }
    markStart() {
        this.startedAt ??= Date.now();
    }
    get hasData() {
        return this.bytes > 0;
    }
    write(chunk) {
        if (this.closed || this.bytes + chunk.length > exports.RECORDING_MAX_BYTES)
            return;
        if (!this.stream) {
            this.stream = (0, fs_1.createWriteStream)(this.path);
            this.stream.on('error', (err) => this.logger.warn(`session ${this.sessionId} recording: ${err.message}`));
        }
        this.stream.write(chunk);
        this.bytes += chunk.length;
    }
    end() {
        if (!this.closed) {
            const stream = this.stream;
            this.closed = stream
                ? new Promise((resolve) => stream.end(() => resolve()))
                : Promise.resolve();
            void this.closed.then(() => this.done());
        }
        return this.closed;
    }
    async waitForEnd() {
        let timer;
        await Promise.race([
            this.ended,
            new Promise((r) => {
                timer = setTimeout(r, exports.RECORDING_GRACE_MS);
            }),
        ]);
        clearTimeout(timer);
        await this.end();
    }
}
exports.LiveRecording = LiveRecording;
//# sourceMappingURL=live-recording.js.map