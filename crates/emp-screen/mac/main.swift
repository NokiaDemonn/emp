import AppKit

let red = NSColor(srgbRed: 232 / 255, green: 23 / 255, blue: 63 / 255, alpha: 1)

private func label(_ text: String, _ size: CGFloat, strong: Bool = false) -> NSTextField {
    let field = NSTextField(labelWithString: text)
    field.font = .systemFont(ofSize: size, weight: strong ? .semibold : .regular)
    field.textColor = strong ? .labelColor : .secondaryLabelColor
    field.alignment = .center
    field.lineBreakMode = .byWordWrapping
    field.maximumNumberOfLines = 0
    field.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    return field
}

final class Viewer: NSObject, NSApplicationDelegate, NSWindowDelegate {
    private let window = NSWindow(
        contentRect: NSRect(x: 0, y: 0, width: 720, height: 448),
        styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
    private let display = Display()
    private let help = NSStackView()
    private let heading = label("Connecting to Tailscale…", 21, strong: true)
    private let detail = label("", 14)
    private let address = label("", 14, strong: true)
    private let next = label("", 13)
    private let state = label("Connecting…", 12)
    private let pin = NSButton(checkboxWithTitle: "Keep on top", target: nil, action: nil)
    private let retry = NSButton(title: "Try again", target: nil, action: nil)
    private let zoom = NSSegmentedControl(
        labels: ["Fit", "100%", "200%"], trackingMode: .selectOne, target: nil, action: nil)
    private let mode = NSSegmentedControl(
        labels: ["Watch", "Control"], trackingMode: .selectOne, target: nil, action: nil)
    private let code = label("", 22, strong: true)
    private var connection: Data?
    private var lastPicture = Date.distantPast
    private var heartbeat: Timer?
    private var service: Process?
    private var pipe: Pipe?
    private var pc = ""
    private var url = ""
    private var resolution = ""
    private var showing = false
    private var stopping = false
    private var generation = 0
    private var activity: NSObjectProtocol?

    func applicationDidFinishLaunching(_ notification: Notification) {
        window.title = "EMP Screen  ·  Watch & Control"
        window.isReleasedWhenClosed = false
        window.delegate = self
        window.contentMinSize = NSSize(width: 450, height: 294)
        window.collectionBehavior = [.fullScreenPrimary]
        window.isRestorable = false
        window.center()
        if !window.setFrameUsingName("EMP Screen") {
            if let area = NSScreen.main?.visibleFrame {
                window.setFrameTopLeftPoint(NSPoint(x: area.maxX - window.frame.width - 20, y: area.maxY - 28))
            }
        }
        window.setFrameAutosaveName("EMP Screen")
        makeMenu()
        makeView()
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        start()
    }

    private func makeMenu() {
        let main = NSMenu()
        let app = NSMenu()
        main.addItem(withTitle: "", action: nil, keyEquivalent: "").submenu = app
        app.addItem(withTitle: "Hide EMP Screen", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        app.addItem(
            withTitle: "Quit EMP Screen", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        let view = NSMenu(title: "View")
        main.addItem(withTitle: "", action: nil, keyEquivalent: "").submenu = view
        view.addItem(withTitle: "Copy sharing address", action: #selector(copyAddress), keyEquivalent: "c")
            .target = self
        view.addItem(withTitle: "Fit to window", action: #selector(fit), keyEquivalent: "0").target = self
        view.addItem(withTitle: "Actual size", action: #selector(actual), keyEquivalent: "1").target = self
        view.addItem(
            withTitle: "Toggle Full Screen", action: #selector(NSWindow.toggleFullScreen(_:)),
            keyEquivalent: "f"
        ).keyEquivalentModifierMask = [.command, .control]
        view.addItem(
            withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        view.addItem(withTitle: "Close", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        let keys = NSMenu(title: "PC")
        main.addItem(withTitle: "", action: nil, keyEquivalent: "").submenu = keys
        keys.addItem(withTitle: "Send Windows Key", action: #selector(windowsKey), keyEquivalent: "").target =
            self
        keys.addItem(withTitle: "Send Escape", action: #selector(windowsEscape), keyEquivalent: "").target =
            self
        NSApp.mainMenu = main
    }

    private func makeView() {
        let content = window.contentView!
        content.wantsLayer = true
        let area = NSView()
        let line = NSBox()
        line.boxType = .separator
        pin.target = self
        pin.action = #selector(togglePin)
        pin.toolTip = "Keep the picture above your EMP chats"
        pin.state = .off
        let end = NSButton(title: "Close", target: self, action: #selector(close))
        end.toolTip = "End this screen session and close the viewer"
        retry.target = self
        retry.action = #selector(start)
        mode.target = self
        mode.action = #selector(switchMode)
        mode.selectedSegment = 0
        mode.toolTip = "Control sends clicks and keystrokes to the PC. Press Esc to watch."
        mode.selectedSegmentBezelColor = red
        display.escape = { [weak self] in self?.watch() }
        code.font = .monospacedDigitSystemFont(ofSize: 22, weight: .semibold)
        code.textColor = red
        code.setAccessibilityLabel("Windows pairing code")
        zoom.target = self
        zoom.action = #selector(setZoom)
        zoom.selectedSegment = 0
        zoom.toolTip = "Double-click to zoom. Drag or scroll to pan."
        display.changed = { [weak self] scale in
            self?.zoom.selectedSegment = [CGFloat(0), 1, 2].firstIndex(of: scale) ?? -1
        }
        display.setAccessibilityLabel("Shared Windows display")
        let space = NSView()
        let controls = NSStackView(views: [mode, state, space, zoom, pin, end])
        controls.orientation = .horizontal
        controls.spacing = 9
        state.setContentCompressionResistancePriority(.init(220), for: .horizontal)
        state.lineBreakMode = .byTruncatingTail
        state.maximumNumberOfLines = 1
        space.setContentHuggingPriority(.defaultLow, for: .horizontal)
        let icon = NSImageView(image: NSImage(systemSymbolName: "display", accessibilityDescription: nil)!)
        icon.symbolConfiguration = .init(pointSize: 38, weight: .regular)
        icon.contentTintColor = red
        address.font = .monospacedSystemFont(ofSize: 14, weight: .medium)
        address.isSelectable = true
        address.lineBreakMode = .byCharWrapping
        address.toolTip = "Select the link or press ⌘C to copy it"
        help.orientation = .vertical
        help.alignment = .centerX
        help.spacing = 12
        for item in [icon, heading, detail, address, next, code, retry] as [NSView] {
            help.addArrangedSubview(item)
            item.widthAnchor.constraint(lessThanOrEqualTo: help.widthAnchor).isActive = true
        }
        for item in [area, line, controls] {
            item.translatesAutoresizingMaskIntoConstraints = false
            content.addSubview(item)
        }
        for item in [display, help] {
            item.translatesAutoresizingMaskIntoConstraints = false
            area.addSubview(item)
        }
        NSLayoutConstraint.activate([
            area.leadingAnchor.constraint(equalTo: content.leadingAnchor),
            area.trailingAnchor.constraint(equalTo: content.trailingAnchor),
            area.topAnchor.constraint(equalTo: content.topAnchor),
            area.bottomAnchor.constraint(equalTo: line.topAnchor),
            line.leadingAnchor.constraint(equalTo: content.leadingAnchor),
            line.trailingAnchor.constraint(equalTo: content.trailingAnchor),
            line.bottomAnchor.constraint(equalTo: controls.topAnchor, constant: -9),
            controls.leadingAnchor.constraint(equalTo: content.leadingAnchor, constant: 14),
            controls.trailingAnchor.constraint(equalTo: content.trailingAnchor, constant: -12),
            controls.bottomAnchor.constraint(equalTo: content.bottomAnchor, constant: -9),
            display.leadingAnchor.constraint(equalTo: area.leadingAnchor),
            display.trailingAnchor.constraint(equalTo: area.trailingAnchor),
            display.topAnchor.constraint(equalTo: area.topAnchor),
            display.bottomAnchor.constraint(equalTo: area.bottomAnchor),
            help.centerXAnchor.constraint(equalTo: area.centerXAnchor),
            help.centerYAnchor.constraint(equalTo: area.centerYAnchor),
            help.widthAnchor.constraint(equalTo: area.widthAnchor, constant: -36),
        ])
    }

    @objc private func windowsKey() { display.input.tap(91) }
    @objc private func windowsEscape() { display.input.tap(27) }

    private func watch() {
        heartbeat?.invalidate()
        heartbeat = nil
        display.input.stop()
        window.acceptsMouseMovedEvents = false
        mode.selectedSegment = 0
        window.invalidateCursorRects(for: display)
        updateStatus()
    }

    @objc private func switchMode() {
        guard mode.selectedSegment == 1 else {
            watch()
            return
        }
        guard let connection, showing else {
            watch()
            let note = NSAlert()
            note.messageText = "Enable control on the PC"
            note.informativeText =
                "Browser sharing is view only. Stop sharing in the browser, then open \(url) on the PC. Download EMP Control and enter the code shown here."
            note.addButton(withTitle: "OK")
            note.beginSheetModal(for: window)
            return
        }
        guard window.isKeyWindow, NSApp.isActive, Date().timeIntervalSince(lastPicture) < 2.5,
            let writer = pipe?.fileHandleForWriting
        else {
            watch()
            return
        }
        guard !display.input.active else { return }
        display.input.start { [weak self] bytes in
            do {
                try writer.write(contentsOf: connection + Data(bytes))
            } catch {
                DispatchQueue.main.async { self?.watch() }
            }
        }
        window.acceptsMouseMovedEvents = true
        guard window.makeFirstResponder(display) else {
            watch()
            return
        }
        window.invalidateCursorRects(for: display)
        let timer = Timer(timeInterval: 0.7, repeats: true) { [weak self] _ in
            guard let self else { return }
            if !self.window.isKeyWindow || self.window.firstResponder !== self.display
                || Date().timeIntervalSince(self.lastPicture) >= 2.5
            {
                self.watch()
            } else {
                self.display.input.pulse()
            }
        }
        heartbeat = timer
        RunLoop.main.add(timer, forMode: .common)
        updateStatus()
    }
    func windowDidResignKey(_ notification: Notification) { watch() }
    func windowWillMiniaturize(_ notification: Notification) { watch() }
    func applicationDidResignActive(_ notification: Notification) { watch() }

    @objc private func togglePin() {
        window.level = pin.state == .on ? .floating : .normal
    }
    @objc private func setZoom() {
        let index = zoom.selectedSegment
        if index >= 0 { display.zoom(CGFloat(index)) }
    }
    @objc private func fit() { display.zoom(0) }
    @objc private func actual() { display.zoom(1) }
    @objc private func copyAddress() {
        if display.input.active {
            if let event = NSApp.currentEvent { _ = display.input.shortcut(event) }
            return
        }
        if !url.isEmpty {
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(url, forType: .string)
        }
    }
    @objc private func close() { window.performClose(nil) }

    private func idle(_ message: String? = nil) {
        if let activity {
            ProcessInfo.processInfo.endActivity(activity)
            self.activity = nil
        }
        showing = false
        watch()
        connection = nil
        lastPicture = .distantPast
        mode.isHidden = true
        pin.isHidden = false
        state.isHidden = false
        state.textColor = .secondaryLabelColor
        resolution = ""
        display.update(nil)
        display.isHidden = true
        zoom.isHidden = true
        help.isHidden = false
        retry.isHidden = message == nil
        let waiting = message == nil && !url.isEmpty
        address.isHidden = !waiting
        next.isHidden = !waiting
        code.isHidden = !waiting || code.stringValue.isEmpty
        window.title = "EMP Screen  ·  Watch & Control"
        heading.stringValue =
            waiting ? "Connect to \(pc)" : message == nil ? "Connecting to Tailscale…" : "Can’t show the screen"
        detail.stringValue = message ?? (waiting ? "On the PC, open this address in Edge or Chrome." : "")
        address.stringValue = waiting ? url : ""
        next.stringValue = "For control, open EMP Control on Windows and enter this code."
        state.stringValue = waiting ? "Waiting for Windows" : message == nil ? "Connecting…" : "Disconnected"
    }

    private func frame(_ image: CGImage) {
        lastPicture = Date()
        if !showing {
            mode.isHidden = false
            showing = true
            activity = ProcessInfo.processInfo.beginActivity(
                options: [.userInitiatedAllowingIdleSystemSleep], reason: "Showing the selected Windows display"
            )
            help.isHidden = true
            display.isHidden = false
            zoom.isHidden = false
            window.title = "\(pc)  ·  EMP Screen"
        }
        let status = "Live  ·  \(image.width) × \(image.height)"
        if resolution != status {
            resolution = status
            updateStatus()
        }
        display.update(image)
    }
    private func updateStatus() {
        guard showing else { return }
        let active = display.input.active
        state.textColor = active ? red : .secondaryLabelColor
        state.stringValue = active ? "Esc to watch" : (window.frame.width < 680 ? "Live" : resolution)
        state.isHidden = window.frame.width < 490
        pin.isHidden = window.frame.width < 604
        window.title =
            "\(pc)  ·  " + (active ? "Control  ·  Esc to watch" : connection == nil ? "Watch only" : "Watch")
            + "  ·  EMP Screen"
        display.toolTip = active ? nil : "Double-click to zoom. Drag or scroll to pan."
        zoom.toolTip = active ? "Select Watch to pan." : "Double-click to zoom. Drag or scroll to pan."
        mode.toolTip =
            active
            ? "Ctrl = Control, Option = Alt. Use the PC menu for Windows and Escape."
            : "Control sends clicks and typing to the PC."
    }
    func windowDidResize(_ notification: Notification) { updateStatus() }

    @objc private func start() {
        generation += 1
        let id = generation
        stopChild()
        pc = ""
        url = ""
        code.stringValue = ""
        idle()
        let process = Process()
        process.executableURL = Bundle.main.executableURL!.deletingLastPathComponent().appendingPathComponent(
            "emp-screen")
        if let index = CommandLine.arguments.firstIndex(of: "--pc"), index + 1 < CommandLine.arguments.count {
            process.arguments = [CommandLine.arguments[index + 1]]
        }
        let input = Pipe()
        let output = Pipe()
        process.standardInput = input
        process.standardOutput = output
        process.standardError = FileHandle.nullDevice
        do { try process.run() } catch {
            idle("Couldn’t launch the screen receiver. Reinstall EMP Screen.")
            return
        }
        pipe = input
        service = process
        DispatchQueue.global(qos: .userInitiated).async {
            self.consume(output.fileHandleForReading, id: id)
        }
    }

    private func consume(_ reader: FileHandle, id: Int) {
        let decoder = Decoder()
        var failed = false
        var error = "Connection closed. Check Tailscale on both computers."
        while !failed, let (kind, data) = reader.nextPacket() {
            autoreleasepool {
                var picture: CGImage?
                switch kind {
                case 82:  // R
                    guard let info = try? JSONDecoder().decode([String: String].self, from: data),
                        let name = info["pc"], let link = info["url"]
                    else {
                        failed = true
                        return
                    }
                    DispatchQueue.main.sync {
                        if generation == id {
                            pc = name.uppercased()
                            url = link
                            idle()
                        }
                    }
                case 80:  // P — a code generated locally by the receiver
                    guard data.count == 6, data.allSatisfy({ (48...57).contains($0) }) else {
                        failed = true
                        return
                    }
                    DispatchQueue.main.sync {
                        if generation == id {
                            code.stringValue = String(decoding: data, as: UTF8.self)
                            code.isHidden = showing || url.isEmpty
                        }
                    }
                case 78:  // N — native connection, never sent by the browser
                    guard data.count == 4 else {
                        failed = true
                        return
                    }
                    DispatchQueue.main.sync {
                        if generation == id {
                            connection = data
                            code.stringValue = ""
                            code.isHidden = true
                        }
                    }
                case 88:  // X
                    decoder.reset()
                    DispatchQueue.main.sync { if generation == id { idle() } }
                case 69:  // E
                    error = String(decoding: data, as: UTF8.self)
                    failed = true
                    return
                case 65:
                    failed = !decoder.configure(data)
                    return
                case 75, 68: picture = decoder.video(data, key: kind == 75)
                case 74: picture = decoder.jpeg(data)
                default:
                    failed = true
                    return
                }
                if let picture {
                    // Bound decoded frames to one even while resizing or panning.
                    DispatchQueue.main.sync { if generation == id { frame(picture) } }
                } else if kind == 75 || kind == 74 {
                    error = "The picture couldn’t be decoded. Try another window or display."
                    failed = true
                }
            }
        }
        decoder.reset()
        DispatchQueue.main.sync {
            guard generation == id && !stopping else { return }
            stopChild()
            idle(error)
        }
    }

    private func stopChild() {
        watch()
        try? pipe?.fileHandleForWriting.close()
        pipe = nil
        service = nil
    }
    func windowWillClose(_ notification: Notification) { NSApp.terminate(nil) }
    func applicationWillTerminate(_ notification: Notification) {
        stopping = true
        generation += 1
        stopChild()
    }
}

signal(SIGPIPE, SIG_IGN)
let app = NSApplication.shared
let viewer = Viewer()
app.setActivationPolicy(.regular)
app.delegate = viewer
app.run()
