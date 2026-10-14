import AVFoundation
import ExpoModulesCore
import Foundation

/// The app's audio-session policy for video, on top of expo-video.
///
/// expo-video's VideoManager re-derives the session on every player event:
/// category `.playback` / mode `.moviePlayback`, with `.mixWithOthers` while
/// nothing audible plays (per player `audioMixingMode`), and it activates the
/// session when an unmuted player starts. Two things it never does, and the
/// Reel needs:
///
///  - set the playback category BEFORE the first frame. The app launches in
///    `.soloAmbient`, which the Ring/Silent switch silences; the Reel prepares
///    `.playback` on open so its first clip is never in that window.
///  - give the audio back. It never deactivates, so the user's music/podcast
///    stays interrupted after the Reel closes. `deactivate` ends the session
///    with `.notifyOthersOnDeactivation`, which is how Music/Spotify/Overcast
///    learn they may resume.
///
/// Every call logs one `[JanusAudio]` line (category, options, whether other
/// audio is playing) so the policy can be verified from `log stream` on a
/// simulator, where nothing is audible.
public class JanusAudioModule: Module {
  public func definition() -> ModuleDefinition {
    Name("JanusAudio")

    /// Playback category (ignores the Silent switch), mixable for now:
    /// opening the Reel must not stop the user's music until a clip is
    /// actually audible (expo-video drops `.mixWithOthers` and activates then).
    AsyncFunction("preparePlayback") { () -> [String: Any] in
      let session = AVAudioSession.sharedInstance()
      var failure: String?
      do {
        try session.setCategory(.playback, mode: .moviePlayback, options: [.mixWithOthers])
      } catch {
        failure = error.localizedDescription
      }
      return JanusAudioModule.report("preparePlayback", failure)
    }

    /// Hand audio back: deactivate with notifyOthersOnDeactivation (other
    /// apps resume), then leave a mixable category so whatever plays next (a
    /// muted feed clip) can't interrupt them again.
    AsyncFunction("deactivate") { () -> [String: Any] in
      let session = AVAudioSession.sharedInstance()
      var failure: String?
      do {
        try session.setActive(false, options: .notifyOthersOnDeactivation)
      } catch {
        // `isBusy` = something was still rendering audio. The session is
        // deactivated anyway (iOS 8+); report it for the log.
        failure = error.localizedDescription
      }
      do {
        try session.setCategory(.playback, mode: .moviePlayback, options: [.mixWithOthers])
      } catch {
        failure = (failure.map { $0 + "; " } ?? "") + error.localizedDescription
      }
      return JanusAudioModule.report("deactivate", failure)
    }

    /// The current session, for logs and the debug screen.
    Function("snapshot") { () -> [String: Any] in
      JanusAudioModule.report("snapshot", nil)
    }
  }

  static func report(_ event: String, _ failure: String?) -> [String: Any] {
    let session = AVAudioSession.sharedInstance()
    let options = session.categoryOptions
    var out: [String: Any] = [
      "event": event,
      "category": session.category.rawValue,
      "mode": session.mode.rawValue,
      "mixWithOthers": options.contains(.mixWithOthers),
      "duckOthers": options.contains(.duckOthers),
      "otherAudioPlaying": session.isOtherAudioPlaying,
    ]
    if let failure {
      out["error"] = failure
    }
    NSLog(
      "[JanusAudio] %@ category=%@ mode=%@ mixWithOthers=%@ duckOthers=%@ otherAudioPlaying=%@%@",
      event,
      session.category.rawValue,
      session.mode.rawValue,
      options.contains(.mixWithOthers) ? "true" : "false",
      options.contains(.duckOthers) ? "true" : "false",
      session.isOtherAudioPlaying ? "true" : "false",
      failure.map { " error=\($0)" } ?? ""
    )
    return out
  }
}
