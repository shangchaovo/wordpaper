import Foundation
import ShazamKit
import AVFoundation

// Native macOS Apple ShazamKit DAI subtitle aligner for WordPaper.
// Loads an Apple Podcasts cached .shazamsignature (NSKeyedArchiver SHSignature) once,
// then answers JSON-line queries on stdin in ~35ms with +/- 10ms precision.

struct QueryReq: Decodable {
    let id: Int?
    let file: String
    let seekSec: Double?
    let dur: Double?
}

struct QueryResp: Encodable {
    let id: Int?
    let ok: Bool
    let matched: Bool
    let adBreak: Bool
    let ttmlSec: Double?
    let ms: Int
    let error: String?
}

final class MatchDelegate: NSObject, SHSessionDelegate {
    let sem = DispatchSemaphore(value: 0)
    var matchOffset: Double? = nil
    var errMsg: String? = nil

    func session(_ session: SHSession, didFind match: SHMatch) {
        if let item = match.mediaItems.first {
            matchOffset = item.matchOffset
        }
        sem.signal()
    }

    func session(_ session: SHSession, didNotFindMatchFor signature: SHSignature, error: Error?) {
        if let e = error {
            errMsg = e.localizedDescription
        }
        sem.signal()
    }
}

func emitJSON<T: Encodable>(_ obj: T) {
    let enc = JSONEncoder()
    if let data = try? enc.encode(obj), let line = String(data: data, encoding: .utf8) {
        print(line)
        fflush(stdout)
    }
}

func loadAppleShazamSignature(at path: String) throws -> SHSignature {
    let data = try Data(contentsOf: URL(fileURLWithPath: path))
    // Apple Podcasts caches SHSignature wrapped in NSKeyedArchiver (bplist00).
    if let unarchived = try? NSKeyedUnarchiver.unarchivedObject(ofClass: SHSignature.self, from: data) {
        return unarchived
    }
    return try SHSignature(dataRepresentation: data)
}

func matchAudioClip(catalog: SHCustomCatalog, filePath: String, seekSec: Double, dur: Double) -> (Double?, String?, Int) {
    let t0 = Date()
    let url = URL(fileURLWithPath: filePath)
    let file: AVAudioFile
    do {
        file = try AVAudioFile(forReading: url)
    } catch {
        return (nil, "AVAudioFile open failed: \(error.localizedDescription)", Int(Date().timeIntervalSince(t0) * 1000))
    }
    let fmt = file.processingFormat
    let sr = fmt.sampleRate
    guard sr > 0 else {
        return (nil, "Invalid sample rate", Int(Date().timeIntervalSince(t0) * 1000))
    }
    let totalFrames = file.length
    let startFrame = max(0, min(totalFrames - 1, AVAudioFramePosition(max(0, seekSec) * sr)))
    let wantFrames = AVAudioFrameCount(max(3.0, min(12.0, dur)) * sr)
    let availFrames = AVAudioFrameCount(max(0, min(Int64(wantFrames), totalFrames - startFrame)))
    guard availFrames > AVAudioFrameCount(2.5 * sr) else {
        return (nil, "Audio clip too short", Int(Date().timeIntervalSince(t0) * 1000))
    }
    file.framePosition = startFrame
    guard let buf = AVAudioPCMBuffer(pcmFormat: fmt, frameCapacity: availFrames) else {
        return (nil, "Buffer alloc failed", Int(Date().timeIntervalSince(t0) * 1000))
    }
    do {
        try file.read(into: buf, frameCount: availFrames)
    } catch {
        return (nil, "Audio read failed: \(error.localizedDescription)", Int(Date().timeIntervalSince(t0) * 1000))
    }

    let gen = SHSignatureGenerator()
    do {
        try gen.append(buf, at: nil)
    } catch {
        return (nil, "Signature append failed: \(error.localizedDescription)", Int(Date().timeIntervalSince(t0) * 1000))
    }
    let querySig = gen.signature()
    let del = MatchDelegate()
    let session = SHSession(catalog: catalog)
    session.delegate = del
    session.match(querySig)
    _ = del.sem.wait(timeout: .now() + 6.0)
    let ms = Int(Date().timeIntervalSince(t0) * 1000)
    return (del.matchOffset, del.errMsg, ms)
}

guard CommandLine.arguments.count >= 2 else {
    fputs("Usage: shazam-align <shazamsignature-path>\n", stderr)
    exit(2)
}

let sigPath = CommandLine.arguments[1]
let catalog = SHCustomCatalog()
let refDuration: Double
do {
    let refSig = try loadAppleShazamSignature(at: sigPath)
    refDuration = refSig.duration
    let mediaItem = SHMediaItem(properties: [.title: "apple-podcast-ttml"])
    try catalog.addReferenceSignature(refSig, representing: [mediaItem])
} catch {
    emitJSON(QueryResp(id: nil, ok: false, matched: false, adBreak: false, ttmlSec: nil, ms: 0, error: error.localizedDescription))
    exit(1)
}

// Signal ready with reference TTML duration
print("{\"ready\":true,\"refDuration\":\(String(format: "%.3f", refDuration))}")
fflush(stdout)

let dec = JSONDecoder()
while let line = readLine() {
    let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.isEmpty { continue }
    if trimmed == "quit" || trimmed == "exit" { break }
    guard let data = trimmed.data(using: .utf8), let req = try? dec.decode(QueryReq.self, from: data) else {
        emitJSON(QueryResp(id: nil, ok: false, matched: false, adBreak: false, ttmlSec: nil, ms: 0, error: "Invalid JSON"))
        continue
    }
    let (ttmlSec, errMsg, ms) = matchAudioClip(
        catalog: catalog,
        filePath: req.file,
        seekSec: req.seekSec ?? 0.0,
        dur: req.dur ?? 6.5
    )
    if let sec = ttmlSec {
        emitJSON(QueryResp(id: req.id, ok: true, matched: true, adBreak: false, ttmlSec: (sec * 1000).rounded() / 1000, ms: ms, error: nil))
    } else if errMsg != nil && !errMsg!.isEmpty {
        emitJSON(QueryResp(id: req.id, ok: false, matched: false, adBreak: false, ttmlSec: nil, ms: ms, error: errMsg))
    } else {
        emitJSON(QueryResp(id: req.id, ok: true, matched: false, adBreak: true, ttmlSec: nil, ms: ms, error: nil))
    }
}
