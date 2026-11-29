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

/** Hyperlink found inside an extracted block, with an absolute URL. */
export interface ExtractedLink {
  text: string;
  url: string;
}

/** One ordered unit of page content (heading, paragraph, list item or image). */
export interface ExtractedBlock {
  kind: "heading" | "paragraph" | "list_item" | "image";
  /** 1-6 for headings, null otherwise. */
  level: number | null;
  /** Visible text; for images, the alt text or "". */
  text: string;
  /** Absolute URLs of the links contained in the block. */
  links: ExtractedLink[];
}

/** Main content of a Source page as an ordered list of blocks. */
export interface ExtractedDocument {
  title: string;
  blocks: ExtractedBlock[];
}

/** Turns the raw HTML of one kind of Source into an ExtractedDocument. */
export interface SourceExtractor {
  readonly kind: SourceKind;
  extract(html: string, pageUrl: URL): ExtractedDocument;
}

/** Run of inline text (with its links) read from one HTML element. */
export interface Segment {
  text: string;
  links: ExtractedLink[];
}

/** Non-fatal finding about a Source version that a reviewer should see. */
export interface VersionWarning {
  code:
    | "IMAGE_ONLY_SECTION"
    | "NO_SECTIONS"
    | "TEXT_SHRANK"
    | "ACADEMIC_YEAR_MISMATCH"
    | "REVIEW_REQUIRED";
  message: string;
  section: string | null;
}

/** Facts about a freshly indexed candidate Version used to decide activation. */
export interface ActivationInput {
  requiresReview: boolean;
  sectionCount: number;
  textLength: number;
  activeTextLength: number | null;
  configuredAcademicYear: string;
  detectedAcademicYear: string | null;
}

/** Outcome of the activation policy: activate or hold for review, with warnings. */
export interface ActivationDecision {
  activate: boolean;
  warnings: VersionWarning[];
}
