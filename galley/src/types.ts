export type IconAsset = {
  id: string;
  name: string;
  dataUrl: string;
  widthPx: number;
  heightPx: number;
};

export type Journal = {
  id: string;
  name: string;
  abbreviation: string;
  issnP: string;
  issnE: string;
  topIcons: IconAsset[];
  partnerIcons: IconAsset[];
};

export type Author = {
  id: string;
  name: string;
  affiliation: string;
  corresponding: boolean;
  email: string;
};

export type HeadingBlock = { id: string; type: "heading"; text: string };
export type ParagraphBlock = { id: string; type: "paragraph"; text: string };
export type SectionBlock = { id: string; type: "section"; heading: string; text: string };
export type ReferenceLineBlock = { id: string; type: "referenceLine"; text: string };
export type FigureBlock = {
  id: string;
  type: "figure";
  dataUrl: string;
  widthPx: number;
  heightPx: number;
  caption: string;
};
export type TableBlock = {
  id: string;
  type: "table";
  caption: string;
  source: string;
  rows: string[][];
  landscape: boolean;
};
export type EquationAtom =
  | { kind: "text"; value: string }
  | { kind: "sup"; value: string }
  | { kind: "sub"; value: string }
  | { kind: "frac"; num: string; den: string };
export type EquationBlock = {
  id: string;
  type: "equation";
  imageUrl: string;
  source: string;
  atoms: EquationAtom[];
  number: string;
};
export type PageBreakBlock = { id: string; type: "pageBreak" };

export type ReferenceKind = "journal" | "book" | "conference";

export type ReferenceStyleId = "ieee" | "apa" | "chicago" | "vancouver" | "harvard" | "mla";

export type ReferenceItem = {
  id: string;
  kind: ReferenceKind;
  raw: string;
  authors: string;
  title: string;
  container: string;
  volume: string;
  issue: string;
  pages: string;
  year: string;
  doi: string;
  month: string;
  url: string;
  publisher: string;
  city: string;
};

export type BodyBlock =
  | HeadingBlock
  | ParagraphBlock
  | SectionBlock
  | ReferenceLineBlock
  | FigureBlock
  | TableBlock
  | EquationBlock
  | PageBreakBlock;

export type Galley = {
  id: string;
  journalId: string;
  title: string;
  authors: Author[];
  volume: string;
  issue: string;
  startPage: string;
  received: string;
  revised: string;
  accepted: string;
  published: string;
  doi: string;
  abstract: string;
  keywords: string;
  topIcons: IconAsset[];
  partnerIcons: IconAsset[];
  blocks: BodyBlock[];
  references: ReferenceItem[];
  referenceSource: string;
  referenceStyle: ReferenceStyleId;
  citedIds: string[];
  updatedAt: number;
};

export type Store = {
  openAccessIcon: IconAsset | null;
  journals: Journal[];
  galleys: Galley[];
};
