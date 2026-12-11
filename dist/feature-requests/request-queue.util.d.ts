export interface QueueRow {
    id: number;
    type: string;
    people: number;
    createdAt: Date;
    pinnedPosition: number | null;
}
export declare function autoOrder(a: QueueRow, b: QueueRow): number;
export declare function queueOrder(rows: QueueRow[]): number[];
export declare const QUEUED_STATUSES: readonly string[];
