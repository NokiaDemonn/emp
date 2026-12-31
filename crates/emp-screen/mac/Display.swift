import AppKit

/// Watch pans the local crop. Control maps the same rect to Windows.
final class Display: NSView {
    private var image: CGImage?
    private var offset = CGPoint.zero
    private var scale: CGFloat = 0
    let input = RemoteInput()
    var escape: (() -> Void)?
    private var tracking: NSTrackingArea?
    override var acceptsFirstResponder: Bool { input.active }
    override func resignFirstResponder() -> Bool {
        if input.active { escape?() }
        return true
    }
    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let tracking { removeTrackingArea(tracking) }
        let area = NSTrackingArea(
            rect: .zero, options: [.inVisibleRect, .mouseMoved, .activeInKeyWindow], owner: self, userInfo: nil)
        addTrackingArea(area)
        tracking = area
    }
    override func mouseMoved(with event: NSEvent) { input.pointer(.move, event, in: self) }
    override func mouseUp(with event: NSEvent) { input.pointer(.release, event, in: self) }
    override func rightMouseDown(with event: NSEvent) { input.pointer(.press, event, in: self) }
    override func rightMouseDragged(with event: NSEvent) { input.pointer(.move, event, in: self) }
    override func rightMouseUp(with event: NSEvent) { input.pointer(.release, event, in: self) }
    override func otherMouseDown(with event: NSEvent) { input.pointer(.press, event, in: self) }
    override func otherMouseDragged(with event: NSEvent) { input.pointer(.move, event, in: self) }
    override func otherMouseUp(with event: NSEvent) { input.pointer(.release, event, in: self) }
    override func flagsChanged(with event: NSEvent) { input.flags(event.modifierFlags) }
    override func keyDown(with event: NSEvent) {
        if event.keyCode == 53 {
            escape?()
            return
        }
        input.down(event)
    }
    override func keyUp(with event: NSEvent) { input.up(event) }
    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        input.shortcut(event) || super.performKeyEquivalent(with: event)
    }
    var changed: ((CGFloat) -> Void)?
    override var isFlipped: Bool { false }
    private var fit: CGFloat {
        guard let image else { return 1 }
        return min(bounds.width / CGFloat(image.width), bounds.height / CGFloat(image.height))
    }
    private var factor: CGFloat { scale == 0 ? fit : max(fit, scale) }

    func update(_ frame: CGImage?) {
        if image?.width != frame?.width || image?.height != frame?.height { zoom(0) }
        image = frame
        needsDisplay = true
    }

    func zoom(_ value: CGFloat, at point: CGPoint? = nil) {
        let old = max(factor, 0.001)
        scale = value
        if let p = point {
            let x = p.x - bounds.midX
            let y = p.y - bounds.midY
            offset = CGPoint(x: x - (x - offset.x) * factor / old, y: y - (y - offset.y) * factor / old)
        } else {
            offset = .zero
        }
        changed?(value)
        window?.invalidateCursorRects(for: self)
        needsDisplay = true
    }

    override func resetCursorRects() {
        if !input.active && factor > fit { addCursorRect(bounds, cursor: .openHand) }
    }
    override func mouseDown(with event: NSEvent) {
        if input.active {
            input.pointer(.press, event, in: self)
            return
        }
        if event.clickCount == 2 {
            zoom(scale == 0 ? max(1, fit * 2) : 0, at: convert(event.locationInWindow, from: nil))
        }
    }
    override func mouseDragged(with event: NSEvent) {
        if input.active {
            input.pointer(.move, event, in: self)
            return
        }
        offset.x += event.deltaX
        offset.y -= event.deltaY
        needsDisplay = true
    }
    override func scrollWheel(with event: NSEvent) {
        if input.active {
            input.pointer(.wheel, event, in: self)
            return
        }
        offset.x += event.scrollingDeltaX
        offset.y -= event.scrollingDeltaY
        needsDisplay = true
    }
    override func magnify(with event: NSEvent) {
        let next = factor * (1 + event.magnification)
        zoom(next <= fit ? 0 : min(5, next), at: convert(event.locationInWindow, from: nil))
    }

    var pictureRect: CGRect? {
        guard let image else { return nil }
        let w = CGFloat(image.width) * factor
        let h = CGFloat(image.height) * factor
        let dx = max(0, (w - bounds.width) / 2)
        let dy = max(0, (h - bounds.height) / 2)
        offset.x = min(dx, max(-dx, offset.x))
        offset.y = min(dy, max(-dy, offset.y))
        return NSRect(x: bounds.midX - w / 2 + offset.x, y: bounds.midY - h / 2 + offset.y, width: w, height: h)
    }
    override func draw(_ rect: NSRect) {
        NSColor.black.setFill()
        rect.fill()
        guard let image, let pictureRect, let context = NSGraphicsContext.current?.cgContext else { return }
        context.interpolationQuality = .high
        context.draw(image, in: pictureRect)
    }
}
