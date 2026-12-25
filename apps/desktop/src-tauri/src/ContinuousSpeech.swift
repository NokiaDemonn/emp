import AVFAudio
import Foundation
import Speech

/// One on-device analysis stream per recording. A final result closes a phrase,
/// not the stream. Only the unfinished phrase is replaced by a revision.
@available(macOS 26.0, *)
@objc(EMPContinuousSpeech)
public final class ContinuousSpeech: NSObject {
    private let analyzer: SpeechAnalyzer
    private let input: AsyncStream<AnalyzerInput>.Continuation
    private let converter: AVAudioConverter
    private let failed: () -> Void

    private init(analyzer: SpeechAnalyzer, input: AsyncStream<AnalyzerInput>.Continuation,
                 converter: AVAudioConverter, failed: @escaping () -> Void) {
        self.analyzer = analyzer
        self.input = input
        self.converter = converter
        self.failed = failed
    }

    /// Use only installed models. A nil result selects the existing local recognizer.
    @objc public static func prepare(locale: Locale, format: AVAudioFormat, vocabulary: [String],
                                     ready: @escaping (ContinuousSpeech?) -> Void,
                                     update: @escaping (String) -> Void, ended: @escaping () -> Void) {
        Task { @MainActor in
            guard SpeechTranscriber.isAvailable,
                  let language = await SpeechTranscriber.supportedLocale(equivalentTo: locale),
                  await SpeechTranscriber.installedLocales.contains(where: { $0.identifier == language.identifier })
            else { return ready(nil) }

            let transcriber = SpeechTranscriber(locale: language, preset: .progressiveTranscription)
            guard let target = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber], considering: format),
                  let converter = AVAudioConverter(from: format, to: target)
            else { return ready(nil) }

            let analyzer = SpeechAnalyzer(modules: [transcriber])
            let (stream, input) = AsyncStream<AnalyzerInput>.makeStream(bufferingPolicy: .bufferingOldest(128))
            do {
                let context = AnalysisContext()
                context.contextualStrings[.general] = vocabulary
                try await analyzer.setContext(context)
                try await analyzer.prepareToAnalyze(in: target)
                try await analyzer.start(inputSequence: stream)
            } catch {
                await analyzer.cancelAndFinishNow()
                return ready(nil)
            }

            ready(ContinuousSpeech(analyzer: analyzer, input: input, converter: converter, failed: ended))
            var committed = ""
            do {
                for try await result in transcriber.results {
                    let phrase = String(result.text.characters)
                    guard !phrase.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { continue }
                    // SpeechTranscriber supplies the separator, including for languages without spaces.
                    let text = committed + phrase
                    if result.isFinal { committed = text }
                    update(text)
                }
            } catch {
                // The owner keeps the most recent nonempty transcript on interruptions.
            }
            ended()
        }
    }

    /// The audio tap is serial. Convert into an owned buffer before the tap returns.
    @objc public func append(_ buffer: AVAudioPCMBuffer) {
        let format = converter.outputFormat
        let frames = ceil(Double(buffer.frameLength) * format.sampleRate / buffer.format.sampleRate)
        guard let output = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(frames)) else {
            return DispatchQueue.main.async(execute: failed)
        }
        var supplied = false
        let status = converter.convert(to: output, error: nil) { _, state in
            if supplied { state.pointee = .noDataNow; return nil }
            supplied = true
            state.pointee = .haveData
            return buffer
        }
        if status == .error { return DispatchQueue.main.async(execute: failed) }
        if output.frameLength > 0, case .dropped = input.yield(AnalyzerInput(buffer: output)) {
            DispatchQueue.main.async(execute: failed)
        }
    }

    @objc public func finish() {
        input.finish()
        Task { @MainActor in
            do { try await analyzer.finalizeAndFinishThroughEndOfInput() }
            catch { failed() }
        }
    }

    @objc public func cancel() {
        input.finish()
        Task { [analyzer] in await analyzer.cancelAndFinishNow() }
    }
}
