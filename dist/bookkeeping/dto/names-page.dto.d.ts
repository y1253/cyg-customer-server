export declare class NamesPageDto {
    offset?: string;
    limit?: string;
    filter?: string;
    q?: string;
}
export declare function namesPageOf(dto: NamesPageDto): {
    filter: string;
    q: string;
    offset: number;
    limit: number;
};
export declare class PayeesPageDto {
    offset?: string;
    limit?: string;
    type?: string;
    q?: string;
}
export declare class SeparatePayeeDto {
    history: 'ALL' | 'NEW';
}
export declare class NamesSearchDto {
    q?: string;
}
