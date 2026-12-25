// From the repo root, on macOS. Exercises the real lifetime and menu bar actions
// without authorizing speech, opening the microphone or changing app focus.
// xcrun clang -fobjc-arc -fblocks -framework AppKit -framework AVFoundation -framework AVFAudio -framework Speech scripts/check-background-dictation.m -o /tmp/emp-check-background
// /tmp/emp-check-background
#import "../apps/desktop/src-tauri/src/dictation.m"
#include <assert.h>

@interface TestEngine : NSObject
@end
@implementation TestEngine
- (id)inputNode { return nil; }
- (void)prepare {}
- (BOOL)startAndReturnError:(NSError **)error { return YES; }
- (void)stop {}
@end

@interface TestDictation : EMPDictation
@end
@implementation TestDictation
- (void)authorize {} // Simulate the delay between the initial click and audio startup.
- (void)listen {
    self.engine = (AVAudioEngine *)[TestEngine new];
    [self startMicrophone:nil tap:^(AVAudioPCMBuffer * __unused buffer, AVAudioTime * __unused when) {}];
}
@end

static TestDictation *begin(NSWindow *window) {
    assert(!active);
    TestDictation *session = [TestDictation new];
    active = session;
    session.report = ^(const char *kind, const char *text) {
        assert(strcmp(kind, "error") != 0);
        if (strcmp(kind, "final") == 0) assert(strcmp(text, "Before and after") == 0);
    };
    [session beginInWindow:window];
    return session;
}

static void switchAway(NSWindow *window) {
    [NSNotificationCenter.defaultCenter postNotificationName:NSApplicationDidResignActiveNotification object:NSApp];
    [NSNotificationCenter.defaultCenter postNotificationName:NSWindowWillMiniaturizeNotification object:window];
}

int main(void) {
    @autoreleasepool {
        [NSApplication sharedApplication];
        [NSApp setActivationPolicy:NSApplicationActivationPolicyProhibited];
        NSWindow *window = [NSWindow new];
        NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
        TestDictation *session = begin(window);
        switchAway(window);
        assert(active == session);
        [session listen];
        [session update:@"Before"];
        switchAway(window);
        [center postNotificationName:NSWindowWillCloseNotification object:[NSWindow new]];
        assert(session.tapped && !session.finishing && session.idleTimer.valid && session.activity);
        [session update:@"Before and after"];
        NSStatusBarButton *button = session.microphoneItem.button;
        assert(button && button.target == session && button.image);
        [button performClick:nil];
        assert(session.finishing && !session.tapped && !session.microphoneItem && !session.activity && !session.idleTimer.valid);
        [session complete];
        assert(!active);

        session = begin(window);
        [center postNotificationName:NSWindowWillCloseNotification object:window];
        assert(!active); // Closed before startup.
        for (NSNotificationName name in @[NSWorkspaceWillSleepNotification, NSWorkspaceSessionDidResignActiveNotification]) {
            session = begin(window);
            [session listen];
            [NSWorkspace.sharedWorkspace.notificationCenter postNotificationName:name object:NSWorkspace.sharedWorkspace];
            assert(session.finishing && !session.tapped && !session.microphoneItem);
            [session end:"cancelled" text:nil];
        }
        session = begin(window);
        [session listen];
        [center postNotificationName:NSWindowWillCloseNotification object:window];
        assert(session.finishing && !session.tapped && !session.microphoneItem);
        [session end:"cancelled" text:nil];
        puts("Passed background dictation, menu bar finish, close, sleep and user switch.");
    }
}
