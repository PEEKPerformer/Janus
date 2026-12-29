import type { JanusFile } from "../core/adapter";

/** The usual file extension for an image type: "image/jpeg" → "jpg". */
export function imageExtension(mimeType: string): string {
  const sub = mimeType.toLowerCase().split("/")[1] ?? "jpeg";
  return sub === "jpeg" ? "jpg" : sub;
}

/**
 * Why a source that only takes `types` (capabilities.imageTypes) won't take
 * this picture, or undefined when it may be sent. Said before the upload,
 * which would fail the same way however often it was retried.
 */
export function imageTypeProblem(
  file: JanusFile,
  types: readonly string[] | undefined,
  where: string,
): string | undefined {
  const type = file.mimeType.toLowerCase();
  if (!types || types.includes(type)) return undefined;
  return `${where} doesn't take ${imageExtension(type).toUpperCase()} pictures. Choose another one, or a screenshot of it.`;
}
