// What the libraries expect of a browser and QuickJS does not have. Imported first.
import buffer from "buffer/";

globalThis.Buffer = buffer.Buffer;
// htmlparser2 extends it while it loads; modules.js takes it away again.
globalThis.WritableStream = class {};
