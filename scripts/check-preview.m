// Run from the repo root on macOS. No service, network, account or saved chats.
// cargo build -p empd
// xcrun --sdk macosx clang -fobjc-arc -fblocks -mmacosx-version-min=13 -framework AppKit -framework WebKit -framework UniformTypeIdentifiers scripts/check-preview.m -o target/debug/check-preview
// target/debug/check-preview
#import "../apps/desktop/src-tauri/src/preview.m"
#include <assert.h>

static void waitFor(BOOL (^done)(void)) {
    NSDate *end = [NSDate dateWithTimeIntervalSinceNow:15];
    while (!done()) {
        assert(end.timeIntervalSinceNow > 0);
        NSEvent *event = [NSApp nextEventMatchingMask:NSEventMaskAny
            untilDate:[NSDate dateWithTimeIntervalSinceNow:0.02] inMode:NSDefaultRunLoopMode dequeue:YES];
        if (event) [NSApp sendEvent:event];
        [NSApp updateWindows];
    }
}

static id evaluate(WKWebView *view, NSString *script) {
    __block BOOL finished = NO;
    __block id value;
    [view evaluateJavaScript:script completionHandler:^(id result, NSError *error) {
        assert(!error);
        value = result;
        finished = YES;
    }];
    waitFor(^BOOL{ return finished; });
    return value;
}

static void place(void *parent, int width) {
    NSString *bounds = [NSString stringWithFormat:
        @"{\"x\":620,\"y\":80,\"width\":600,\"height\":600,\"hostWidth\":1280,\"hostHeight\":820,\"viewport\":%d}", width];
    emp_preview_control(parent, 7, "place", bounds.UTF8String);
}

static void check(NSString *folder) {
    NSString *entry = [folder stringByAppendingPathComponent:@"home page.html"];
    NSString *style = [folder stringByAppendingPathComponent:@"styles.css"];
    NSString *html = @"<!doctype html><title>Fixture</title><link rel=stylesheet href='styles.css'>"
                      "<button>Hello</button><script>document.title = 'Interactive'</script>";
    assert([html writeToFile:entry atomically:YES encoding:NSUTF8StringEncoding error:nil]);
    assert([@"button {font-size:13px}" writeToFile:style atomically:YES encoding:NSUTF8StringEncoding error:nil]);

    NSWindow *window = [[NSWindow alloc] initWithContentRect:NSMakeRect(-10000, -10000, 1280, 820)
        styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:NO];
    window.alphaValue = 0;
    window.ignoresMouseEvents = YES;
    WKWebView *host = [[WKWebView alloc] initWithFrame:window.contentView.bounds configuration:[WKWebViewConfiguration new]];
    [window.contentView addSubview:host];
    [window orderBack:nil];
    void *parent = (__bridge void *)host;
    __block NSUInteger loads = 0;
    emp_preview_start(parent, 7, entry.UTF8String, true, ^(const char *json) {
        assert(!strstr(json, "\"error\""));
        if (strstr(json, "\"loading\":false")) loads++;
    });
    place(parent, 0);
    waitFor(^BOOL{ return loads > 0; });
    EMPPreview *viewer = objc_getAssociatedObject(host, &previewKey);
    WKWebView *view = viewer.view;
    assert(!view.configuration.websiteDataStore.isPersistent);
    assert([evaluate(view, @"document.title") isEqual:@"Interactive"]);
    assert([evaluate(view, @"typeof window.__TAURI_INTERNALS__") isEqual:@"undefined"]);
    assert([evaluate(view, @"typeof window.webkit?.messageHandlers?.ipc") isEqual:@"undefined"]);
    assert([evaluate(view, @"innerWidth") intValue] == 600);
    place(parent, 390);
    waitFor(^BOOL{ return [evaluate(view, @"innerWidth") intValue] == 390; });
    place(parent, 1440);
    waitFor(^BOOL{ return [evaluate(view, @"innerWidth") intValue] == 1440; });
    assert([evaluate(view, @"getComputedStyle(document.querySelector('button')).fontSize") isEqual:@"13px"]);
    assert(fabs(NSWidth([view convertRect:view.bounds toView:nil]) - 600) < .01);

    // The shaped presets must use real layout sizes even when scaled into
    // a narrow panel. Switching back to fit clears the native corner mask.
    emp_preview_control(parent, 7, "place",
        "{\"x\":800,\"y\":80,\"width\":292.5,\"height\":633,\"hostWidth\":1280,\"hostHeight\":820,\"viewport\":390,\"radius\":24}");
    waitFor(^BOOL{ return [evaluate(view, @"innerWidth") intValue] == 390; });
    assert([evaluate(view, @"innerHeight") intValue] == 844);
    assert(fabs(viewer.container.layer.cornerRadius - 32) < .01);
    assert(viewer.container.layer.masksToBounds);
    emp_preview_control(parent, 7, "place",
        "{\"x\":620,\"y\":80,\"width\":600,\"height\":375,\"hostWidth\":1280,\"hostHeight\":820,\"viewport\":1440,\"radius\":5}");
    waitFor(^BOOL{ return [evaluate(view, @"innerWidth") intValue] == 1440; });
    assert([evaluate(view, @"innerHeight") intValue] == 900);
    assert(fabs(viewer.container.layer.cornerRadius - 12) < .01);
    place(parent, 0);
    waitFor(^BOOL{ return [evaluate(view, @"innerWidth") intValue] == 600; });
    assert(viewer.container.layer.cornerRadius == 0);

    __block BOOL captured = NO;
    emp_preview_capture(parent, 7, ^(const unsigned char *data, size_t length) {
        assert(length > 8 && !memcmp(data, "\x89PNG\r\n\x1a\n", 8));
        captured = YES;
    });
    waitFor(^BOOL{ return captured; });
    NSUInteger before = loads;
    assert([@"button {font-size:16px}" writeToFile:style atomically:YES encoding:NSUTF8StringEncoding error:nil]);
    emp_preview_control(parent, 7, "reload", "null");
    waitFor(^BOOL{ return loads > before && !view.loading; });
    assert([evaluate(view, @"getComputedStyle(document.querySelector('button')).fontSize") isEqual:@"16px"]);

    emp_preview_control(parent, 7, "hide", "null");
    assert(viewer.container.hidden);
    emp_preview_control(parent, 6, "close", "null");
    assert(objc_getAssociatedObject(host, &previewKey) == viewer);
    emp_preview_control(parent, 7, "close", "null");
    assert(!objc_getAssociatedObject(host, &previewKey) && !view.window);
    [window orderOut:nil];
}

int main(void) {
    @autoreleasepool {
        [NSApplication sharedApplication];
        [NSApp setActivationPolicy:NSApplicationActivationPolicyAccessory];
        [NSApp finishLaunching];
        NSString *path = [NSTemporaryDirectory() stringByAppendingPathComponent:NSUUID.UUID.UUIDString];
        assert([NSFileManager.defaultManager createDirectoryAtPath:path withIntermediateDirectories:NO attributes:nil error:nil]);
        check(path);
        assert([NSFileManager.defaultManager removeItemAtPath:path error:nil]);
        puts("Preview: OK");
    }
    return 0;
}
