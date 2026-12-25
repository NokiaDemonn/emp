#import <AppKit/AppKit.h>
#import <QuartzCore/CALayer.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#import <WebKit/WebKit.h>
#import <objc/runtime.h>

// The main WKWebView owns one disposable viewer. Do not share its configuration,
// cookies, user scripts, message handlers, file permissions or custom protocols.
static char previewKey;
static NSString *const scheme = @"emp-preview";
typedef void (^StatusBlock)(const char *);

static BOOL webURL(NSURL *url) {
    NSString *s = url.scheme.lowercaseString;
    return ([s isEqual:@"https"] || [s isEqual:@"http"]) && url.host.length && !url.user && !url.password;
}

// Keep filesystem policy in the bundled empd. No service restart, TCP listener,
// general directory grant or IPC from a page is needed to preview a local build.
static NSData *readFile(NSString *path, NSString *asset, BOOL contents) {
    NSTask *task = [NSTask new];
    NSURL *folder = NSBundle.mainBundle.executableURL.URLByDeletingLastPathComponent;
    task.executableURL = [folder URLByAppendingPathComponent:@"empd"];
    NSMutableArray *args = [NSMutableArray arrayWithObject:@"preview-file"];
    if (contents) [args addObject:@"--contents"];
    if (asset) [args addObjectsFromArray:@[@"--asset", asset]];
    [args addObjectsFromArray:@[@"--", path]];
    task.arguments = args;
    NSPipe *pipe = [NSPipe pipe];
    task.standardOutput = pipe;
    task.standardError = task.standardInput = NSFileHandle.fileHandleWithNullDevice;
    if (![task launchAndReturnError:nil]) return nil;
    NSData *data = [pipe.fileHandleForReading readDataToEndOfFileAndReturnError:nil];
    [task waitUntilExit];
    return task.terminationStatus == 0 ? data : nil;
}

static NSString *mimeType(NSString *ext) {
    if ([@[@"txt", @"md", @"csv", @"tsv", @"json"] containsObject:ext]) return @"text/plain";
    if ([@[@"js", @"mjs"] containsObject:ext]) return @"text/javascript";
    if ([ext isEqual:@"css"]) return @"text/css";
    if ([ext isEqual:@"wasm"]) return @"application/wasm";
    return [UTType typeWithFilenameExtension:ext].preferredMIMEType ?: @"application/octet-stream";
}

@interface EMPPreviewFiles : NSObject <WKURLSchemeHandler>
@property(nonatomic, copy) NSString *path;
@property(nonatomic, strong) NSURL *entry;
@property(nonatomic, strong) NSOperationQueue *queue;
@property(nonatomic, strong) NSMutableSet *pending;
@end

@implementation EMPPreviewFiles
- (instancetype)init {
    if ((self = [super init])) {
        _queue = [NSOperationQueue new];
        _queue.maxConcurrentOperationCount = 4;
        _queue.qualityOfService = NSQualityOfServiceUserInitiated;
        _pending = [NSMutableSet set];
    }
    return self;
}

- (void)webView:(WKWebView *)view startURLSchemeTask:(id<WKURLSchemeTask>)task {
    NSURLRequest *request = task.request;
    NSURL *url = request.URL;
    NSString *path = self.path;
    NSURL *owner = request.mainDocumentURL;
    if (!path || ![url.host isEqual:self.entry.host] ||
        (owner && ![owner.host isEqual:self.entry.host]) ||
        ![request.HTTPMethod isEqual:@"GET"] || ![url.path hasPrefix:@"/"] ||
        self.pending.count >= 96) {
        [task didFailWithError:[NSError errorWithDomain:NSURLErrorDomain code:NSURLErrorNoPermissionsToReadFile userInfo:nil]];
        return;
    }
    NSString *asset = [url.path isEqual:self.entry.path] ? nil : [url.path substringFromIndex:1];
    [self.pending addObject:task];
    [self.queue addOperationWithBlock:^{
        NSData *body = readFile(path, asset, YES);
        dispatch_async(dispatch_get_main_queue(), ^{
            // WebKit forbids any callbacks after stopURLSchemeTask.
            if (![self.pending containsObject:task]) return;
            [self.pending removeObject:task];
            if (!body) {
                [task didFailWithError:[NSError errorWithDomain:NSURLErrorDomain code:NSURLErrorFileDoesNotExist userInfo:nil]];
                return;
            }
            NSString *type = mimeType(url.pathExtension.lowercaseString);
            NSURLResponse *response = [[NSURLResponse alloc] initWithURL:url MIMEType:type
                expectedContentLength:body.length textEncodingName:[type hasPrefix:@"text/"] ? @"utf-8" : nil];
            [task didReceiveResponse:response];
            [task didReceiveData:body];
            [task didFinish];
        });
    }];
}

- (void)webView:(WKWebView *)view stopURLSchemeTask:(id<WKURLSchemeTask>)task {
    [self.pending removeObject:task];
}
@end

@interface EMPPreview : NSObject <WKNavigationDelegate, WKUIDelegate>
@property(nonatomic) uint32_t key;
@property(nonatomic) BOOL ready;
@property(nonatomic, weak) WKWebView *parent;
@property(nonatomic, strong) WKWebView *view;
@property(nonatomic, strong) NSView *container;
@property(nonatomic, strong) EMPPreviewFiles *files;
@property(nonatomic, copy) StatusBlock report;
@property(nonatomic, strong) NSTimer *deadline;
@property(nonatomic, strong) NSURL *local;
@end

@implementation EMPPreview
- (void)update:(BOOL)loading error:(NSString *)error {
    if (!self.report) return;
    self.ready = !loading && !error;
    [self.deadline invalidate];
    if (loading) {
        __weak EMPPreview *weakSelf = self;
        self.deadline = [NSTimer scheduledTimerWithTimeInterval:30 repeats:NO block:^(NSTimer * __unused timer) {
            EMPPreview *viewer = weakSelf;
            [viewer.view stopLoading];
            [viewer update:NO error:@"The page took too long to respond. Check the address or try opening it externally."];
        }];
    }
    WKWebView *view = self.view;
    NSMutableDictionary *state = [@{@"loading": @(loading), @"back": @(view.canGoBack),
                                     @"forward": @(view.canGoForward)} mutableCopy];
    if (webURL(view.URL)) state[@"url"] = view.URL.absoluteString;
    if (view.title.length && !loading) state[@"title"] = view.title;
    if (error) state[@"error"] = error;
    NSData *json = [NSJSONSerialization dataWithJSONObject:state options:0 error:nil];
    NSString *status = [[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding];
    if (status) self.report(status.UTF8String);
}

// Titles can arrive after didFinish. Single-page apps may also replace their URL
// and history without firing another navigation delegate callback.
- (void)observeValueForKeyPath:(NSString *)path ofObject:(id)object change:(NSDictionary *)change context:(void *)context {
    if (context != &previewKey) {
        [super observeValueForKeyPath:path ofObject:object change:change context:context];
    } else if (self.ready && !self.view.loading) {
        [self update:NO error:nil];
    }
}

- (void)openFile:(NSString *)path {
    __weak EMPPreview *weakSelf = self;
    [self.files.queue addOperationWithBlock:^{
        NSData *data = readFile(path, nil, NO);
        id file = data ? [NSJSONSerialization JSONObjectWithData:data options:NSJSONReadingFragmentsAllowed error:nil] : nil;
        dispatch_async(dispatch_get_main_queue(), ^{
            EMPPreview *viewer = weakSelf;
            if (!viewer || !viewer.report) return;
            if (![file isKindOfClass:NSString.class] || ![file hasPrefix:@"/"]) {
                [viewer update:NO error:@"The file may have moved, be too large, or be unavailable for preview."];
                return;
            }
            NSURL *url = [NSURL fileURLWithPath:file];
            NSString *ext = url.pathExtension.lowercaseString;
            if ([@[@"html", @"htm", @"txt", @"md", @"csv", @"tsv", @"json", @"svg"] containsObject:ext]) {
                // Give each local page its own origin. Use a synthetic name so relative URLs
                // work without exposing a home directory in the URL, history or referrer.
                viewer.files.path = file;
                NSString *entry = [NSString stringWithFormat:@"%@://%@/index.%@", scheme, NSUUID.UUID.UUIDString.lowercaseString, ext];
                viewer.files.entry = [NSURL URLWithString:entry];
                viewer.local = viewer.files.entry;
                [viewer.view loadRequest:[NSURLRequest requestWithURL:viewer.local]];
            } else {
                // WebKit handles PDFs and media seeking. It may read only the selected file.
                viewer.local = url;
                [viewer.view loadFileURL:url allowingReadAccessToURL:url];
            }
        });
    }];
}

- (void)webView:(WKWebView *)view decidePolicyForNavigationAction:(WKNavigationAction *)action
 decisionHandler:(void (^)(WKNavigationActionPolicy))decide {
    NSURL *url = action.request.URL;
    BOOL web = webURL(url);
    BOOL local = self.local && [url.scheme isEqual:self.local.scheme] &&
        [url.path isEqual:self.local.path] && (url.isFileURL || [url.host isEqual:self.local.host]) &&
        (!webURL(view.URL) || action.navigationType == WKNavigationTypeBackForward);
    if (!action.targetFrame) {
        decide(WKNavigationActionPolicyCancel);
        if (web && action.navigationType == WKNavigationTypeLinkActivated) [view loadRequest:action.request];
        return;
    }
    BOOL embedded = !action.targetFrame.isMainFrame &&
        [@[@"about", @"data", @"blob"] containsObject:url.scheme.lowercaseString];
    BOOL allowed = (web || local || embedded) && !action.shouldPerformDownload;
    decide(allowed ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
    if (!allowed && action.targetFrame.isMainFrame && !view.URL)
        [self update:NO error:@"This link can’t be opened in Preview."];
}

- (void)webView:(WKWebView *)view decidePolicyForNavigationResponse:(WKNavigationResponse *)response
 decisionHandler:(void (^)(WKNavigationResponsePolicy))decide {
    if (response.canShowMIMEType) {
        decide(WKNavigationResponsePolicyAllow);
    } else {
        decide(WKNavigationResponsePolicyCancel);
        if (response.isForMainFrame) [self update:NO error:@"Open this item externally to view or download it."];
    }
}

- (void)webView:(WKWebView *)view didStartProvisionalNavigation:(WKNavigation *)navigation {
    [self update:YES error:nil];
}
- (void)webView:(WKWebView *)view didCommitNavigation:(WKNavigation *)navigation {
    [self update:YES error:nil];
}
- (void)webView:(WKWebView *)view didFinishNavigation:(WKNavigation *)navigation {
    [self update:NO error:nil];
}
- (void)webView:(WKWebView *)view didFailNavigation:(WKNavigation *)navigation withError:(NSError *)error {
    // Standalone audio and video report WebKitErrorPlugInWillHandleLoad even
    // after WebKit has successfully handed the document to its media player.
    if ([error.domain isEqual:@"WebKitErrorDomain"] && error.code == 204) {
        [view pauseAllMediaPlaybackWithCompletionHandler:nil];
        [self update:NO error:nil];
    } else if (error.code != NSURLErrorCancelled) {
        [self update:NO error:error.localizedDescription];
    }
}
- (void)webView:(WKWebView *)view didFailProvisionalNavigation:(WKNavigation *)navigation withError:(NSError *)error {
    [self webView:view didFailNavigation:navigation withError:error];
}
- (void)webViewWebContentProcessDidTerminate:(WKWebView *)view {
    [self update:NO error:@"The page stopped responding. Reload to continue."];
}
- (void)webView:(WKWebView *)view requestMediaCapturePermissionForOrigin:(WKSecurityOrigin *)origin
 initiatedByFrame:(WKFrameInfo *)frame type:(WKMediaCaptureType)type decisionHandler:(void (^)(WKPermissionDecision))decide {
    decide(WKPermissionDecisionDeny);
}

// The host rectangle is measured in the workspace's CSS pixels. Preserve a phone
// width when there is space and scale down wider layouts without clipping them.
- (BOOL)place:(NSDictionary *)bounds {
    WKWebView *parent = self.parent;
    WKWebView *view = self.view;
    NSView *container = self.container;
    if (![bounds isKindOfClass:NSDictionary.class] || !parent.superview) return NO;
    for (NSString *k in @[@"x", @"y", @"width", @"height", @"hostWidth", @"hostHeight"]) {
        if (![bounds[k] isKindOfClass:NSNumber.class]) return NO;
    }
    double w = [bounds[@"hostWidth"] doubleValue], h = [bounds[@"hostHeight"] doubleValue];
    if (w < 1 || h < 1 || w > 100000 || h > 100000) return NO;
    double sx = NSWidth(parent.bounds) / w, sy = NSHeight(parent.bounds) / h;
    double x = [bounds[@"x"] doubleValue], y = [bounds[@"y"] doubleValue];
    double width = [bounds[@"width"] doubleValue], height = [bounds[@"height"] doubleValue];
    if (width < 2 || height < 2 || x < -1 || y < -1 || x + width > w + 1 || y + height > h + 1) return NO;
    double viewport = [bounds[@"viewport"] isKindOfClass:NSNumber.class] ? [bounds[@"viewport"] doubleValue] : 0;
    if (viewport != 1440 && viewport != 390) viewport = 0;
    double shown = viewport > 0 ? MIN(viewport, width) : width;
    NSRect rect = NSMakeRect((x + (width - shown) / 2) * sx,
        (parent.isFlipped ? y : h - y - height) * sy, shown * sx, height * sy);
    container.frame = [parent convertRect:rect toView:parent.superview];
    double scale = sx * (viewport > 0 ? shown / viewport : 1);
    if (scale <= 0) return NO;
    // Resize the browser at its real CSS width and scale the enclosing view.
    // WebKit pageZoom would inflate small fonts and change line breaks.
    NSRect content = NSMakeRect(0, 0, round(NSWidth(rect) / scale), round(NSHeight(rect) / scale));
    // CSS cannot clip a sibling native view. Match the reserved screen's
    // rounded corners in the unscaled coordinate system of the backing layer.
    double radius = [bounds[@"radius"] isKindOfClass:NSNumber.class] ? [bounds[@"radius"] doubleValue] : 0;
    container.layer.cornerRadius = viewport ? MIN(64, MAX(0, radius * sx / scale)) : 0;
    container.layer.masksToBounds = YES;
    container.bounds = content;
    view.frame = content;
    return YES;
}

- (void)dispose {
    self.report = nil;
    [self.deadline invalidate];
    for (NSString *key in @[@"title", @"URL", @"canGoBack", @"canGoForward"])
        [self.view removeObserver:self forKeyPath:key context:&previewKey];
    self.view.navigationDelegate = nil;
    self.view.UIDelegate = nil;
    [self.view stopLoading];
    [self.files.queue cancelAllOperations];
    [self.files.pending removeAllObjects];
    [self.view removeFromSuperview];
    [self.container removeFromSuperview];
}
@end

void emp_preview_start(void *parentPtr, uint32_t key, const char *source, bool file, StatusBlock report) {
    WKWebView *parent = (__bridge WKWebView *)parentPtr;
    EMPPreview *old = objc_getAssociatedObject(parent, &previewKey);
    [old dispose];
    EMPPreview *viewer = [EMPPreview new];
    viewer.parent = parent;
    viewer.key = key;
    viewer.report = report;
    objc_setAssociatedObject(parent, &previewKey, viewer, OBJC_ASSOCIATION_RETAIN_NONATOMIC);

    WKWebViewConfiguration *config = [WKWebViewConfiguration new];
    config.websiteDataStore = WKWebsiteDataStore.nonPersistentDataStore;
    config.preferences.javaScriptCanOpenWindowsAutomatically = NO;
    config.mediaTypesRequiringUserActionForPlayback = WKAudiovisualMediaTypeAll;
    if (file) {
        viewer.files = [EMPPreviewFiles new];
        [config setURLSchemeHandler:viewer.files forURLScheme:scheme];
    }
    WKWebView *view = [[WKWebView alloc] initWithFrame:NSMakeRect(0, 0, 400, 500) configuration:config];
    viewer.view = view;
    NSView *container = [[NSView alloc] initWithFrame:view.frame];
    container.autoresizesSubviews = NO;
    container.wantsLayer = YES;
    container.clipsToBounds = YES;
    container.hidden = YES;
    viewer.container = container;
    [container addSubview:view];
    view.navigationDelegate = viewer;
    view.UIDelegate = viewer;
    for (NSString *property in @[@"title", @"URL", @"canGoBack", @"canGoForward"])
        [view addObserver:viewer forKeyPath:property options:0 context:&previewKey];
    [parent.superview addSubview:container positioned:NSWindowAbove relativeTo:parent];
    NSString *address = [NSString stringWithUTF8String:source];
    [viewer update:YES error:nil];
    if (file) {
        [viewer openFile:address];
    } else {
        NSURL *url = [NSURL URLWithString:address];
        if (webURL(url)) [view loadRequest:[NSURLRequest requestWithURL:url]];
        else [viewer update:NO error:@"Invalid web address."];
    }
}

void emp_preview_control(void *parentPtr, uint32_t key, const char *action, const char *bounds) {
    WKWebView *parent = (__bridge WKWebView *)parentPtr;
    EMPPreview *viewer = objc_getAssociatedObject(parent, &previewKey);
    if (!viewer || (key && viewer.key != key)) return;
    WKWebView *view = viewer.view;
    if (!strcmp(action, "close")) {
        [viewer dispose];
        objc_setAssociatedObject(parent, &previewKey, nil, OBJC_ASSOCIATION_ASSIGN);
    } else if (!strcmp(action, "hide")) viewer.container.hidden = YES;
    else if (!strcmp(action, "place")) {
        NSData *data = [NSData dataWithBytes:bounds length:strlen(bounds)];
        viewer.container.hidden = ![viewer place:[NSJSONSerialization JSONObjectWithData:data options:0 error:nil]];
    } else if (!strcmp(action, "reload")) [view reloadFromOrigin];
    else if (!strcmp(action, "back") && view.canGoBack) [view goBack];
    else if (!strcmp(action, "forward") && view.canGoForward) [view goForward];
}

void emp_preview_pick(void *parentPtr, StatusBlock completion) {
    WKWebView *parent = (__bridge WKWebView *)parentPtr;
    NSOpenPanel *panel = [NSOpenPanel openPanel];
    panel.prompt = @"Preview";
    panel.allowsMultipleSelection = NO;
    panel.canChooseDirectories = NO;
    NSMutableArray *types = [NSMutableArray array];
    NSString *extensions = @"html htm pdf png jpg jpeg webp avif heic bmp tif tiff gif ico svg mp4 mov m4v webm mp3 wav m4a aiff flac ogg txt md csv tsv json";
    for (NSString *ext in [extensions componentsSeparatedByString:@" "]) {
        UTType *type = [UTType typeWithFilenameExtension:ext];
        if (type) [types addObject:type];
    }
    panel.allowedContentTypes = types;
    [panel beginSheetModalForWindow:parent.window completionHandler:^(NSModalResponse result) {
        completion(result == NSModalResponseOK ? panel.URL.path.UTF8String : NULL);
    }];
}

void emp_preview_capture(void *parentPtr, uint32_t key, void (^completion)(const unsigned char *, size_t)) {
    WKWebView *parent = (__bridge WKWebView *)parentPtr;
    EMPPreview *viewer = objc_getAssociatedObject(parent, &previewKey);
    WKWebView *view = viewer.view;
    if (!view || viewer.key != key || viewer.container.hidden || view.loading) {
        completion(NULL, 0);
        return;
    }
    WKSnapshotConfiguration *config = [WKSnapshotConfiguration new];
    const CGFloat density = MAX(1, view.window.backingScaleFactor);
    const CGFloat maxWidth = sqrt(4000000 * NSWidth(view.bounds) / MAX(1, NSHeight(view.bounds))) / density;
    config.snapshotWidth = @(MIN(maxWidth, NSWidth(view.bounds)));
    [view takeSnapshotWithConfiguration:config completionHandler:^(NSImage *image, NSError *error) {
        if (error || !image || !viewer.report) { completion(NULL, 0); return; }
        NSBitmapImageRep *rep = [NSBitmapImageRep imageRepWithData:image.TIFFRepresentation];
        NSData *png = [rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
        completion(png.bytes, png.length);
    }];
}
