import AppKit

@main struct DecodeTest {
    static func main() throws {
        for file in CommandLine.arguments.dropFirst() {
            let reader = try FileHandle(forReadingFrom: URL(fileURLWithPath: file))
            let decoder = Decoder()
            var frames = 0
            var image: CGImage?
            while let (kind, data) = reader.nextPacket() {
                switch kind {
                case 65:
                    precondition(decoder.configure(data), "Bad AVC config")
                    continue
                case 75, 68: image = decoder.video(data, key: kind == 75)
                case 74: image = decoder.jpeg(data)
                default: fatalError("Unknown packet")
                }
                precondition(image?.width == 1280 && image?.height == 720, "Decode failure")
                frames += 1
            }
            precondition(frames >= 2)
            try NSBitmapImageRep(cgImage: image!).representation(using: .png, properties: [:])!.write(
                to: URL(fileURLWithPath: file + ".png"))
            print("Decoded", frames, "frames at 1280 × 720")
            decoder.reset()
        }
    }
}
