export const sourceKinds = ["google_sites", "google_doc"] as const;
export type SourceKind = (typeof sourceKinds)[number];

export const audiences = ["externo", "alumno", "profesor"] as const;
export type Audience = (typeof audiences)[number];

/** Entry of fixtures/sources/manifest.json: one recorded real Source. */
export interface FixtureSource {
  key: string;
  url: string;
  kind: SourceKind;
  title: string;
  academicYear: string;
  audience: Audience;
}
