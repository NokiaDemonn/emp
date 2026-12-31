import CoreImage
import Foundation
import ImageIO
import VideoToolbox

// Runs on the pipe reader, off the main thread. WebCodecs produces low-delay
// AVC samples in decode order. VideoToolbox can display them without a file.
final class Decoder {
    private let context = CIContext(options: [.cacheIntermediates: false])
    private var session: VTDecompressionSession?
    private var format: CMVideoFormatDescription?
    private var keyNeeded = true

    func reset() {
        if let session { VTDecompressionSessionInvalidate(session) }
        session = nil
        format = nil
        keyNeeded = true
        context.clearCaches()
    }

    func configure(_ data: Data) -> Bool {
        reset()
        guard data.count >= 11 else { return false }
        let width = Int32(data[0]) * 256 + Int32(data[1])
        let height = Int32(data[2]) * 256 + Int32(data[3])
        let attributes =
            [
                kCMFormatDescriptionExtension_SampleDescriptionExtensionAtoms:
                    ["avcC": Data(data.dropFirst(4))]
            ] as CFDictionary
        guard
            CMVideoFormatDescriptionCreate(
                allocator: nil, codecType: kCMVideoCodecType_H264,
                width: width, height: height, extensions: attributes,
                formatDescriptionOut: &format) == noErr, let format
        else { return false }
        return VTDecompressionSessionCreate(
            allocator: nil, formatDescription: format,
            decoderSpecification: nil, imageBufferAttributes: nil, outputCallback: nil,
            decompressionSessionOut: &session) == noErr
    }

    func video(_ data: Data, key: Bool) -> CGImage? {
        guard let session, let format, !keyNeeded || key else { return nil }
        var block: CMBlockBuffer?
        guard
            CMBlockBufferCreateWithMemoryBlock(
                allocator: nil, memoryBlock: nil,
                blockLength: data.count, blockAllocator: nil, customBlockSource: nil, offsetToData: 0,
                dataLength: data.count, flags: 0, blockBufferOut: &block) == noErr, let block
        else { return nil }
        guard
            data.withUnsafeBytes({ buf in
                CMBlockBufferReplaceDataBytes(
                    with: buf.baseAddress!, blockBuffer: block,
                    offsetIntoDestination: 0, dataLength: data.count)
            }) == noErr
        else { return nil }
        var sample: CMSampleBuffer?
        var size = data.count
        guard
            CMSampleBufferCreateReady(
                allocator: nil, dataBuffer: block, formatDescription: format,
                sampleCount: 1, sampleTimingEntryCount: 0, sampleTimingArray: nil, sampleSizeEntryCount: 1,
                sampleSizeArray: &size, sampleBufferOut: &sample) == noErr, let sample
        else { return nil }
        var output: CVImageBuffer?
        // With async and temporal processing both disabled, the callback finishes before return.
        let result = VTDecompressionSessionDecodeFrame(
            session, sampleBuffer: sample, flags: [],
            infoFlagsOut: nil
        ) { status, _, pixel, _, _ in
            if status == noErr { output = pixel }
        }
        guard result == noErr, let output else {
            keyNeeded = true
            return nil
        }
        keyNeeded = false
        let image = CIImage(cvPixelBuffer: output)
        return context.createCGImage(image, from: image.extent)
    }

    func jpeg(_ data: Data) -> CGImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
            let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [String: Any],
            let w = props[kCGImagePropertyPixelWidth as String] as? Int, w <= 1920,
            let h = props[kCGImagePropertyPixelHeight as String] as? Int, h <= 1080
        else { return nil }
        return CGImageSourceCreateImageAtIndex(
            source, 0,
            [kCGImageSourceShouldCacheImmediately: true] as CFDictionary)
    }
}

extension FileHandle {
    func nextPacket() -> (UInt8, Data)? {
        guard let bytes = try? read(upToCount: 4), bytes.count == 4 else { return nil }
        let size = bytes.reduce(0) { $0 * 256 + Int($1) }
        guard size > 0 && size <= 4 * 1024 * 1024 else { return nil }
        var data = Data()
        while data.count < size {
            guard let more = try? read(upToCount: size - data.count), !more.isEmpty else { return nil }
            data.append(more)
        }
        return (data[0], Data(data.dropFirst()))
    }
}
