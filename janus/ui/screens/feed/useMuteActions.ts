import { showToast } from "../../components/Toast";
import type { SettingsPatch } from "../../SettingsContext";
import type { PostFilters } from "../../../app/settingsStore";
import type { JanusId } from "../../../core/ids";
import type { Post } from "../../../core/model";

export type MuteFn = (
  list: "mutedCommunities" | "mutedUsers",
  id: string,
  label: string,
) => void;

/**
 * Mute / unmute with Undo toasts. Mutes save a readable label (S2) — also
 * what lets a mute match the same community/user across instances (S29).
 * Writes use the functional settings form, built on the latest settings, so
 * a stale closure can't drop another mute; `filters` (this render's) is read
 * only to decide what Undo restores.
 *
 * Returns fresh closures every render.
 */
export function useMuteActions({
  filters,
  set,
}: {
  filters: PostFilters;
  set: (patch: SettingsPatch) => void;
}): {
  mute: MuteFn;
  unmuteCommunity: (ids: JanusId[], label: string) => void;
  muteCommunity: (p: Post) => void;
  muteUser: (p: Post) => void;
} {
  const mute: MuteFn = (list, id, label) => {
    // Undo must only take back THIS mute — never one that already existed.
    const wasMuted = (filters[list] as readonly string[]).includes(id);
    set((s) => ({
      filters: {
        ...s.filters,
        [list]: Array.from(new Set([...s.filters[list], id])),
        mutedLabels: { ...(s.filters.mutedLabels ?? {}), [id]: label },
      },
    }));
    showToast({
      message: `Muted ${label}`,
      haptic: "warning",
      action: wasMuted
        ? undefined
        : {
            label: "Undo",
            onPress: () =>
              set((s) => {
                const labels = { ...(s.filters.mutedLabels ?? {}) };
                delete labels[id];
                return {
                  filters: {
                    ...s.filters,
                    [list]: s.filters[list].filter((x) => x !== id),
                    mutedLabels: labels,
                  },
                };
              }),
          },
    });
  };
  // Lift every stored mute that hides this community (incl. one made through
  // another instance), with an Undo that restores exactly those.
  const unmuteCommunity = (ids: JanusId[], label: string) => {
    const savedLabels = filters.mutedLabels ?? {};
    const restore = Object.fromEntries(
      ids.filter((m) => savedLabels[m]).map((m) => [m, savedLabels[m]]),
    );
    set((s) => {
      const labels = { ...(s.filters.mutedLabels ?? {}) };
      for (const m of ids) delete labels[m];
      return {
        filters: {
          ...s.filters,
          mutedCommunities: s.filters.mutedCommunities.filter(
            (m) => !ids.includes(m),
          ),
          mutedLabels: labels,
        },
      };
    });
    showToast({
      message: `Unmuted ${label}`,
      action: {
        label: "Undo",
        onPress: () =>
          set((s) => ({
            filters: {
              ...s.filters,
              mutedCommunities: Array.from(
                new Set([...s.filters.mutedCommunities, ...ids]),
              ),
              mutedLabels: { ...(s.filters.mutedLabels ?? {}), ...restore },
            },
          })),
      },
    });
  };
  const muteCommunity = (p: Post) =>
    mute("mutedCommunities", p.community.id, p.community.handle);
  const muteUser = (p: Post) =>
    mute("mutedUsers", p.author.id, p.author.handle);
  return { mute, unmuteCommunity, muteCommunity, muteUser };
}
