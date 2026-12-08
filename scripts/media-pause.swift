import Foundation
import AppKit
import CoreAudio
import IOKit.pwr_mgt

// Reliable Apple Podcasts runtime detector & seamless takeover stopper for macOS 13–27+.
// Public frameworks only (AppKit + CoreAudio HAL AudioProcess + IOKit power assertions + POSIX signals):
// - Zero private entitlements required (unlike MRMediaRemoteSendCommand, which silently no-ops on macOS 15.4+/26/27).
// - Zero Accessibility / AppleEvents TCC prompts.
// - Targets only com.apple.podcasts (never pauses unrelated Music/Spotify/browser audio).

private let kSelProcessObjectList: AudioObjectPropertySelector = 0x70727323 // 'prs#' (macOS 14.2+)
private let kSelProcessPID: AudioObjectPropertySelector = 0x70706964        // 'ppid'
private let kSelProcessBundleID: AudioObjectPropertySelector = 0x70626964   // 'pbid'
private let kSelProcessIsRunningOut: AudioObjectPropertySelector = 0x7069726f // 'piro'

struct TargetSnapshot {
  var appRunning: Bool
  var active: Bool
  var hidden: Bool
  var pids: [pid_t]
  var apps: [NSRunningApplication]
}

func isProcessAliveNonZombie(_ pid: pid_t) -> Bool {
  if pid <= 0 { return false }
  if kill(pid, 0) != 0 && errno == ESRCH { return false }
  var mib: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, pid]
  var info = kinfo_proc()
  var size = MemoryLayout<kinfo_proc>.stride
  if sysctl(&mib, 4, &info, &size, nil, 0) == 0 {
    if size == 0 { return false }
    if Int32(info.kp_proc.p_stat) == SZOMB { return false }
  }
  return true
}

func inspectTargets(bundleId: String, explicitPid: pid_t?) -> TargetSnapshot {
  if let pid = explicitPid, pid > 0 {
    if !isProcessAliveNonZombie(pid) {
      return TargetSnapshot(appRunning: false, active: false, hidden: false, pids: [], apps: [])
    }
    if let app = NSRunningApplication(processIdentifier: pid) {
      if app.isTerminated {
        return TargetSnapshot(appRunning: false, active: false, hidden: false, pids: [], apps: [])
      }
      return TargetSnapshot(appRunning: true, active: app.isActive, hidden: app.isHidden, pids: [pid], apps: [app])
    }
    return TargetSnapshot(appRunning: true, active: false, hidden: false, pids: [pid], apps: [])
  }

  let apps = NSRunningApplication.runningApplications(withBundleIdentifier: bundleId)
    .filter { !$0.isTerminated && isProcessAliveNonZombie($0.processIdentifier) }
  let pids = apps.map { $0.processIdentifier }.filter { $0 > 0 }
  return TargetSnapshot(
    appRunning: !pids.isEmpty,
    active: apps.contains { $0.isActive },
    hidden: !apps.isEmpty && apps.allSatisfy { $0.isHidden },
    pids: pids,
    apps: apps
  )
}

func probeCoreAudioOutput(bundleId: String, pids: Set<pid_t>) -> (supported: Bool, runningOutput: Bool) {
  var listAddr = AudioObjectPropertyAddress(
    mSelector: kSelProcessObjectList,
    mScope: kAudioObjectPropertyScopeGlobal,
    mElement: kAudioObjectPropertyElementMain
  )
  var size: UInt32 = 0
  let sysObj = AudioObjectID(kAudioObjectSystemObject)
  let stSize = AudioObjectGetPropertyDataSize(sysObj, &listAddr, 0, nil, &size)
  if stSize != noErr {
    return (false, false)
  }
  let count = Int(size) / MemoryLayout<AudioObjectID>.size
  if count <= 0 {
    return (true, false)
  }
  var objs = [AudioObjectID](repeating: 0, count: count)
  if AudioObjectGetPropertyData(sysObj, &listAddr, 0, nil, &size, &objs) != noErr {
    return (false, false)
  }

  for obj in objs {
    var pid: pid_t = 0
    var pidSize = UInt32(MemoryLayout<pid_t>.size)
    var pidAddr = AudioObjectPropertyAddress(
      mSelector: kSelProcessPID,
      mScope: kAudioObjectPropertyScopeGlobal,
      mElement: kAudioObjectPropertyElementMain
    )
    _ = AudioObjectGetPropertyData(obj, &pidAddr, 0, nil, &pidSize, &pid)

    var cfBundle: Unmanaged<CFString>?
    var bSize = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
    var bAddr = AudioObjectPropertyAddress(
      mSelector: kSelProcessBundleID,
      mScope: kAudioObjectPropertyScopeGlobal,
      mElement: kAudioObjectPropertyElementMain
    )
    var bundle = ""
    if AudioObjectGetPropertyData(obj, &bAddr, 0, nil, &bSize, &cfBundle) == noErr,
       let val = cfBundle?.takeRetainedValue() {
      bundle = val as String
    }

    let matched = pids.contains(pid) || (!bundleId.isEmpty && bundle == bundleId)
    if !matched { continue }

    var runOut: UInt32 = 0
    var rSize = UInt32(MemoryLayout<UInt32>.size)
    var rAddr = AudioObjectPropertyAddress(
      mSelector: kSelProcessIsRunningOut,
      mScope: kAudioObjectPropertyScopeGlobal,
      mElement: kAudioObjectPropertyElementMain
    )
    if AudioObjectGetPropertyData(obj, &rAddr, 0, nil, &rSize, &runOut) == noErr && runOut != 0 {
      return (true, true)
    }
  }
  return (true, false)
}

func probePowerAssertions(bundleId: String, pids: Set<pid_t>) -> Bool {
  if pids.isEmpty { return false }
  var unmanaged: Unmanaged<CFDictionary>?
  guard IOPMCopyAssertionsByProcess(&unmanaged) == kIOReturnSuccess,
        let rawDict = unmanaged?.takeRetainedValue() as? [Int: [[String: Any]]] else {
    return false
  }
  let sleepTypes: Set<String> = [
    "PreventUserIdleSystemSleep",
    "NoIdleSleepAssertion",
    "PreventUserIdleDisplaySleep",
  ]
  let lowerBundle = bundleId.lowercased()
  for (ownerPid, items) in rawDict {
    let ownedByTarget = pids.contains(pid_t(ownerPid))
    for item in items {
      let type = String(describing: item["AssertType"] ?? "")
      let name = String(describing: item["AssertName"] ?? "").lowercased()
      let details = String(describing: item["Details"] ?? "").lowercased()
      if ownedByTarget {
        // Ignore transient CFNetwork StorageDB background flush assertions; match playback/sleep assertions.
        if sleepTypes.contains(type) && !name.contains("cfnetwork.storagedb") {
          return true
        }
      } else if !lowerBundle.isEmpty && (name.contains(lowerBundle) || details.contains(lowerBundle)) {
        return true
      }
    }
  }
  return false
}

func jsonOut(_ dict: [String: Any]) -> Never {
  if let data = try? JSONSerialization.data(withJSONObject: dict, options: [.sortedKeys]),
     let text = String(data: data, encoding: .utf8) {
    print(text)
  } else {
    print("{\"ok\":false}")
  }
  let ok = (dict["ok"] as? Bool) ?? false
  exit(ok ? 0 : 1)
}

var statusOnly = false
var bundleId = "com.apple.podcasts"
var explicitPid: pid_t? = nil

let args = Array(CommandLine.arguments.dropFirst())
var idx = 0
while idx < args.count {
  let arg = args[idx]
  if arg == "--status" {
    statusOnly = true
  } else if arg == "--stop" {
    statusOnly = false
  } else if arg == "--bundle", idx + 1 < args.count {
    idx += 1
    bundleId = args[idx]
  } else if arg == "--pid", idx + 1 < args.count {
    idx += 1
    if let p = Int32(args[idx]), p > 0 {
      explicitPid = p
      bundleId = ""
    }
  }
  idx += 1
}

let initial = inspectTargets(bundleId: bundleId, explicitPid: explicitPid)
let pidSet = Set(initial.pids)
let audio = probeCoreAudioOutput(bundleId: bundleId, pids: pidSet)
let powerActive = probePowerAssertions(bundleId: bundleId, pids: pidSet)
let isPlaying = initial.appRunning && (audio.runningOutput || powerActive)

if statusOnly {
  jsonOut([
    "ok": true,
    "appRunning": initial.appRunning,
    "playing": isPlaying,
    "active": initial.active,
    "hidden": initial.hidden,
    "audioOutputRunning": audio.runningOutput,
    "coreAudioSupported": audio.supported,
    "powerAssertionActive": powerActive,
    "pids": initial.pids.map { Int($0) },
  ])
}

if !initial.appRunning {
  jsonOut([
    "ok": true,
    "wasRunning": false,
    "wasPlaying": false,
    "stopped": true,
    "terminated": false,
    "audioOutputRunning": false,
    "method": "not-running",
  ])
}

// 1. Hide window immediately so Podcasts.app retreats from foreground without user effort.
for app in initial.apps {
  _ = app.hide()
}

// 2. Request graceful Cocoa termination first so Podcasts.app stops AVPlayer and flushes
//    its exact playhead (ZPLAYHEAD / ZLASTDATEPLAYED) to MTLibrary.sqlite-wal before exiting.
var method = "terminate"
if !initial.apps.isEmpty {
  for app in initial.apps {
    if !app.terminate() {
      _ = kill(app.processIdentifier, SIGTERM)
      method = "sigterm"
    }
  }
} else {
  method = "sigterm"
  for pid in initial.pids {
    _ = kill(pid, SIGTERM)
  }
}

func waitUntilExited(timeoutSec: TimeInterval, stepUs: useconds_t = 40_000) -> Bool {
  let deadline = Date().addingTimeInterval(timeoutSec)
  while Date() < deadline {
    let cur = inspectTargets(bundleId: bundleId, explicitPid: explicitPid)
    if !cur.appRunning { return true }
    usleep(stepUs)
  }
  return !inspectTargets(bundleId: bundleId, explicitPid: explicitPid).appRunning
}

var exited = waitUntilExited(timeoutSec: 2.2)

// 3. Escalate to SIGTERM if graceful Cocoa terminate has not completed within 2.2s.
if !exited {
  method = "sigterm"
  let rem = inspectTargets(bundleId: bundleId, explicitPid: explicitPid)
  for pid in rem.pids {
    _ = kill(pid, SIGTERM)
  }
  exited = waitUntilExited(timeoutSec: 0.7)
}

// 4. Final guarantee: never leave Apple Podcasts running/overlapping audio with WordPaper.
if !exited {
  method = "force-terminate"
  let rem = inspectTargets(bundleId: bundleId, explicitPid: explicitPid)
  for app in rem.apps {
    _ = app.forceTerminate()
  }
  for pid in rem.pids {
    _ = kill(pid, SIGKILL)
  }
  exited = waitUntilExited(timeoutSec: 0.4, stepUs: 25_000)
}

let finalSnap = inspectTargets(bundleId: bundleId, explicitPid: explicitPid)
let finalAudio = probeCoreAudioOutput(bundleId: bundleId, pids: Set(finalSnap.pids))
let stopped = !finalSnap.appRunning && !finalAudio.runningOutput

jsonOut([
  "ok": stopped,
  "wasRunning": true,
  "wasPlaying": isPlaying,
  "stopped": stopped,
  "terminated": !finalSnap.appRunning,
  "audioOutputRunning": finalAudio.runningOutput,
  "method": method,
])
