import CoreML
import ExpoModulesCore
import Foundation

/// The Neural Engine half of AI Lens: compiles the on-device-rehydrated
/// .mlpackage once (cached as .mlmodelc in Caches, keyed by the caller's
/// cache key so a new weight build recompiles), then serves predictions.
///
/// Threading: every heavy call runs on ONE dedicated serial utility queue.
/// Expo's default AsyncFunction queue is a single serial queue shared by every
/// Expo module in the app, so a 60 ms inference (or a multi-second compile)
/// there would stall unrelated module calls — file reads, secure store — for
/// as long as AI Lens is busy. A private queue keeps the JS thread AND the
/// other modules free; `.utility` QoS lets UI work win any CPU contention.
///
/// Device conditions: AI Lens judges in the background when the engine is
/// fast, so it exposes the two signals that keep that polite — Low Power Mode
/// and the thermal state — as synchronous reads plus one change event.
public class PangramCoreMLModule: Module {
  private static var model: MLModel?
  private static let inferenceQueue = DispatchQueue(
    label: "app.janus.pangram-coreml.inference", qos: .utility)

  private var conditionObservers: [NSObjectProtocol] = []

  private static func compiledURL(cacheKey: String) throws -> URL {
    let caches = try FileManager.default.url(
      for: .cachesDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
    return caches.appendingPathComponent("pangram-\(cacheKey).mlmodelc")
  }

  static func thermalName(_ state: ProcessInfo.ThermalState) -> String {
    switch state {
    case .nominal: return "nominal"
    case .fair: return "fair"
    case .serious: return "serious"
    case .critical: return "critical"
    @unknown default: return "unknown"
    }
  }

  private static func conditions() -> [String: Any?] {
    let info = ProcessInfo.processInfo
    return [
      "lowPowerMode": info.isLowPowerModeEnabled,
      "thermalState": thermalName(info.thermalState),
    ]
  }

  private func startObservingConditions() {
    stopObservingConditions()
    let center = NotificationCenter.default
    let notify: (Notification) -> Void = { [weak self] _ in
      self?.sendEvent("onConditionsChange", PangramCoreMLModule.conditions())
    }
    conditionObservers = [
      center.addObserver(
        forName: ProcessInfo.thermalStateDidChangeNotification,
        object: nil, queue: nil, using: notify),
      center.addObserver(
        forName: Notification.Name.NSProcessInfoPowerStateDidChange,
        object: nil, queue: nil, using: notify),
    ]
  }

  private func stopObservingConditions() {
    for o in conditionObservers { NotificationCenter.default.removeObserver(o) }
    conditionObservers = []
  }

  /// One [1, seq] int32 input pair. Filled through the raw buffer: a freshly
  /// allocated MLMultiArray is contiguous, and per-element NSNumber boxing
  /// (the old path) cost ~1k allocations per window.
  private static func inputs(ids: [Int32], mask: [Int32]) throws -> MLDictionaryFeatureProvider {
    let seq = ids.count
    guard mask.count == seq else {
      throw NSError(
        domain: "PangramCoreML", code: 3,
        userInfo: [NSLocalizedDescriptionKey: "ids/mask length mismatch"])
    }
    let shape: [NSNumber] = [1, NSNumber(value: seq)]
    let idArr = try MLMultiArray(shape: shape, dataType: .int32)
    let maskArr = try MLMultiArray(shape: shape, dataType: .int32)
    let idPtr = idArr.dataPointer.bindMemory(to: Int32.self, capacity: seq)
    let maskPtr = maskArr.dataPointer.bindMemory(to: Int32.self, capacity: seq)
    for i in 0..<seq {
      idPtr[i] = ids[i]
      maskPtr[i] = mask[i]
    }
    return try MLDictionaryFeatureProvider(dictionary: [
      "input_ids": MLFeatureValue(multiArray: idArr),
      "attention_mask": MLFeatureValue(multiArray: maskArr),
    ])
  }

  private static func logits(_ out: MLFeatureProvider) throws -> [Double] {
    guard let name = out.featureNames.first,
      let arr = out.featureValue(for: name)?.multiArrayValue
    else {
      throw NSError(
        domain: "PangramCoreML", code: 2,
        userInfo: [NSLocalizedDescriptionKey: "no output tensor"])
    }
    var result = [Double](repeating: 0, count: arr.count)
    for i in 0..<arr.count { result[i] = arr[i].doubleValue }
    return result
  }

  private static func loadedModel() throws -> MLModel {
    guard let model = PangramCoreMLModule.model else {
      throw NSError(
        domain: "PangramCoreML", code: 1,
        userInfo: [NSLocalizedDescriptionKey: "model not loaded"])
    }
    return model
  }

  public func definition() -> ModuleDefinition {
    Name("PangramCoreML")

    // { lowPowerMode: Bool, thermalState: "nominal"|"fair"|"serious"|"critical" }
    Events("onConditionsChange")

    OnStartObserving {
      self.startObservingConditions()
    }

    OnStopObserving {
      self.stopObservingConditions()
    }

    // Synchronous on purpose: cheap property reads the JS queue consults
    // before each background judgement.
    Function("isLowPowerMode") { () -> Bool in
      ProcessInfo.processInfo.isLowPowerModeEnabled
    }

    Function("thermalState") { () -> String in
      PangramCoreMLModule.thermalName(ProcessInfo.processInfo.thermalState)
    }

    // Compile (if not cached) + load.
    AsyncFunction("compileAndLoad") { (packagePath: String, cacheKey: String) -> Bool in
      let fm = FileManager.default
      let compiled = try PangramCoreMLModule.compiledURL(cacheKey: cacheKey)
      if !fm.fileExists(atPath: compiled.path) {
        // Drop stale compiles from older weight builds.
        let caches = compiled.deletingLastPathComponent()
        if let entries = try? fm.contentsOfDirectory(atPath: caches.path) {
          for e in entries where e.hasPrefix("pangram-") && e.hasSuffix(".mlmodelc") {
            try? fm.removeItem(at: caches.appendingPathComponent(e))
          }
        }
        let tmp = try MLModel.compileModel(at: URL(fileURLWithPath: packagePath))
        do {
          try fm.moveItem(at: tmp, to: compiled)
        } catch {
          // A half-moved folder must not pass for a finished compile.
          try? fm.removeItem(at: compiled)
          try? fm.removeItem(at: tmp)
          throw error
        }
      }
      let config = MLModelConfiguration()
      config.computeUnits = .all
      do {
        PangramCoreMLModule.model = try MLModel(contentsOf: compiled, configuration: config)
      } catch {
        // A compiled folder that won't load (partial or corrupt — the disk
        // filled, the process died mid-write) was reused by every later
        // attempt, so "Retry Neural Engine" could never recover. Delete it:
        // the next attempt recompiles from the .mlpackage.
        try? fm.removeItem(at: compiled)
        throw error
      }
      return true
    }.runOnQueue(PangramCoreMLModule.inferenceQueue)

    // Keep big, re-downloadable data in Documents (the Plane Mode pack's
    // images, the AI Lens model) out of iCloud / Finder backups. Accepts a
    // plain path or a file:// URI; a directory's flag covers its contents.
    Function("setExcludedFromBackup") { (path: String, excluded: Bool) -> Bool in
      var url: URL
      if path.hasPrefix("file://"), let parsed = URL(string: path) {
        url = parsed
      } else {
        url = URL(fileURLWithPath: path)
      }
      guard FileManager.default.fileExists(atPath: url.path) else { return false }
      var values = URLResourceValues()
      values.isExcludedFromBackup = excluded
      try url.setResourceValues(values)
      return true
    }

    AsyncFunction("classify") { (ids: [Int32], mask: [Int32]) -> [Double] in
      let model = try PangramCoreMLModule.loadedModel()
      let input = try PangramCoreMLModule.inputs(ids: ids, mask: mask)
      return try PangramCoreMLModule.logits(model.prediction(from: input))
    }.runOnQueue(PangramCoreMLModule.inferenceQueue)

    // Several windows in one bridge crossing. Core ML's batch API lets the
    // framework pipeline input prep against ANE execution; the model's static
    // [1, 512] shape means each window is still its own forward pass.
    AsyncFunction("classifyBatch") { (ids: [[Int32]], masks: [[Int32]]) -> [[Double]] in
      let model = try PangramCoreMLModule.loadedModel()
      guard ids.count == masks.count else {
        throw NSError(
          domain: "PangramCoreML", code: 3,
          userInfo: [NSLocalizedDescriptionKey: "ids/mask batch mismatch"])
      }
      if ids.isEmpty { return [] }
      var providers: [MLFeatureProvider] = []
      providers.reserveCapacity(ids.count)
      for i in 0..<ids.count {
        providers.append(try PangramCoreMLModule.inputs(ids: ids[i], mask: masks[i]))
      }
      let out = try model.predictions(
        from: MLArrayBatchProvider(array: providers), options: MLPredictionOptions())
      var result: [[Double]] = []
      result.reserveCapacity(out.count)
      for i in 0..<out.count {
        result.append(try PangramCoreMLModule.logits(out.features(at: i)))
      }
      return result
    }.runOnQueue(PangramCoreMLModule.inferenceQueue)

    // Queued behind any in-flight prediction, so the model is never released
    // mid-inference.
    Function("unload") {
      PangramCoreMLModule.inferenceQueue.async {
        PangramCoreMLModule.model = nil
      }
    }
  }
}
