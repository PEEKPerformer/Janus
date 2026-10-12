/**
 * Device capabilities onboarding branches on, behind one seam so screen tests
 * can mock them (the real probes `require` native modules).
 */
import { coreMlAvailable } from "../../../app/coremlEngine";
import { engineAvailable } from "../../../app/pangramEngine";

/** AI Lens can run here: the Core ML module or the ONNX engine is linked. */
export function deviceCanRunAiLens(): boolean {
  try {
    return coreMlAvailable() || engineAvailable();
  } catch {
    return false;
  }
}
