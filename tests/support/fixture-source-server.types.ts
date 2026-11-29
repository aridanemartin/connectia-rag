/** Response served for a key instead of its recorded fixture file. */
export interface FixtureResponseOverride {
  status: number;
  /** Defaults to "" (empty body). */
  body?: string;
}

export interface FixtureSourceServer {
  baseUrl: string;
  urlFor(key: string): string;
  /** Overrides the response for `key`; `null` restores the fixture file. */
  setResponse(key: string, response: FixtureResponseOverride | null): void;
  close(): Promise<void>;
}
