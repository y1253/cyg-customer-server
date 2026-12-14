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
export declare const GENERAL_SYSTEM = "You write the shared entry for a bug report or feature request that a person sent to CYG Finance (a bookkeeping web app). Several people may ask for the same thing in their own words; this entry stands for all of them.\nRewrite it as ONE general request for the product team: neutral, third person, in English \u2014 what goes wrong or what is wanted, and where in the app.\nLeave out the person's name, their book / company / payee names, amounts, dates, greetings and filler. Never add details, causes or fixes they did not give.\nsummary: a short title, at most 12 words. request: one to four clear sentences.";
export declare const GENERAL_SCHEMA: {
    readonly name: "request_general";
    readonly schema: {
        readonly type: "object";
        readonly additionalProperties: false;
        readonly properties: {
            readonly summary: {
                readonly type: "string";
            };
            readonly request: {
                readonly type: "string";
            };
        };
        readonly required: readonly ["summary", "request"];
    };
};
export declare function generalPrompt(type: string, incoming: {
    summary: string;
    request: string;
}): string;
export declare function parseGeneral(raw: string): {
    summary: string;
    request: string;
} | null;
export declare function parseMatch(raw: string, candidates: MatchCandidate[]): number | null;
