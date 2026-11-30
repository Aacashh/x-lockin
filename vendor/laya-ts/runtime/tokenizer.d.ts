export interface TokenizerData { ids: { cls: number; sep: number; mask: number; pad: number }; maskToken: string; }
export interface TokenizerLike { clsId: number; sepId: number; maskId: number; padId: number; maskToken: string; encode(text: string): number[]; }
export function parseTokenizerJson(value: unknown): TokenizerData | null;
export function encodeWithData(data: TokenizerData, text: string): number[];
