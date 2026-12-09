import { type FeatureType } from '../feature-requests.store';
export declare class CreateFeatureRequestDto {
    summary: string;
    request?: string;
    type?: FeatureType;
}
