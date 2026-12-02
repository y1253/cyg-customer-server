export declare class CustomColumnOptionDto {
    id?: number;
    label: string;
}
export declare class CustomColumnDto {
    name: string;
    type: string;
    minChars?: number | null;
    maxChars?: number | null;
    required?: boolean;
    options?: CustomColumnOptionDto[];
}
export declare class CopyCustomColumnsDto {
    fromBookId: number;
}
export declare class CustomAnswerDto {
    value?: string | null;
    dropDownId?: number | null;
}
export declare class CustomNameAnswerDto extends CustomAnswerDto {
    name?: string;
    subNameId?: number;
}
export declare class CustomColumnOrderDto {
    ids: number[];
}
export declare class AddColumnOptionDto {
    label: string;
}
