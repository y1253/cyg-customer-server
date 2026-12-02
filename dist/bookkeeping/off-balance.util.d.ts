interface OffBalancePage<T> {
    transactions: T[];
}
export declare function setAsideOffBalance<T extends {
    outsideBalance?: boolean;
}, P extends OffBalancePage<T>>(pages: readonly P[]): {
    pages: P[];
    setAside: T[];
};
export {};
