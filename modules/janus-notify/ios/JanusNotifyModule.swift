import ExpoModulesCore
import Foundation
import UIKit
import UserNotifications

/// What one local inbox notification carries. `data` lands in the
/// notification's userInfo, which expo-notifications hands back as
/// `request.content.data` when the user taps it (it owns the
/// UNUserNotificationCenter delegate, so taps route through its listener).
struct LocalNotificationRequest: Record {
  @Field var identifier: String = ""
  @Field var title: String = ""
  @Field var subtitle: String? = nil
  @Field var body: String = ""
  /// Groups notifications in Notification Center (one stack per account).
  @Field var threadIdentifier: String? = nil
  /// "%u more from <summaryArgument>" in a collapsed stack.
  @Field var summaryArgument: String? = nil
  @Field var data: [String: String]? = nil
  /// Quiet hours: deliver to Notification Center without sound or a banner.
  @Field var passive: Bool = false
  @Field var sound: Bool = true
}

/// Local notifications with the two fields expo-notifications 55 doesn't
/// forward from JS (threadIdentifier and summaryArgument), plus the signals
/// the Settings page uses to tell whether Janus runs inside LiveContainer.
///
/// Remote push is deliberately absent: Janus ships without aps-environment.
public class JanusNotifyModule: Module {
  public func definition() -> ModuleDefinition {
    Name("JanusNotify")

    AsyncFunction("schedule") { (request: LocalNotificationRequest, promise: Promise) in
      let content = UNMutableNotificationContent()
      content.title = request.title
      if let subtitle = request.subtitle, !subtitle.isEmpty {
        content.subtitle = subtitle
      }
      content.body = request.body
      if let thread = request.threadIdentifier, !thread.isEmpty {
        content.threadIdentifier = thread
      }
      if let summary = request.summaryArgument, !summary.isEmpty {
        content.summaryArgument = summary
      }
      if let data = request.data {
        content.userInfo = data
      }
      if request.passive {
        content.interruptionLevel = .passive
        content.sound = nil
      } else {
        content.sound = request.sound ? .default : nil
      }
      let identifier = request.identifier.isEmpty ? UUID().uuidString : request.identifier
      let notification = UNNotificationRequest(identifier: identifier, content: content, trigger: nil)
      UNUserNotificationCenter.current().add(notification) { error in
        if let error {
          promise.reject("ERR_JANUS_NOTIFY", error.localizedDescription)
        } else {
          promise.resolve(identifier)
        }
      }
    }

    // On the main queue: UIApplication.backgroundRefreshStatus is main-only.
    AsyncFunction("environment") { () -> [String: Any?] in
      JanusNotifyModule.environment()
    }.runOnQueue(.main)
  }

  /// Raw signals; janus/app/notify/environment.ts decides what they mean.
  ///
  /// LiveContainer runs a guest app inside its own process: it sets
  /// `LC_HOME_PATH`, swaps `Bundle.main` for the guest bundle (which lives
  /// under LC's Documents/Applications, not /Bundle/Application), and keeps
  /// its own Objective-C classes (LCSharedUtils) loaded. Its "Fix Local
  /// Notifications" option re-points UNUserNotificationCenter at LC's bundle
  /// id, which is how notifications get delivered at all, so a notification
  /// center bundle id that differs from ours means the fix is on.
  static func environment() -> [String: Any?] {
    let center = UNUserNotificationCenter.current()
    var centerBundleId: String? = nil
    if center.responds(to: NSSelectorFromString("bundleIdentifier")) {
      centerBundleId = center.value(forKey: "bundleIdentifier") as? String
    }

    // LiveContainer's NSUserDefaults category: +guestAppInfo holds the
    // per-app settings (fixLocalNotification), +isSideStore forces the fix.
    var fixLocalNotifications: Bool? = nil
    var isSideStore: Bool? = nil
    let defaultsClass: AnyObject = UserDefaults.self
    let infoSelector = NSSelectorFromString("guestAppInfo")
    if defaultsClass.responds(to: infoSelector),
       let info = defaultsClass.perform(infoSelector)?.takeUnretainedValue() as? [String: Any] {
      fixLocalNotifications = (info["fixLocalNotification"] as? NSNumber)?.boolValue ?? false
    }
    let sideStoreSelector = NSSelectorFromString("isSideStore")
    if defaultsClass.responds(to: sideStoreSelector) {
      // A BOOL class method: read it through the method's IMP.
      typealias BoolGetter = @convention(c) (AnyObject, Selector) -> Bool
      if let method = class_getClassMethod(UserDefaults.self, sideStoreSelector) {
        let imp = method_getImplementation(method)
        isSideStore = unsafeBitCast(imp, to: BoolGetter.self)(defaultsClass, sideStoreSelector)
      }
    }

    let env = ProcessInfo.processInfo.environment
    return [
      "bundlePath": Bundle.main.bundlePath,
      "executablePath": Bundle.main.executablePath,
      "bundleIdentifier": Bundle.main.bundleIdentifier,
      "homePath": NSHomeDirectory(),
      "lcHomePath": env["LC_HOME_PATH"],
      "lcClassesLoaded": NSClassFromString("LCSharedUtils") != nil,
      "notificationCenterBundleId": centerBundleId,
      "lcFixLocalNotifications": fixLocalNotifications,
      "lcIsSideStore": isSideStore,
      "backgroundRefresh": backgroundRefreshName(),
    ]
  }

  private static func backgroundRefreshName() -> String {
    switch UIApplication.shared.backgroundRefreshStatus {
    case .available: return "available"
    case .denied: return "denied"
    case .restricted: return "restricted"
    @unknown default: return "unknown"
    }
  }
}
