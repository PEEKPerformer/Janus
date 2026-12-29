import type { JanusFile } from "../core/adapter";
import { imageExtension } from "./imageTypes";
import { present } from "./present";

/** A picked photo, with its size so a preview can take its shape. */
export interface LibraryImage extends JanusFile {
  width?: number;
  height?: number;
}

/** What the photo-library picker produced. */
export type LibraryPick =
  | { kind: "picked"; file: LibraryImage }
  | { kind: "canceled" };

type NativePicker = typeof import("expo-image-picker");
const nativePicker = (): NativePicker =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require("expo-image-picker");

/**
 * The system photo picker, for at most `limit` pictures in the order they
 * were tapped. The native module is loaded lazily (only when someone
 * attaches an image); a separate module so hosts and tests have one seam to
 * mock.
 *
 * It asks for no photo-library access: iOS runs the picker outside the app
 * and hands over only what was picked, so there is no permission to refuse.
 */
async function launch(limit: number): Promise<LibraryImage[]> {
  const ImagePicker = nativePicker();
  const result = await present(() =>
    ImagePicker.launchImageLibraryAsync({
      mediaTypes: ["images"],
      quality: 0.8,
      // The camera's own format is HEIC, which Reddit and some Lemmy servers
      // don't take. `quality` doesn't convert it (the picker returns HEIC data
      // as it is); Compatible makes iOS hand over a JPEG.
      preferredAssetRepresentationMode:
        ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible,
      ...(limit > 1 && {
        allowsMultipleSelection: true,
        selectionLimit: limit,
        orderedSelection: true,
      }),
    }),
  );
  if (result.canceled) return [];
  return (result.assets ?? []).slice(0, limit).map((asset) => {
    const mimeType = asset.mimeType ?? "image/jpeg";
    return {
      uri: asset.uri,
      name: asset.fileName ?? `image.${imageExtension(mimeType)}`,
      mimeType,
      width: asset.width || undefined,
      height: asset.height || undefined,
    };
  });
}

/** Let the user pick one image. */
export async function pickLibraryImage(): Promise<LibraryPick> {
  const [file] = await launch(1);
  return file ? { kind: "picked", file } : { kind: "canceled" };
}

/** Let the user pick up to `limit` images. Empty when they cancelled. */
export function pickLibraryImages(limit: number): Promise<LibraryImage[]> {
  return launch(Math.max(1, limit));
}
