/** Intrinsic page display coordinates, after PDF /Rotate and before any reader view rotation. */
export interface ReaderMark {
  id: string;
  kind: 'highlight'|'underline'|'strike'|'note'|'text'|'ink';
  page: number;
  color: string;
  text: string;
  boxes: [number,number,number,number][];
  points?: [number,number][];
  width?: number;
  fontSize?: number;
}
export type PagePlan = {source:number;page:number;rotation:number}[];
