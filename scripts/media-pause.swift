import Foundation

// Pause whatever is currently playing system-wide (used right before WordPaper takes over
// an episode from Apple Podcasts, so the two never play at the same time).
guard let h = dlopen("/System/Library/PrivateFrameworks/MediaRemote.framework/MediaRemote", RTLD_NOW),
      let sym = dlsym(h, "MRMediaRemoteSendCommand") else {
  print("{\"ok\":false}")
  exit(1)
}
typealias SendCmd = @convention(c) (Int32, CFDictionary?) -> Bool
let send = unsafeBitCast(sym, to: SendCmd.self)
let ok = send(1, nil) // kMRPause
usleep(150_000)
print("{\"ok\":\(ok)}")
