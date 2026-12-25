// The module scripts run in (DOC-39 §3.2): QuickJS-NG and nothing else. It imports four functions
// from the worker and exports two; build.sh makes engine.wasm from this file.
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#include "quickjs.h"

#define IMPORT(name) __attribute__((import_module("host"), import_name(name)))
#define EXPORT(name) __attribute__((export_name(name)))

// What host_write carries.
enum { MESSAGE = 0, ERROR_TEXT = 1, ERROR_STACK = 2 };
// What run returns.
enum { FINISHED = 0, THREW = 1, TIMED_OUT = 2, NEVER_SETTLED = 3 };

IMPORT("write") void host_write(int kind, const char *text, size_t len);
// Waits for the server's next answer and returns its length; copies it when it fits in `cap`, and
// keeps it for the next call when not.
IMPORT("read") size_t host_read(char *into, size_t cap);
// Random bytes from the system's secure source.
IMPORT("random") void host_random(void *into, size_t len);
// Milliseconds since 1970.
IMPORT("now") double host_now(void);

// The sandbox's memory ends at 128 MiB (the worker's limit). The engine stops before that, so that
// a script that needs more ends with an error of its own.
#define ENGINE_MEMORY (112u << 20)
#define ENGINE_STACK (1u << 20)

static double deadline;
static bool timed_out;

static int interrupt(JSContext *ctx, void *opaque) {
  timed_out = host_now() > deadline;
  return timed_out;
}

static JSValue js_write(JSContext *ctx, JSValueConst self, int argc, JSValueConst *argv) {
  size_t len;
  const char *text = JS_ToCStringLen(ctx, &len, argv[0]);
  if (!text) return JS_EXCEPTION;
  host_write(MESSAGE, text, len);
  JS_FreeCString(ctx, text);
  return JS_UNDEFINED;
}

static JSValue js_read(JSContext *ctx, JSValueConst self, int argc, JSValueConst *argv) {
  double from = host_now();
  size_t len = host_read(NULL, 0);
  // Waiting for an answer is not computing time.
  deadline += host_now() - from;
  char *text = js_malloc(ctx, len + 1);
  if (!text) return JS_EXCEPTION;
  host_read(text, len);
  JSValue value = JS_NewStringLen(ctx, text, len);
  js_free(ctx, text);
  return value;
}

// crypto.getRandomValues, which uuid and crypto-js use.
static JSValue js_random(JSContext *ctx, JSValueConst self, int argc, JSValueConst *argv) {
  size_t offset, len, each, whole;
  JSValue buffer = JS_GetTypedArrayBuffer(ctx, argv[0], &offset, &len, &each);
  if (JS_IsException(buffer)) return JS_EXCEPTION;
  uint8_t *bytes = JS_GetArrayBuffer(ctx, &whole, buffer);
  JS_FreeValue(ctx, buffer);
  if (!bytes || len > 65536) return JS_ThrowRangeError(ctx, "getRandomValues takes at most 65536 bytes");
  host_random(bytes + offset, len);
  return JS_DupValue(ctx, argv[0]);
}

// Math.random, which the engine would seed once, in the memory image, for every script.
static JSValue js_math_random(JSContext *ctx, JSValueConst self, int argc, JSValueConst *argv) {
  uint64_t bits;
  host_random(&bits, sizeof bits);
  return JS_NewFloat64(ctx, (double)(bits >> 11) / 9007199254740992.0);
}

static void write_text(JSContext *ctx, int kind, JSValueConst value) {
  size_t len;
  const char *text = JS_ToCStringLen(ctx, &len, value);
  if (text) {
    host_write(kind, text, len);
    JS_FreeCString(ctx, text);
  } else {
    // Its toString failed, or there is no memory left for the text.
    JS_FreeValue(ctx, JS_GetException(ctx));
  }
}

static int threw(JSContext *ctx, JSValueConst error) {
  if (timed_out) return TIMED_OUT;
  write_text(ctx, ERROR_TEXT, error);
  if (JS_IsError(error)) {
    JSValue stack = JS_GetPropertyStr(ctx, error, "stack");
    if (JS_IsString(stack)) write_text(ctx, ERROR_STACK, stack);
    JS_FreeValue(ctx, stack);
  }
  return THREW;
}

EXPORT("alloc") void *guest_alloc(size_t len) { return malloc(len); }

static JSRuntime *rt;
static JSContext *ctx;
// `start` of library.js.
static JSValue start;

// Loads the libraries. The worker calls it never: the server's build does, once, and keeps the
// memory it leaves, which every script then starts from. `source` ends with a NUL that `len` does
// not count.
EXPORT("init")
int init(const char *source, size_t len) {
  rt = JS_NewRuntime();
  ctx = rt ? JS_NewContext(rt) : NULL;
  if (!ctx) __builtin_trap();
  JS_SetMemoryLimit(rt, ENGINE_MEMORY);
  JS_SetMaxStackSize(rt, ENGINE_STACK);
  JSValue global = JS_GetGlobalObject(ctx);
  JSValue crypto = JS_NewObject(ctx);
  JS_SetPropertyStr(ctx, crypto, "getRandomValues", JS_NewCFunction(ctx, js_random, "getRandomValues", 1));
  JS_SetPropertyStr(ctx, global, "crypto", crypto);
  JSValue math = JS_GetPropertyStr(ctx, global, "Math");
  JS_SetPropertyStr(ctx, math, "random", JS_NewCFunction(ctx, js_math_random, "random", 0));
  JS_FreeValue(ctx, math);
  JSValue done = JS_Eval(ctx, source, len, "library.js", JS_EVAL_TYPE_GLOBAL);
  if (JS_IsException(done)) return threw(ctx, JS_GetException(ctx));
  start = JS_GetPropertyStr(ctx, global, "start");
  JSAtom name = JS_NewAtom(ctx, "start");
  JS_DeleteProperty(ctx, global, name, 0);
  JS_FreeAtom(ctx, name);
  JS_FreeValue(ctx, global);
  JS_RunGC(rt);
  return FINISHED;
}

// Rejected promises that nothing handles: an error in a callback, or in an async function that the
// script does not await. A script must not look fine after one.
static JSValue unhandled[16];
static int unhandled_count;

static void rejected(JSContext *ctx, JSValueConst promise, JSValueConst reason, bool is_handled, void *opaque) {
  if (!is_handled) {
    if (unhandled_count < 16) unhandled[unhandled_count++] = JS_DupValue(ctx, promise);
    return;
  }
  for (int i = 0; i < unhandled_count; i++)
    if (JS_VALUE_GET_PTR(unhandled[i]) == JS_VALUE_GET_PTR(promise)) {
      unhandled[i] = unhandled[--unhandled_count];
      return;
    }
}

// Runs the promises' jobs until none is left; false when one threw.
static bool settle(void) {
  JSContext *of = NULL;
  int left;
  while ((left = JS_ExecutePendingJob(rt, &of)) > 0) {}
  return left == 0;
}

// Runs one script. `source` ends with a NUL that `source_len` does not count. The worker uses each
// instance of the module once, so nothing is freed.
EXPORT("run")
int run(const char *source, size_t source_len, const char *input, size_t input_len, double ms) {
  deadline = host_now() + ms;
  JS_SetInterruptHandler(rt, interrupt, NULL);
  JS_SetHostPromiseRejectionTracker(rt, rejected, NULL);
  JSValue host = JS_NewObject(ctx);
  JS_SetPropertyStr(ctx, host, "write", JS_NewCFunction(ctx, js_write, "write", 1));
  JS_SetPropertyStr(ctx, host, "read", JS_NewCFunction(ctx, js_read, "read", 0));
  JS_SetPropertyStr(ctx, host, "input", JS_NewStringLen(ctx, input, input_len));
  JSValue end = JS_Call(ctx, start, JS_UNDEFINED, 1, (JSValueConst *)&host);
  if (JS_IsException(end)) return threw(ctx, JS_GetException(ctx));

  // ASYNC: the script may use `await` at its top level, and its result is a promise.
  JSValue result = JS_Eval(ctx, source, source_len, "script.js", JS_EVAL_TYPE_GLOBAL | JS_EVAL_FLAG_ASYNC);
  JSValue error;
  bool more = true;
  while (more && !JS_IsException(result) && settle()) {
    if (JS_PromiseState(ctx, result) == JS_PROMISE_REJECTED) {
      JS_Throw(ctx, JS_PromiseResult(ctx, result));
      break;
    }
    if (unhandled_count > 0) {
      JS_Throw(ctx, JS_PromiseResult(ctx, unhandled[0]));
      break;
    }
    JSValue left = JS_Call(ctx, end, JS_UNDEFINED, 0, NULL);
    if (JS_IsException(left)) break;
    more = JS_ToBool(ctx, left);
  }
  if (!more) return JS_PromiseState(ctx, result) == JS_PROMISE_PENDING ? NEVER_SETTLED : FINISHED;
  error = JS_GetException(ctx);
  if (!timed_out) {
    JSValue fine = JS_Call(ctx, end, JS_UNDEFINED, 1, (JSValueConst *)&error);
    if (JS_IsException(fine)) JS_FreeValue(ctx, JS_GetException(ctx));
    else if (JS_ToBool(ctx, fine)) return FINISHED;
  }
  return threw(ctx, error);
}
