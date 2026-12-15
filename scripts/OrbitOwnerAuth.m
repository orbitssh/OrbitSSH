#import <Foundation/Foundation.h>
#import <LocalAuthentication/LocalAuthentication.h>

// No password, keychain material or file paths enter this helper.
int main(int argc, const char *argv[]) {
    @autoreleasepool {
        if (argc != 2) return 2;
        LAContext * __attribute__((objc_precise_lifetime)) context = [LAContext new];
        LAPolicy policy = LAPolicyDeviceOwnerAuthentication;
        if (![context canEvaluatePolicy:policy error:NULL]) return 2;
        NSString *reason = [NSString stringWithUTF8String:argv[1]];
        if (!reason.length) return 2;
        [context evaluatePolicy:policy localizedReason:reason reply:^(BOOL ok, NSError *error) {
            if (ok && !error) {
                puts("verified");
                fflush(stdout);
                exit(0);
            }
            exit(1);
        }];
        dispatch_main();
    }
}
