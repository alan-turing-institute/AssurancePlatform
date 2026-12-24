// The simulated browser has no web workers, though some runtimes expose a global.
Reflect.deleteProperty(globalThis, "Worker");
