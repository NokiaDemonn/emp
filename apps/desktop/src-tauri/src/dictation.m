// One microphone owner per app. Only the audio tap runs off the main queue.
// Audio flows straight to the on-device recognizer. Only text crosses the bridge.
#import <AppKit/AppKit.h>
#import <AVFoundation/AVFoundation.h>
#import <Speech/Speech.h>
#include <stdbool.h>
#ifdef EMP_SPEECH_ANALYZER
#import "ContinuousSpeech-Swift.h"
#endif

typedef void (^EMPReport)(const char *kind, const char *text);

@interface EMPDictation : NSObject
@property(nonatomic) uint32_t session;
@property(nonatomic, copy) EMPReport report;
@property(nonatomic, strong) SFSpeechRecognizer *recognizer;
// A legacy recognition task may finish between phrases. The same tap feeds its successor.
@property(atomic, strong) SFSpeechAudioBufferRecognitionRequest *request;
@property(nonatomic, copy) NSString *committed;
@property(nonatomic) NSTimeInterval lastWordEnd;
@property(nonatomic) NSTimeInterval requestStart;
@property(nonatomic, copy) void (^stopStream)(BOOL cancel);
@property(nonatomic, strong) NSTimer *idleTimer;
@property(nonatomic, strong) NSStatusItem *microphoneItem;
@property(nonatomic, strong) id<NSObject> activity;
@property(nonatomic, strong) SFSpeechRecognitionTask *task;
@property(nonatomic, strong) AVAudioEngine *engine;
@property(nonatomic, copy) NSString *transcript;
@property(nonatomic) BOOL tapped;
@property(nonatomic) BOOL finishing;
@end

static EMPDictation *active;

static NSArray<NSString *> *vocabulary(void) {
    return @[@"EMP", @"Suki", @"Codex", @"Hermes", @"Blender"];
}

@implementation EMPDictation
- (void)stopAudio {
    if (_tapped) {
        [_engine stop];
        [_engine.inputNode removeTapOnBus:0];
        _tapped = NO;
    }
    _engine = nil;
    if (_microphoneItem) {
        [NSStatusBar.systemStatusBar removeStatusItem:_microphoneItem];
        _microphoneItem = nil;
    }
    if (_activity) {
        [NSProcessInfo.processInfo endActivity:_activity];
        _activity = nil;
    }
}

- (void)end:(const char *)kind text:(NSString *)text {
    if (active != self) return;
    EMPReport report = _report;
    [NSNotificationCenter.defaultCenter removeObserver:self];
    [NSWorkspace.sharedWorkspace.notificationCenter removeObserver:self];
    [self stopAudio];
    [_idleTimer invalidate];
    if (_stopStream) _stopStream(YES);
    _stopStream = nil;
    self.request = nil;
    [_task cancel];
    _task = nil;
    report(kind, text.UTF8String ?: "");
    active = nil;
}

- (void)update:(NSString *)text {
    if (active != self || !text.length || [text isEqualToString:_transcript]) return;
    _transcript = text;
    _idleTimer.fireDate = [NSDate dateWithTimeIntervalSinceNow:120];
    _report("partial", text.UTF8String);
}

- (void)complete {
    if (_transcript.length) [self end:"final" text:_transcript];
    else [self end:"error" text:@"No speech detected. Check the input device and try again."];
}

- (void)finish {
    if (_finishing || active != self) return;
    if (!_tapped) {
        [self end:"cancelled" text:nil];
        return;
    }
    _finishing = YES;
    [self stopAudio];
    [_idleTimer invalidate];
    _report("finishing", "");
    if (_stopStream) _stopStream(NO);
    else [self.request endAudio];
    // Some device changes leave the recognizer waiting forever for a last buffer.
    __weak EMPDictation *weakSelf = self;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 4 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
        [weakSelf complete];
    });
}

- (void)finishFrom:(id)sender {
    [self finish];
}

- (void)startMicrophone:(AVAudioFormat *)format tap:(AVAudioNodeTapBlock)tap {
    if (active != self) return;
    @try {
        [_engine.inputNode installTapOnBus:0 bufferSize:1024 format:format block:tap];
        _tapped = YES;
        [_engine prepare];
        if (![_engine startAndReturnError:NULL]) {
            [self end:"error" text:@"Couldn't start the microphone. Check Sound → Input and try again."];
            return;
        }
    } @catch (NSException *exception) {
        [self end:"error" text:@"The microphone is unavailable. Check Sound → Input and try again."];
        return;
    }
    // Keep the audio stream responsive while EMP is hidden, without preventing sleep.
    _activity = [NSProcessInfo.processInfo beginActivityWithOptions:NSActivityUserInitiatedAllowingIdleSystemSleep
        reason:@"Dictating an EMP message"];
    _microphoneItem = [NSStatusBar.systemStatusBar statusItemWithLength:NSVariableStatusItemLength];
    NSStatusBarButton *button = _microphoneItem.button;
    button.title = @"EMP";
    button.image = [NSImage imageWithSystemSymbolName:@"mic.fill" accessibilityDescription:nil];
    button.imagePosition = NSImageLeading;
    button.toolTip = @"Finish EMP dictation";
    button.accessibilityLabel = button.toolTip;
    button.target = self;
    button.action = @selector(finishFrom:);
    _report("listening", "");
    // Stop an abandoned microphone, without cutting off a long recording.
    __weak EMPDictation *weakSelf = self;
    _idleTimer = [NSTimer scheduledTimerWithTimeInterval:120 repeats:NO block:^(NSTimer * __unused timer) {
        [weakSelf finish];
    }];
}

- (void)startRequest {
    SFSpeechAudioBufferRecognitionRequest *request = [SFSpeechAudioBufferRecognitionRequest new];
    request.requiresOnDeviceRecognition = YES;
    request.shouldReportPartialResults = YES;
    request.taskHint = SFSpeechRecognitionTaskHintDictation;
    request.addsPunctuation = YES;
    request.contextualStrings = vocabulary();
    _committed = _transcript;
    _lastWordEnd = 0;
    _requestStart = NSProcessInfo.processInfo.systemUptime;
    self.request = request;
    __weak EMPDictation *weakSelf = self;
    __weak SFSpeechAudioBufferRecognitionRequest *token = request;
    _task = [_recognizer recognitionTaskWithRequest:request resultHandler:^(SFSpeechRecognitionResult *result, NSError *error) {
        dispatch_async(dispatch_get_main_queue(), ^{
            EMPDictation *session = weakSelf;
            if (!session || active != session || session.request != token) return;
            [session recognize:result error:error];
        });
    }];
}

- (void)recognize:(SFSpeechRecognitionResult *)result error:(NSError *)error {
    SFTranscription *phrase = result.bestTranscription;
    NSString *text = [phrase.formattedString stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
    if (text.length) {
        // Some systems return a new time range without ending the task. A revision
        // covers the same audio, whereas a later phrase must keep the earlier words.
        SFTranscriptionSegment *last = phrase.segments.lastObject;
        if (_lastWordEnd > 0 && phrase.segments.firstObject.timestamp >= _lastWordEnd) {
            _committed = _transcript;
        }
        _lastWordEnd = last.timestamp + last.duration;
        [self update:_committed.length ? [NSString stringWithFormat:@"%@ %@", _committed, text] : text];
    }
    if (!result.isFinal && !error) return;
    if (_finishing) return [self complete];
    BOOL silence = [error.domain isEqualToString:@"kAFAssistantErrorDomain"] && error.code == 1110;
    // Don't spin on a failing service that immediately closes every request.
    if ((!error || silence) && (text.length || NSProcessInfo.processInfo.systemUptime - _requestStart > 0.5)) {
        [self startRequest];
    } else {
        [self end:"error" text:@"Dictation stopped. Check your microphone and try again."];
    }
}

- (void)startLegacy:(AVAudioFormat *)format {
    if (!_recognizer.supportsOnDeviceRecognition) {
        [self end:"error" text:@"On-device recognition is unavailable for this language. Check Dictation in System Settings → Keyboard."];
        return;
    }
    if (!_recognizer.available) {
        [self end:"error" text:@"Speech recognition is unavailable. Try again in a moment."];
        return;
    }
    [self startRequest];
    __weak EMPDictation *weakSelf = self;
    [self startMicrophone:format tap:^(AVAudioPCMBuffer *buffer, AVAudioTime * __unused when) {
        [weakSelf.request appendAudioPCMBuffer:buffer];
    }];
}

- (void)listen {
    if (active != self) return;
    AVAudioFormat *format;
    @try {
        _engine = [AVAudioEngine new];
        format = [_engine.inputNode outputFormatForBus:0];
    } @catch (NSException *exception) {
        format = nil;
    }
    if (format.channelCount == 0 || format.sampleRate == 0) {
        [self end:"error" text:@"Choose a microphone in System Settings → Sound → Input."];
        return;
    }
    _recognizer = [[SFSpeechRecognizer alloc] init];
#ifdef EMP_SPEECH_ANALYZER
    if (@available(macOS 26.0, *)) {
        __weak EMPDictation *weakSelf = self;
        [EMPContinuousSpeech prepareWithLocale:_recognizer.locale ?: NSLocale.currentLocale format:format
            vocabulary:vocabulary() ready:^(EMPContinuousSpeech *stream) {
                EMPDictation *session = weakSelf;
                if (!session || active != session) return [stream cancel];
                if (!stream) return [session startLegacy:format];
                session.stopStream = ^(BOOL cancel) {
                    if (cancel) [stream cancel];
                    else [stream finish];
                };
                [session startMicrophone:format tap:^(AVAudioPCMBuffer *buffer, AVAudioTime * __unused when) {
                    [stream append:buffer];
                }];
            } update:^(NSString *text) {
                [weakSelf update:text];
            } ended:^{
                EMPDictation *session = weakSelf;
                if (session.finishing) [session complete];
                else [session end:"error" text:@"Dictation was interrupted. Click the microphone to continue."];
            }];
        return;
    }
#endif
    [self startLegacy:format];
}

- (void)authorize {
    __weak EMPDictation *weakSelf = self;
    [SFSpeechRecognizer requestAuthorization:^(SFSpeechRecognizerAuthorizationStatus status) {
        dispatch_async(dispatch_get_main_queue(), ^{
            EMPDictation *session = weakSelf;
            if (!session || active != session) return;
            if (status != SFSpeechRecognizerAuthorizationStatusAuthorized) {
                [session end:"error" text:@"Allow EMP in System Settings → Privacy & Security → Speech Recognition."];
                return;
            }
            [AVCaptureDevice requestAccessForMediaType:AVMediaTypeAudio completionHandler:^(BOOL granted) {
                dispatch_async(dispatch_get_main_queue(), ^{
                    if (!granted) {
                        [weakSelf end:"error" text:@"Allow EMP in System Settings → Privacy & Security → Microphone."];
                    } else {
                        [weakSelf listen];
                    }
                });
            }];
        });
    }];
}

- (void)beginInWindow:(NSWindow *)window {
    [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(finishFrom:)
        name:NSWindowWillCloseNotification object:window];
    NSNotificationCenter *workspace = NSWorkspace.sharedWorkspace.notificationCenter;
    [workspace addObserver:self selector:@selector(finishFrom:) name:NSWorkspaceWillSleepNotification object:nil];
    [workspace addObserver:self selector:@selector(finishFrom:) name:NSWorkspaceSessionDidResignActiveNotification object:nil];
    [self authorize];
}
@end

void emp_speech_start(uint32_t session, EMPReport report) {
    dispatch_async(dispatch_get_main_queue(), ^{
        // Require a foreground start, then follow the original window through
        // permission prompts, model preparation, app switches and minimization.
        NSWindow *window = NSApp.keyWindow;
        if (!NSApp.isActive || !window.isVisible) {
            report("error", "Return to EMP and click the microphone to try again.");
            return;
        }
        [active end:"cancelled" text:nil];
        active = [EMPDictation new];
        active.session = session;
        active.report = report;
        [active beginInWindow:window];
    });
}

void emp_speech_stop(uint32_t session, bool cancel) {
    dispatch_async(dispatch_get_main_queue(), ^{
        if (session && session != active.session) return;
        if (cancel) [active end:"cancelled" text:nil];
        else [active finish];
    });
}
