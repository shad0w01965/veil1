import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import test from 'node:test';
import { parseEmailMessage } from '../src/emailParser.js';
import { configureEmailMimeWasm, withEmailMimeBytes } from '../src/emailMimeWasm.js';

const wasmPath = new URL('../rust/email-mime/target/wasm32-unknown-unknown/release/email_mime.wasm', import.meta.url);
const canLoadWasm = existsSync(wasmPath);
const plain = (text, headers = []) => ['Content-Type: text/plain; charset=utf-8', ...headers, '', text].join('\r\n');
const multipart = (boundary, parts, close = true) => [
  `Content-Type: multipart/mixed; boundary="${boundary}"`, '', 'Preamble',
  ...parts.flatMap((part) => [`  --${boundary} \t`, part]),
  ...(close ? [`--${boundary}--`] : []),
].join('\r\n');
const binary = Buffer.from([0, 1, 2, 255, 128, 160]).toString('base64').repeat(500);
const attachment = ['Content-Type: image/png', 'Content-ID: <TEST@EXAMPLE>', 'Content-Transfer-Encoding: base64', '', binary].join('\r\n');
const qp = plain('=E9=82=AE=E4=BB=B6\r\n=4=\r\n1=RR'.repeat(90), ['Content-Transfer-Encoding: quoted-printable']);
const html = ['Content-Type: text/html', '', '<html><img src="cid:TEST@EXAMPLE"></html>'].join('\r\n');
const related = multipart('outer', [attachment, multipart('inner', [qp, html])]);

test('Wasm MIME scan and decoding match the JS byte contract', {
  skip: !canLoadWasm && 'Build the Wasm target first (see wrangler.toml)',
}, () => {
  configureEmailMimeWasm(new WebAssembly.Module(readFileSync(wasmPath)));
  const samples = [
    `Subject: =?UTF-8?Q?=E9=82=AE=E4=BB=B6?=\r\nFrom: Sender\r\n <sender@example.test>\r\n${qp}`,
    ['Content-Type: text/plain; charset=gbk', 'Content-Transfer-Encoding: quoted-printable', '', '=D6=D0=CE=C4'.repeat(120)].join('\n'),
    plain('验证码 123456。'.repeat(170)),
    plain(('abc=+\xa0\x80!!').repeat(200), ['Content-Transfer-Encoding: base64']),
    plain('Y\xa0 Q'.repeat(550), ['Content-Transfer-Encoding: base64']),
    related,
    related.replace(/\r\n/g, '\n'),
    multipart('outer', [attachment, qp], false),
    multipart('outer', [`Content-Type: message/rfc822\r\n\r\n${qp}`]),
    ['a', 'b', 'c', 'd', 'e'].reduce((part, name) => multipart(name, [part]), qp),
    'without any headers '.repeat(100),
  ];
  for (const [index, sample] of samples.entries()) {
    const bytes = Buffer.from(sample, index === 3 || index === 4 ? 'latin1' : 'utf8');
    const expected = parseEmailMessage(bytes.toString('latin1'));
    const padded = Buffer.concat([Buffer.from('prefix'), bytes, Buffer.from('suffix')]);
    const input = new DataView(padded.buffer, padded.byteOffset + 6, bytes.length);
    assert.equal(withEmailMimeBytes(input, () => true), true, `sample ${index} must enter Wasm`);
    assert.deepEqual(parseEmailMessage(input), expected, `sample ${index}`);
  }
  const bytes = Buffer.from(related);
  const parsed = parseEmailMessage(bytes);
  assert.equal(parsed.inlineAttachments.length, 1);
  parseEmailMessage(Buffer.from(qp.repeat(50)));
  assert.deepEqual(parsed.inlineAttachments[0].bytes, new Uint8Array(Buffer.from(binary, 'base64')));
  assert.equal(withEmailMimeBytes(new Uint8Array(50), () => true), undefined);
  assert.equal(withEmailMimeBytes(new Uint8Array(4 * 1024 * 1024 + 1), () => true), undefined);
});
