import { useCallback, useEffect, useMemo, useState } from "react";
import type { Post } from "../core/model";
import { isMediaPost } from "./mediaSize";
import {
  markGalleryOffered,
  setCommunityView,
  wasGalleryOffered,
} from "../app/communityPrefs";

/**
 * Suggest gallery mode in image-heavy communities, once per community (the
 * Janus take on Hydra's useOfferGalleryMode). Hydra pops a blocking Alert at
 * 100 posts; we show an inline, dismissible banner at 40 (Lemmy pages are
 * smaller), and remember the answer either way in communityPrefs.
 *
 * Usage (FeedScreen):
 * ```tsx
 * const offer = useOfferGalleryMode({
 *   communityId: community?.id, viewMode, posts: feedEntries.map((e) => e.post),
 *   onAccept: () => setViewMode("gallery"),
 * });
 * {offer.visible ? (
 *   <Banner tone="promo" icon="images-outline" message="Mostly images here"
 *     primaryAction={{ label: "View as gallery", onPress: offer.accept }}
 *     onDismiss={offer.dismiss} />
 * ) : null}
 * ```
 */

/** Loaded posts needed before we judge a community. */
export const OFFER_MIN_POSTS = 40;
/** Share of loaded posts that must be media posts. */
export const OFFER_MEDIA_SHARE = 0.8;

export interface OfferInput {
  /** Community-scoped feeds only; undefined for Home/All/multis. */
  communityId?: string;
  viewMode: "list" | "gallery";
  posts: Post[];
  /** Already shown (and answered) for this community. */
  alreadyOffered: boolean;
}

/** Pure: should the "View as gallery" suggestion show right now? */
export function shouldOfferGallery({
  communityId,
  viewMode,
  posts,
  alreadyOffered,
}: OfferInput): boolean {
  if (!communityId || viewMode !== "list" || alreadyOffered) return false;
  if (posts.length < OFFER_MIN_POSTS) return false;
  let media = 0;
  for (const p of posts) if (isMediaPost(p)) media += 1;
  return media / posts.length >= OFFER_MEDIA_SHARE;
}

export interface GalleryOffer {
  visible: boolean;
  /** Switch to gallery, remember it for this community, never offer again. */
  accept: () => void;
  /** Hide and never offer again for this community. */
  dismiss: () => void;
}

export function useOfferGalleryMode({
  communityId,
  viewMode,
  posts,
  onAccept,
}: {
  communityId?: string;
  viewMode: "list" | "gallery";
  posts: Post[];
  onAccept?: () => void;
}): GalleryOffer {
  // Unknown until loaded: treat as offered so the banner never flashes.
  const [offered, setOffered] = useState<{ id?: string; done: boolean }>({
    id: communityId,
    done: true,
  });

  useEffect(() => {
    let alive = true;
    setOffered({ id: communityId, done: true });
    if (!communityId) return undefined;
    void wasGalleryOffered(communityId).then((done) => {
      if (alive) setOffered({ id: communityId, done });
    });
    return () => {
      alive = false;
    };
  }, [communityId]);

  const alreadyOffered = offered.id !== communityId || offered.done;
  const visible = useMemo(
    () => shouldOfferGallery({ communityId, viewMode, posts, alreadyOffered }),
    [communityId, viewMode, posts, alreadyOffered],
  );

  const dismiss = useCallback(() => {
    if (!communityId) return;
    setOffered({ id: communityId, done: true });
    void markGalleryOffered(communityId);
  }, [communityId]);

  const accept = useCallback(() => {
    if (!communityId) return;
    setOffered({ id: communityId, done: true });
    void markGalleryOffered(communityId);
    void setCommunityView(communityId, "gallery");
    onAccept?.();
  }, [communityId, onAccept]);

  return { visible, accept, dismiss };
}
