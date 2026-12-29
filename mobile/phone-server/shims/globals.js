// What Node programs expect to find, in a web worker
import { Buffer as NodeBuffer } from 'buffer';
export const Buffer = NodeBuffer;
export const process = globalThis.process ||= { env: {}, platform: 'phone', version: 'v22.20.0', versions: { node: '22.20.0' }, argv: [], browser: true, on() {}, removeAllListeners() {}, cwd: () => '/', nextTick: (fn, ...a) => queueMicrotask(() => fn(...a)), emitWarning() {}, stdout: null, stderr: null };
globalThis.Buffer ||= NodeBuffer;
export const setImmediate = globalThis.setImmediate ||= (fn, ...a) => setTimeout(fn, 0, ...a);
export const global = globalThis;
