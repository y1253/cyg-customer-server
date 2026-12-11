import { type FeatureType } from '../../feature-requests/feature-requests.store';
import { type LiveVoice } from '../live.util';
export declare class StartRecordingDto {
    type: FeatureType;
    summary?: string;
    details?: string;
    bookId?: number;
    voice?: LiveVoice;
    lang?: string;
}
