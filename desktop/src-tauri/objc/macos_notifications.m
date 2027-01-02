#import <Cocoa/Cocoa.h>
#import <UserNotifications/UserNotifications.h>
#import <stdbool.h>
#import <stdint.h>
#import <stdlib.h>
#import <string.h>

typedef void (*CZeroNotificationClickCallback)(const char *url_utf8);

typedef struct {
    // 0 = ok, 1 = unavailable (not running inside .app bundle), 2 = permission denied, 3 = delivery error
    int32_t code;
    char *error_message;
} CZeroMacNotifyResult;

static CZeroNotificationClickCallback g_click_callback = NULL;

static char *dup_nsstring(NSString *str) {
    if (!str) return NULL;
    const char *utf8 = [str UTF8String];
    if (!utf8) return NULL;
    return strdup(utf8);
}

static BOOL is_running_in_app_bundle(void) {
    NSBundle *bundle = [NSBundle mainBundle];
    if (!bundle) return NO;
    NSString *bundleId = bundle.bundleIdentifier;
    NSString *bundlePath = bundle.bundlePath;
    return (bundleId.length > 0 && [bundlePath hasSuffix:@".app"]);
}

void czero_macos_activate_app(void) {
    void (^activateBlock)(void) = ^{
        @autoreleasepool {
            NSApplication *app = [NSApplication sharedApplication];
            if (!app) return;
            [app unhide:nil];
            if ([app respondsToSelector:@selector(activate)]) {
                [app performSelector:@selector(activate)];
            }
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
            [app activateIgnoringOtherApps:YES];
#pragma clang diagnostic pop
        }
    };

    if ([NSThread isMainThread]) {
        activateBlock();
    } else {
        dispatch_async(dispatch_get_main_queue(), activateBlock);
    }
}

@interface CZeroUNDelegate : NSObject <UNUserNotificationCenterDelegate>
+ (instancetype)sharedDelegate;
@end

@implementation CZeroUNDelegate

+ (instancetype)sharedDelegate {
    static CZeroUNDelegate *instance = nil;
    static dispatch_once_t onceToken;
    dispatch_once(&onceToken, ^{
        instance = [[CZeroUNDelegate alloc] init];
    });
    return instance;
}

// Always present the native notification banner + sound even when C-Zero LifeOS is frontmost.
- (void)userNotificationCenter:(UNUserNotificationCenter *)center
       willPresentNotification:(UNNotification *)notification
         withCompletionHandler:(void (^)(UNNotificationPresentationOptions options))completionHandler {
    (void)center;
    (void)notification;
    // minimumSystemVersion is macOS 12.0+; Banner & List are available since macOS 11.0.
    UNNotificationPresentationOptions opts =
        UNNotificationPresentationOptionSound |
        UNNotificationPresentationOptionBanner |
        UNNotificationPresentationOptionList;
    completionHandler(opts);
}

// Bring C-Zero LifeOS to the foreground and notify Rust with the target URL when clicked.
- (void)userNotificationCenter:(UNUserNotificationCenter *)center
didReceiveNotificationResponse:(UNNotificationResponse *)response
         withCompletionHandler:(void (^)(void))completionHandler {
    (void)center;
    @autoreleasepool {
        NSString *actionId = response.actionIdentifier;
        BOOL isDismiss = [actionId isEqualToString:UNNotificationDismissActionIdentifier];
        if (!isDismiss) {
            NSDictionary *userInfo = response.notification.request.content.userInfo;
            NSString *urlStr = nil;
            if ([userInfo isKindOfClass:[NSDictionary class]]) {
                id rawUrl = userInfo[@"url"];
                if ([rawUrl isKindOfClass:[NSString class]]) {
                    urlStr = (NSString *)rawUrl;
                }
            }

            czero_macos_activate_app();

            CZeroNotificationClickCallback cb = g_click_callback;
            if (cb != NULL) {
                const char *cUrl = (urlStr.length > 0) ? [urlStr UTF8String] : "";
                cb(cUrl ? cUrl : "");
            }
        }
        completionHandler();
    }
}

@end

bool czero_macos_notifications_available(void) {
    @autoreleasepool {
        return is_running_in_app_bundle() ? true : false;
    }
}

bool czero_macos_notifications_init(CZeroNotificationClickCallback callback) {
    @autoreleasepool {
        g_click_callback = callback;
        if (!is_running_in_app_bundle()) {
            return false;
        }
        @try {
            UNUserNotificationCenter *center = [UNUserNotificationCenter currentNotificationCenter];
            center.delegate = [CZeroUNDelegate sharedDelegate];

            // Proactively request notification permission once if still undetermined.
            [center getNotificationSettingsWithCompletionHandler:^(UNNotificationSettings *settings) {
                if (settings.authorizationStatus == UNAuthorizationStatusNotDetermined) {
                    UNAuthorizationOptions authOpts =
                        UNAuthorizationOptionAlert | UNAuthorizationOptionSound | UNAuthorizationOptionBadge;
                    [center requestAuthorizationWithOptions:authOpts
                                          completionHandler:^(BOOL granted, NSError *error) {
                        (void)granted;
                        (void)error;
                    }];
                }
            }];
            return true;
        } @catch (NSException *exception) {
            NSLog(@"[czero-macos-notifications] init failed: %@", exception.reason);
            return false;
        }
    }
}

CZeroMacNotifyResult czero_macos_send_notification(
    const char *title_utf8,
    const char *subtitle_utf8,
    const char *body_utf8,
    const char *category_utf8,
    const char *level_utf8,
    const char *url_utf8,
    bool play_sound
) {
    (void)level_utf8;
    CZeroMacNotifyResult result = {0, NULL};

    @autoreleasepool {
        if (!is_running_in_app_bundle()) {
            result.code = 1;
            result.error_message = dup_nsstring(@"当前未在 macOS .app 应用包中运行");
            return result;
        }

        @try {
            UNUserNotificationCenter *center = [UNUserNotificationCenter currentNotificationCenter];
            center.delegate = [CZeroUNDelegate sharedDelegate];

            // 1. Check current authorization status
            __block UNAuthorizationStatus authStatus = UNAuthorizationStatusNotDetermined;
            dispatch_semaphore_t settingsSem = dispatch_semaphore_create(0);
            [center getNotificationSettingsWithCompletionHandler:^(UNNotificationSettings *settings) {
                authStatus = settings.authorizationStatus;
                dispatch_semaphore_signal(settingsSem);
            }];
            long settingsWait = dispatch_semaphore_wait(
                settingsSem,
                dispatch_time(DISPATCH_TIME_NOW, (int64_t)(5 * NSEC_PER_SEC))
            );
            if (settingsWait != 0) {
                result.code = 3;
                result.error_message = dup_nsstring(@"查询 macOS 通知权限状态超时");
                return result;
            }

            if (authStatus == UNAuthorizationStatusDenied) {
                result.code = 2;
                result.error_message = dup_nsstring(@"macOS 系统已关闭 C-Zero LifeOS 的通知权限");
                return result;
            }

            if (authStatus == UNAuthorizationStatusNotDetermined) {
                __block BOOL granted = NO;
                __block NSError *authError = nil;
                dispatch_semaphore_t authSem = dispatch_semaphore_create(0);
                UNAuthorizationOptions authOpts =
                    UNAuthorizationOptionAlert | UNAuthorizationOptionSound | UNAuthorizationOptionBadge;
                [center requestAuthorizationWithOptions:authOpts
                                      completionHandler:^(BOOL isGranted, NSError *error) {
                    granted = isGranted;
                    authError = error;
                    dispatch_semaphore_signal(authSem);
                }];
                long authWait = dispatch_semaphore_wait(
                    authSem,
                    dispatch_time(DISPATCH_TIME_NOW, (int64_t)(15 * NSEC_PER_SEC))
                );
                if (authWait != 0) {
                    result.code = 3;
                    result.error_message = dup_nsstring(@"等待 macOS 通知权限授权超时，请先允许 C-Zero LifeOS 发送通知");
                    return result;
                }
                if (authError != nil) {
                    result.code = 3;
                    result.error_message = dup_nsstring(authError.localizedDescription ?: @"请求通知权限失败");
                    return result;
                }
                if (!granted) {
                    result.code = 2;
                    result.error_message = dup_nsstring(@"未授予 C-Zero LifeOS macOS 系统通知权限");
                    return result;
                }
            }

            // 2. Compose native UNNotificationRequest (automatically carries C-Zero LifeOS icon.icns)
            UNMutableNotificationContent *content = [[UNMutableNotificationContent alloc] init];
            NSString *title = title_utf8 ? [NSString stringWithUTF8String:title_utf8] : @"C-Zero LifeOS";
            NSString *subtitle = subtitle_utf8 ? [NSString stringWithUTF8String:subtitle_utf8] : @"";
            NSString *body = body_utf8 ? [NSString stringWithUTF8String:body_utf8] : @"";
            NSString *category = category_utf8 ? [NSString stringWithUTF8String:category_utf8] : @"general";
            NSString *url = url_utf8 ? [NSString stringWithUTF8String:url_utf8] : @"";

            content.title = title.length > 0 ? title : @"C-Zero LifeOS";
            if (subtitle.length > 0) {
                content.subtitle = subtitle;
            }
            content.body = body ?: @"";
            if (play_sound) {
                content.sound = [UNNotificationSound defaultSound];
            }
            if (category.length > 0) {
                content.threadIdentifier = [NSString stringWithFormat:@"czero-%@", category];
            }
            if ([content respondsToSelector:@selector(setInterruptionLevel:)]) {
                content.interruptionLevel = UNNotificationInterruptionLevelActive;
            }

            NSMutableDictionary *userInfo = [NSMutableDictionary dictionary];
            if (url.length > 0) {
                userInfo[@"url"] = url;
            }
            if (category.length > 0) {
                userInfo[@"category"] = category;
            }
            content.userInfo = userInfo;

            NSString *reqId = [NSUUID UUID].UUIDString;
            UNNotificationRequest *request =
                [UNNotificationRequest requestWithIdentifier:reqId content:content trigger:nil];

            __block NSError *addError = nil;
            dispatch_semaphore_t addSem = dispatch_semaphore_create(0);
            [center addNotificationRequest:request
                     withCompletionHandler:^(NSError *error) {
                addError = error;
                dispatch_semaphore_signal(addSem);
            }];
            long addWait = dispatch_semaphore_wait(
                addSem,
                dispatch_time(DISPATCH_TIME_NOW, (int64_t)(5 * NSEC_PER_SEC))
            );
            if (addWait != 0) {
                result.code = 3;
                result.error_message = dup_nsstring(@"投递 macOS 系统通知超时");
                return result;
            }
            if (addError != nil) {
                result.code = 3;
                result.error_message = dup_nsstring(addError.localizedDescription ?: @"投递通知失败");
                return result;
            }

            result.code = 0;
            return result;
        } @catch (NSException *exception) {
            result.code = 3;
            result.error_message = dup_nsstring(exception.reason ?: @"发送 macOS 通知时发生异常");
            return result;
        }
    }
}

void czero_macos_free_string(char *ptr) {
    if (ptr != NULL) {
        free(ptr);
    }
}
