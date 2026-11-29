export interface FixtureSourceServer {
  baseUrl: string;
  urlFor(key: string): string;
  close(): Promise<void>;
}
