import AppKit

/// Scoped to the display while it is the first responder. There is no
/// system-wide event monitor, pasteboard bridge or event history.
final class RemoteInput {
    typealias Sender = ([UInt8]) -> Void
    private var send: Sender?
    var active: Bool { send != nil }
    private var pressed = Set<UInt8>()
    private var modifiers = Set<UInt8>()
    private var keys = Set<UInt8>()
    private var lastMove: TimeInterval = 0

    enum Kind: UInt8 {
        case enable = 1
        case disable, move, press, release, keyDown, keyUp, wheel, heartbeat
    }

    // Eight bytes, network byte order. The viewer adds a connection number.
    private func emit(_ kind: Kind, _ code: UInt8 = 0, _ x: UInt16 = 0, _ y: UInt16 = 0, _ delta: Int16 = 0) {
        let d = UInt16(bitPattern: delta)
        send?([
            kind.rawValue, code, UInt8(x >> 8), UInt8(x & 255), UInt8(y >> 8), UInt8(y & 255),
            UInt8(d >> 8), UInt8(d & 255),
        ])
    }

    func start(_ callback: @escaping Sender) {
        guard !active else { return }
        send = callback
        emit(.enable)
    }
    func stop() {
        emit(.disable)
        send = nil
        pressed.removeAll()
        keys.removeAll()
        modifiers.removeAll()
        lastMove = 0
    }
    func pulse() { emit(.heartbeat) }

    static func point(_ p: CGPoint, in rect: CGRect, clamp: Bool) -> (UInt16, UInt16)? {
        guard rect.width > 0, rect.height > 0, clamp || rect.contains(p) else { return nil }
        func unit(_ f: CGFloat) -> UInt16 {
            UInt16((min(1, max(0, f)) * 65535).rounded())
        }
        return (unit((p.x - rect.minX) / rect.width), unit((rect.maxY - p.y) / rect.height))
    }

    func pointer(_ kind: Kind, _ event: NSEvent, in view: Display) {
        guard active, let rect = view.pictureRect else { return }
        let code: UInt8
        switch event.type {
        case .rightMouseDown, .rightMouseUp, .rightMouseDragged: code = 1
        case .otherMouseDown, .otherMouseUp, .otherMouseDragged:
            guard event.buttonNumber == 2 else { return }
            code = 2
        default: code = 0
        }
        let p = view.convert(event.locationInWindow, from: nil)
        let dragging = (kind == .move || kind == .release) && !pressed.isEmpty
        guard let (x, y) = Self.point(p, in: rect, clamp: dragging) else { return }
        switch kind {
        case .move:
            guard event.timestamp - lastMove >= 1.0 / 100 || lastMove == 0 else { return }
            lastMove = event.timestamp
            emit(kind, 0, x, y)
        case .press:
            pressed.insert(code)
            emit(kind, code, x, y)
        case .release:
            guard pressed.remove(code) != nil else { return }
            emit(kind, code, x, y)
        case .wheel:
            let multiplier: CGFloat = event.hasPreciseScrollingDeltas ? 3 : 120
            for (axis, amount) in [(UInt8(0), event.scrollingDeltaY), (UInt8(1), -event.scrollingDeltaX)] {
                let value = Int16(min(1200, max(-1200, (amount * multiplier).rounded())))
                if value != 0 { emit(.wheel, axis, x, y, value) }
            }
        default: break
        }
    }

    // Hardware positions on the Mac map to Windows virtual keys. Windows
    // interprets the keys with the layout selected on that PC.
    private static let vk: [UInt16: UInt8] = [
        0: 65, 1: 83, 2: 68, 3: 70, 4: 72, 5: 71, 6: 90, 7: 88, 8: 67, 9: 86, 11: 66,
        12: 81, 13: 87, 14: 69, 15: 82, 16: 89, 17: 84, 18: 49, 19: 50, 20: 51, 21: 52,
        22: 54, 23: 53, 24: 187, 25: 57, 26: 55, 27: 189, 28: 56, 29: 48, 30: 221,
        31: 79, 32: 85, 33: 219, 34: 73, 35: 80, 36: 13, 37: 76, 38: 74, 39: 222,
        40: 75, 41: 186, 42: 220, 43: 188, 44: 191, 45: 78, 46: 77, 47: 190,
        48: 9, 49: 32, 50: 192, 51: 8, 65: 190, 76: 13, 82: 48, 83: 49, 84: 50,
        85: 51, 86: 52, 87: 53, 88: 54, 89: 55, 91: 56, 92: 57,
        96: 116, 97: 117, 98: 118, 99: 114, 100: 119, 101: 120, 103: 122, 109: 121,
        111: 123, 114: 45, 115: 36, 116: 33, 117: 46, 118: 115, 119: 35, 120: 113,
        121: 34, 122: 112, 123: 37, 124: 39, 125: 40, 126: 38,
    ]

    func flags(_ flags: NSEvent.ModifierFlags) {
        guard active else { return }
        for (flag, key) in [(NSEvent.ModifierFlags.shift, UInt8(16)), (.control, 17), (.option, 18)] {
            if flags.contains(flag) {
                if modifiers.insert(key).inserted { emit(.keyDown, key) }
            } else if modifiers.remove(key) != nil {
                emit(.keyUp, key)
            }
        }
    }
    func down(_ event: NSEvent) {
        guard active, !event.modifierFlags.contains(.command), let key = Self.vk[event.keyCode] else { return }
        flags(event.modifierFlags)
        keys.insert(key)
        emit(.keyDown, key)
    }
    func up(_ event: NSEvent) {
        guard let key = Self.vk[event.keyCode], keys.remove(key) != nil else { return }
        emit(.keyUp, key)
    }
    func tap(_ key: UInt8) {
        emit(.keyDown, key)
        emit(.keyUp, key)
    }
    func shortcut(_ event: NSEvent) -> Bool {
        guard active, event.type == .keyDown, event.modifierFlags.contains(.command),
            let key = Self.vk[event.keyCode], [65, 67, 70, 83, 86, 88, 89, 90].contains(key),
            !event.modifierFlags.contains(.control)
        else { return false }
        flags(event.modifierFlags)
        emit(.keyDown, 17)
        tap(key)
        emit(.keyUp, 17)
        return true
    }
}
