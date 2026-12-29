// Which phone session an AI request belongs to. There is only ever one phone here, so remembering the latest is enough;
// it's forgotten when no AI request is running, so background jobs don't start the model by themselves.
let current;
class AsyncLocalStorage { run(store, fn) { current = store; return fn(); } getStore() { return current; } }
module.exports = { AsyncLocalStorage, forget: () => { current = undefined; } };
