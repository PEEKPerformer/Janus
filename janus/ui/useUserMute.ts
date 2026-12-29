import type { JanusId } from "../core/ids";
import { autoMuteRecordFor } from "../app/aiLensAutoMute";
import { useAutoMuteActions } from "./aiAutoMute";
import { showToast } from "./components/Toast";
import { matchingMuteIds } from "./postFilters";
import { useMuteActions } from "./screens/feed/useMuteActions";
import { useSettings } from "./SettingsContext";

/** Someone as a mute knows them: their handle is what matches them on
 * other instances, and what Settings lists them by. */
export interface MutablePerson {
  id: string;
  handle: string;
}

/**
 * Mute or unmute someone from anywhere they appear (a comment, a thread,
 * their profile). The same local list as the feed's Mute, with its Undo:
 * unmuting lifts every mute that hides them, including one made through
 * another instance, and one AI Lens made also puts them on its allowlist.
 */
export function useUserMute() {
  const { settings, set } = useSettings();
  const { mute } = useMuteActions({ filters: settings.filters, set });
  const auto = useAutoMuteActions();

  const muteIdsOf = (p: MutablePerson) =>
    matchingMuteIds(settings.filters, "user", p.id, p.handle);
  const isMuted = (p: MutablePerson) => muteIdsOf(p).length > 0;

  const unmute = (p: MutablePerson) => {
    const byLens = autoMuteRecordFor(p.id, p.handle);
    if (byLens) {
      auto.unmute(byLens);
      return;
    }
    const ids = muteIdsOf(p);
    const labels = settings.filters.mutedLabels ?? {};
    const restore = Object.fromEntries(
      ids.filter((id) => labels[id]).map((id) => [id, labels[id]]),
    );
    const without = (list: JanusId[]) => list.filter((id) => !ids.includes(id));
    set((s) => ({
      filters: {
        ...s.filters,
        mutedUsers: without(s.filters.mutedUsers),
        mutedLabels: Object.fromEntries(
          Object.entries(s.filters.mutedLabels ?? {}).filter(
            ([id]) => !ids.includes(id as JanusId),
          ),
        ),
      },
    }));
    showToast({
      message: `Unmuted ${p.handle}`,
      action: {
        label: "Undo",
        onPress: () =>
          set((s) => ({
            filters: {
              ...s.filters,
              mutedUsers: [...without(s.filters.mutedUsers), ...ids],
              mutedLabels: { ...(s.filters.mutedLabels ?? {}), ...restore },
            },
          })),
      },
    });
  };

  return {
    isMuted,
    toggleMute: (p: MutablePerson) =>
      isMuted(p) ? unmute(p) : mute("mutedUsers", p.id, p.handle),
  };
}
