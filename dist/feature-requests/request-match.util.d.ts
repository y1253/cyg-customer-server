export interface MatchCandidate {
    id: number;
    summary: string;
    request: string;
}
export declare const MATCH_CANDIDATES = 200;
export declare const MATCH_SYSTEM = "You keep a list of bug reports and feature requests customers sent to CYG Finance (a bookkeeping web app).\nA new one arrived. Decide whether it asks for EXACTLY the same thing as one already on the list \u2014 the same broken behaviour, or the same new ability \u2014 even when the words differ or the language is another.\nNot the same: a related but different problem, the same page but another button, a broader or narrower ask. When unsure, answer null.\nAnswer the id of the matching request, or null.";
export declare const MATCH_SCHEMA: {
    readonly name: "request_match";
    readonly schema: {
        readonly type: "object";
        readonly additionalProperties: false;
        readonly properties: {
            readonly matchId: {
                readonly type: readonly ["integer", "null"];
            };
            readonly reason: {
                readonly type: "string";
            };
        };
        readonly required: readonly ["matchId", "reason"];
    };
};
export declare function matchPrompt(type: string, incoming: {
    summary: string;
    request: string;
}, candidates: MatchCandidate[]): string;
export declare function parseMatch(raw: string, candidates: MatchCandidate[]): number | null;
