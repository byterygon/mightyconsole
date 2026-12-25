// The C library's system calls, answered inside the module: it has no environment, no files, and
// its time and random bytes come from the worker. Without this file the module would import WASI.
#include <stdint.h>

__attribute__((import_module("host"), import_name("now"))) double host_now(void);
__attribute__((import_module("host"), import_name("random"))) void host_random(void *into, int len);

#define SYSCALL(name) __imported_wasi_snapshot_preview1_##name
#define AT(type, address) (*(type *)(uintptr_t)(address))
enum { OK = 0, BAD_FILE = 8, NOT_SUPPORTED = 52 };

int SYSCALL(environ_get)(int environ, int buffer) { return OK; }
int SYSCALL(environ_sizes_get)(int count, int size) {
  AT(uint32_t, count) = 0;
  AT(uint32_t, size) = 0;
  return OK;
}
int SYSCALL(clock_time_get)(int clock, long long precision, int time) {
  AT(uint64_t, time) = (uint64_t)(host_now() * 1e6);
  return OK;
}
int SYSCALL(random_get)(int into, int len) {
  host_random((void *)(uintptr_t)into, len);
  return OK;
}
int SYSCALL(fd_close)(int fd) { return BAD_FILE; }
int SYSCALL(fd_fdstat_get)(int fd, int stat) { return BAD_FILE; }
int SYSCALL(fd_seek)(int fd, long long offset, int whence, int position) { return BAD_FILE; }
int SYSCALL(fd_write)(int fd, int vectors, int count, int written) { return BAD_FILE; }
int SYSCALL(poll_oneoff)(int in, int out, int count, int events) { return NOT_SUPPORTED; }
_Noreturn void SYSCALL(proc_exit)(int code) { __builtin_trap(); }
