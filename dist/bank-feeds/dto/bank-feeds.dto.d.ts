export declare class ExchangeDto {
    publicToken: string;
}
export declare class StartDateDto {
    id: number;
    startDate?: string | null;
}
export declare class StartDatesDto {
    accounts: StartDateDto[];
}
export declare class QboCreateDto {
    name: string;
    type: 'Bank' | 'Credit Card';
}
export declare class StaffAccountSetupDto extends StartDateDto {
    qboAccountId?: string | null;
    qboCreate?: QboCreateDto;
    moveSent?: boolean;
}
export declare class StaffAccountsSetupDto {
    accounts: StaffAccountSetupDto[];
}
