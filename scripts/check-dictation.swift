// macOS 26+ with an installed English transcription model. No microphone or daemon.
// xcrun swiftc apps/desktop/src-tauri/src/ContinuousSpeech.swift scripts/check-dictation.swift -o /tmp/emp-check-voice
// /tmp/emp-check-voice
import AVFAudio
import Foundation

@main
struct CheckDictation {
    static func main() async throws {
        guard #available(macOS 26.0, *) else { return }
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString).aiff")
        defer { try? FileManager.default.removeItem(at: url) }
        let say = Process()
        say.executableURL = URL(fileURLWithPath: "/usr/bin/say")
        say.arguments = ["-v", "Samantha", "-o", url.path,
                         "Please make a red cube. [[slnc 1300]] Move the camera to the left. [[slnc 5000]] Save the scene in a new folder."]
        try say.run()
        say.waitUntilExit()
        let audio = try AVAudioFile(forReading: url)
        var text = ""
        var finished = false
        DispatchQueue.main.asyncAfter(deadline: .now() + 60) { fatalError("Recognition stalled") }
        await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
            ContinuousSpeech.prepare(locale: Locale(identifier: "en_US"), format: audio.processingFormat, vocabulary: []) { stream in
                guard let stream else { fatalError("English transcription unavailable") }
                Task { @MainActor in
                    while audio.framePosition < audio.length {
                        let size = AVAudioFrameCount(audio.processingFormat.sampleRate / 10)
                        let chunk = AVAudioPCMBuffer(pcmFormat: audio.processingFormat, frameCapacity: size)!
                        try audio.read(into: chunk)
                        stream.append(chunk)
                        try await Task.sleep(for: .milliseconds(100))
                    }
                    finished = true
                    stream.finish()
                }
            } update: { result in
                text = result.lowercased()
            } ended: {
                precondition(finished, "A pause ended the session")
                done.resume()
            }
        }
        let words = text.split(whereSeparator: { !$0.isLetter }).filter { ["cube", "camera", "folder"].contains($0) }
        precondition(words == ["cube", "camera", "folder"], "Lost or repeated a phrase: \(text)")
        print("Passed on-device dictation across short and long pauses.")
    }
}
