import { type FeatureType } from '../../feature-requests/feature-requests.store';
export declare class StartRecordingDto {
    type: FeatureType;
    summary?: string;
    details?: string;
    bookId?: number;
}
