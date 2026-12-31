import AppKit

/// App-local synthetic events. No real window is activated and no desktop
/// permissions, network or global input monitor are used.
@main struct InputTest {
    static func main() {
        _ = NSApplication.shared
        let view = Display(frame: NSRect(x: 0, y: 0, width: 800, height: 600))
        let context = CGContext(
            data: nil, width: 1280, height: 720, bitsPerComponent: 8,
            bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
        view.update(context.makeImage())
        let input = view.input
        let rect = view.pictureRect!
        precondition(rect == CGRect(x: 0, y: 75, width: 800, height: 450))
        precondition(RemoteInput.point(CGPoint(x: 10, y: 10), in: rect, clamp: false) == nil)
        let corner = RemoteInput.point(CGPoint(x: -10, y: 600), in: rect, clamp: true)!
        precondition(corner == (0, 0))
        view.zoom(2)
        let enlarged = view.pictureRect!
        precondition(enlarged.width == 2560)
        let center = RemoteInput.point(CGPoint(x: 400, y: 300), in: enlarged, clamp: false)!
        precondition(center == (32768, 32768))
        view.zoom(0)

        func mouse(_ type: NSEvent.EventType, _ x: CGFloat, _ y: CGFloat) -> NSEvent {
            NSEvent.mouseEvent(
                with: type, location: CGPoint(x: x, y: y), modifierFlags: [],
                timestamp: 20, windowNumber: 0, context: nil, eventNumber: 0, clickCount: 1, pressure: 0.5)!
        }
        func key(_ code: UInt16, _ flags: NSEvent.ModifierFlags = [], _ type: NSEvent.EventType = .keyDown)
            -> NSEvent
        {
            NSEvent.keyEvent(
                with: type, location: .zero, modifierFlags: flags, timestamp: 2,
                windowNumber: 0, context: nil, characters: "a", charactersIgnoringModifiers: "a",
                isARepeat: false, keyCode: code)!
        }
        var actions = [[UInt8]]()
        view.escape = { input.stop() }
        view.mouseDown(with: mouse(.leftMouseDown, 400, 300))
        precondition(!input.active)
        input.start { actions.append($0) }
        view.mouseDown(with: mouse(.leftMouseDown, 300, 25))
        view.mouseUp(with: mouse(.leftMouseUp, 300, 25))
        precondition(actions.count == 1)
        view.mouseDown(with: mouse(.leftMouseDown, 400, 300))
        view.mouseUp(with: mouse(.leftMouseUp, 400, 300))
        view.rightMouseDown(with: mouse(.rightMouseDown, 400, 300))
        view.rightMouseDragged(with: mouse(.rightMouseDragged, 500, 200))
        view.rightMouseUp(with: mouse(.rightMouseUp, -50, -100))
        precondition(actions[1] == [4, 0, 128, 0, 128, 0, 0, 0])
        precondition(actions[5] == [5, 1, 0, 0, 255, 255, 0, 0])
        view.keyDown(with: key(0))
        view.keyUp(with: key(0, [], .keyUp))
        precondition(view.performKeyEquivalent(with: key(8, .command)))
        precondition(!input.shortcut(key(12, .command)))
        view.keyDown(with: key(53))
        precondition(!input.active)
        view.keyDown(with: key(0))
        precondition(
            actions.map { Array($0.prefix(2)) } == [
                [1, 0], [4, 0], [5, 0], [4, 1], [3, 0], [5, 1], [6, 65], [7, 65],
                [6, 17], [6, 67], [7, 67], [7, 17], [2, 0],
            ])
        print("Watch, fit and zoom, click and drag, right-click, keyboard, shortcuts and Escape passed.")
    }
}
