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
  creativeStats(options: { localDate: string }): Promise<
    Array<{ creativeId: string } & HouseCounters>
  >;
  servableCreatives(): Promise<Array<Record<string, unknown>>>;
}
export declare function createD1HouseCounters(
  db: D1Database,
  options?: { creatives?: unknown[] },
): D1HouseCounters;
