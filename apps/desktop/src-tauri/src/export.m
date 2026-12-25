// WKWebView can cancel blob downloads. Only the native save panel chooses a path.
#import <AppKit/AppKit.h>

static int saveFile(NSString *name, NSData *data) {
    NSSavePanel *panel = [NSSavePanel savePanel];
    panel.title = @"Export from EMP";
    panel.canCreateDirectories = YES;
    panel.nameFieldStringValue = name;
    if ([panel runModal] != NSModalResponseOK) return 0;
    return [data writeToURL:panel.URL options:NSDataWritingAtomic error:nil] ? 1 : -1;
}

int emp_save_file(const char *encodedName, const unsigned char *bytes, size_t length) {
    @autoreleasepool {
        NSString *name = [[NSString stringWithUTF8String:encodedName] stringByRemovingPercentEncoding];
        if (!name.length || ![name.lastPathComponent isEqualToString:name] ||
            [name containsString:@":"] || [name hasPrefix:@"."] ||
            [name rangeOfCharacterFromSet:[NSCharacterSet controlCharacterSet]].location != NSNotFound ||
            ![@[@"json", @"png", @"md", @"css", @"patch"] containsObject:name.pathExtension]) return -1;
        NSData *data = [NSData dataWithBytes:bytes length:length];
        if ([NSThread isMainThread]) return saveFile(name, data);
        __block int result = -1;
        dispatch_sync(dispatch_get_main_queue(), ^{ result = saveFile(name, data); });
        return result;
    }
}
