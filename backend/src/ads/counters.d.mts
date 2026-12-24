// Types for the D1 house counters adapter in counters.mjs (plain JS).
export interface HouseCounters {
  served: number;
  viewable: number;
  clicked: number;
}
export interface RecordEventResult {
  status: number;
  counted: boolean;
  duplicate?: boolean;
  errors?: string[];
  counters?: HouseCounters;
}
export interface D1HouseCounters {
  recordEvent(
    rawEvent?: Record<string, unknown>,
    options?: { now?: number },
  ): Promise<RecordEventResult>;
  counters(bucket: {
    installDayHash: string;
    localDate: string;
  }): Promise<HouseCounters>;
  viewableTodayHouseTotal(bucket: {
    installDayHash: string;
    localDate: string;
  }): Promise<number>;
  viewableByCreative(bucket: {
    installDayHash: string;
    localDate: string;
  }): Promise<Record<string, number>>;
  creativeStats(options: { localDate: string }): Promise<
    Array<{ creativeId: string } & HouseCounters>
  >;
  servableCreatives(): Promise<Array<Record<string, unknown>>>;
  schemaInfo(): Promise<{
    schemaVersion: number | null;
    houseDailyViewableCap: number | null;
    multiIsolateReady: boolean;
  }>;
}
export declare const HOUSE_COUNTERS_OP_TIMEOUT_MS: number;
export declare function createD1HouseCounters(
  db: D1Database,
  options?: {
    creatives?: unknown[];
    /** Lower-only: safe integer 1..HOUSE_COUNTERS_OP_TIMEOUT_MS. */
    opTimeoutMs?: number;
  },
): D1HouseCounters;
export declare function d1Session(
  db: D1Database,
  constraint?: string,
): D1Database;
export declare function isD1HouseCounters(value: unknown): boolean;
export declare function isD1ReceiptRedemptions(value: unknown): boolean;
export interface D1ReceiptRedemptions {
  recordRedemption(input?: Record<string, unknown>): Promise<{
    status: number;
    counted: boolean;
    duplicate?: boolean;
    value: number;
    credit: number;
    errors?: string[];
    counters?: { viewable: number; clicked: number };
  }>;
  counters(bucket: {
    bucketHash: string;
    localDate: string;
  }): Promise<{ viewable: number; clicked: number }>;
}
export declare function createD1ReceiptRedemptions(
  db: D1Database,
  options?: {
    creatives?: unknown[];
    /** Lower-only: safe integer 1..HOUSE_COUNTERS_OP_TIMEOUT_MS. */
    opTimeoutMs?: number;
  },
): D1ReceiptRedemptions;
