// Stands in for Emscripten glue code: requests the module with streaming compilation.
// early.html starts the request itself and leaves the Response in window.wasmResponse.
performance.mark('glue-exec');
WebAssembly.compileStreaming(window.wasmResponse || fetch('./module.wasm')).then(() => performance.mark('wasm-compiled'));
