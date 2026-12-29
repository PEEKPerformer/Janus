/**
 * The thread's toast vocabulary (T3/W3): one global toast (above the
 * composer and every sheet), toned and iconed by outcome — never the old
 * hand-rolled padlock toast.
 */
import {
  isAccountSource,
  sourceName,
  type SourceKind,
} from "../../../core/ids";
import { showToast } from "../../components/Toast";

export const toastSuccess = (message: string) =>
  showToast({ message, icon: "checkmark-circle", tone: "success" });

export const toastInfo = (message: string) =>
  showToast({ message, icon: "information-circle-outline" });

/** Kept locally, sends later (offline / connectivity). */
export const toastQueued = (message: string) =>
  showToast({ message, icon: "cloud-upload-outline", tone: "warning" });

export const toastFailed = (message: string) =>
  showToast({
    message,
    icon: "alert-circle-outline",
    tone: "danger",
    haptic: "warning",
  });

/** A guest tried to write: say so, with a Sign-in action (W16). */
export const toastSignIn = (
  message: string,
  source: SourceKind,
  requestLogin: (s: SourceKind) => void,
) =>
  // The controls that lead here are left out of a source without accounts;
  // should one be reached, there's nothing to sign in to.
  isAccountSource(source)
    ? showToast({
        message,
        icon: "person-circle-outline",
        action: { label: "Sign in", onPress: () => requestLogin(source) },
      })
    : toastInfo(`${sourceName(source)} is read-only in Janus`);
