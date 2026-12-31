// Narrow device ABI probe; no VPN, TUN, listeners or credentials. Run in a fresh
// process: the final invalid route intentionally leaves cleanup unconfirmed.
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wunused-function"
#include "libppsingbox.h"
#pragma clang diagnostic pop
#include <stdio.h>

static int32_t deny_protect(int32_t fd) { (void)fd; return -1; }

int run_owner_probe(char *directory, char *output, size_t output_size)
{
    char error[512] = {0};
    char minimal[] = "{\"policy\":{\"mode\":\"rule\"},\"options\":{\"log\":{\"disabled\":true}}}";
    char invalid_json[] = "{";
    char invalid_route[] = "{\"policy\":{\"mode\":\"rule\"},\"options\":{\"log\":{\"disabled\":true},\"route\":{\"final\":\"missing\"}}}";
    PpBoxSetCallbacks(deny_protect, NULL);
    const int idle = PpBoxClose(error, sizeof(error));
    const int decode = PpBoxStart(0, invalid_json, directory, error, sizeof(error));
    const int after_decode = PpBoxClose(error, sizeof(error));
    const int start = PpBoxStart(0, minimal, directory, error, sizeof(error));
    const int stop = PpBoxClose(error, sizeof(error));
    const int restart = PpBoxStart(0, minimal, directory, error, sizeof(error));
    const int restop = PpBoxClose(error, sizeof(error));
    const int create = PpBoxStart(0, invalid_route, directory, error, sizeof(error));
    const int after_create = PpBoxClose(error, sizeof(error));
    const int retry = PpBoxStart(0, invalid_route, directory, error, sizeof(error));
    const int close_retry = PpBoxClose(error, sizeof(error));
    const int passed = idle == 0 && decode != 0 && after_decode == 0 &&
        start == 0 && stop == 0 && restart == 0 && restop == 0 && create != 0 &&
        after_create != 0 && retry != 0 && close_retry != 0;
    snprintf(output, output_size, "%s idle=%d decode=%d afterDecode=%d start=%d stop=%d restart=%d restop=%d create=%d afterCreate=%d retry=%d closeRetry=%d\n",
        passed ? "PASS" : "FAIL", idle, decode, after_decode, start, stop, restart, restop, create, after_create, retry, close_retry);
    return passed ? 0 : 1;
}

#ifndef PP_OWNER_NAPI
int main(int argc, char **argv)
{
    if (argc != 2) return 2;
    char output[256];
    int result = run_owner_probe(argv[1], output, sizeof(output));
    fputs(output, stdout);
    return result;
}
#endif
