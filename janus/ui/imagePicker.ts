import type { JanusFile } from "../core/adapter";

/** What the photo-library picker produced. */
export type LibraryPick =
  | { kind: "picked"; file: JanusFile }
  | { kind: "canceled" }
  | { kind: "denied" };

/**
 * Ask for photo-library access and let the user pick one image. The native
 * module is loaded lazily (only when someone attaches an image); a separate
 * module so hosts and tests have one seam to mock.
 */
export async function pickLibraryImage(): Promise<LibraryPick> {
  const ImagePicker = await import("expo-image-picker");
  const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
  if (!perm.granted) return { kind: "denied" };
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ["images"],
    quality: 0.8,
  });
  const asset = result.canceled ? undefined : result.assets?.[0];
  if (!asset) return { kind: "canceled" };
  return {
    kind: "picked",
    file: {
      uri: asset.uri,
      name: asset.fileName ?? "image.jpg",
      mimeType: asset.mimeType ?? "image/jpeg",
    },
  };
}
