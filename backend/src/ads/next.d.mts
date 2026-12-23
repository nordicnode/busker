// Types for the ported house-ads handler in next.mjs (plain JS).
export interface AdsNextContext {
  enabled?: boolean;
  killSwitch?: boolean;
  [key: string]: unknown;
}
export interface AdsNextRequest {
  method?: string;
  query?: Record<string, string>;
  [key: string]: unknown;
}
export interface AdsNextResult {
  status: number;
  headers: Record<string, string>;
  body: unknown;
}
export declare function createAdsNextHandler(
  deps?: AdsNextContext | ((request: AdsNextRequest) => AdsNextContext),
): (request?: AdsNextRequest) => AdsNextResult;
