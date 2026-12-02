import mimeWasm from '../rust/email-mime/target/wasm32-unknown-unknown/release/email_mime.wasm';
import { configureEmailMimeWasm } from './emailMimeWasm.js';

configureEmailMimeWasm(mimeWasm);

export { default, SecurityRateLimiter } from './server.js';
