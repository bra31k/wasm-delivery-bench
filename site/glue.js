// Stands in for Emscripten glue code: requests the module with streaming compilation.
performance.mark('glue-exec');
WebAssembly.compileStreaming(fetch('./module.wasm')).then(() => performance.mark('wasm-compiled'));
