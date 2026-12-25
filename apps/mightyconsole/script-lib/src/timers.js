export const setImmediate = (f, ...a) => queueMicrotask(() => f(...a));
