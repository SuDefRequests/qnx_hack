#include <cstdio>
#include <sys/utsname.h>

int main() {
    struct utsname u{};
    uname(&u);
    std::printf("AION QNX: %s %s %s\n", u.sysname, u.release, u.machine);
    return 0;
}

