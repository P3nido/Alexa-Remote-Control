export interface CodecLike {
  mimeType: string;
}

/**
 * Stable reorder: codecs whose mimeType equals `preferred` (case-insensitive) come first,
 * everything else keeps its relative order. Returns the input order when nothing matches.
 */
export function preferCodec<T extends CodecLike>(codecs: readonly T[], preferred: string): T[] {
  const wanted = preferred.toLowerCase();
  const first: T[] = [];
  const rest: T[] = [];
  for (const codec of codecs) {
    (codec.mimeType.toLowerCase() === wanted ? first : rest).push(codec);
  }
  return [...first, ...rest];
}

export const H264_MIME_TYPE = "video/H264";
