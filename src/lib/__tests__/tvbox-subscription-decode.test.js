/* global test, expect */
/** @jest-environment node */
import { gzipSync } from 'node:zlib';

import {
  decodeTVBoxSubscription,
  MAX_SUBSCRIPTION_BYTES,
} from '../tvbox-subscription-decode';

const plain =
  '{"urls":[{"name":"测试","url":"https://example.com/api?q=//x"}]}';
const commented =
  '// leading comment\n{ /* config */ "urls": [{"name":"测试", "url":"https://example.com/api?q=//x",},], }';
const parsed = JSON.parse(plain);
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);

test('plain JSON and JSONC preserve quoted URL slashes', () => {
  expect(decodeTVBoxSubscription(Buffer.from(plain))).toEqual(parsed);
  expect(decodeTVBoxSubscription(Buffer.from(commented))).toEqual(parsed);
  expect(decodeTVBoxSubscription(Buffer.from('\ufeff' + commented))).toEqual(
    parsed
  );
});

test('JPEG followed by TVBox marker and Base64 JSONC is decoded', () => {
  const encoded = Buffer.from(commented).toString('base64');
  const body = Buffer.concat([
    jpeg,
    Buffer.from('AbCd0000**' + encoded.slice(0, 30) + '\n' + encoded.slice(30)),
  ]);
  expect(decodeTVBoxSubscription(body)).toEqual(parsed);
});

test('compressed bodies and UTF-16 BOM decode within limits', () => {
  expect(
    decodeTVBoxSubscription(gzipSync(Buffer.from(commented)), 'gzip')
  ).toEqual(parsed);
  expect(decodeTVBoxSubscription(gzipSync(Buffer.from(plain)))).toEqual(parsed);
  expect(
    decodeTVBoxSubscription(
      Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(plain, 'utf16le')])
    )
  ).toEqual(parsed);
  expect(() =>
    decodeTVBoxSubscription(
      gzipSync(Buffer.alloc(MAX_SUBSCRIPTION_BYTES + 1)),
      'gzip'
    )
  ).toThrow('4 MiB');
});

test('rejects HTML, corrupted images and encrypted or executable input', () => {
  expect(() =>
    decodeTVBoxSubscription(Buffer.from('<html>not config</html>'))
  ).toThrow('网页');
  expect(() =>
    decodeTVBoxSubscription(
      Buffer.concat([jpeg, Buffer.from('AbCd0000**!!!!')])
    )
  ).toThrow('可识别');
  expect(() => decodeTVBoxSubscription(Buffer.from('2423abc2324'))).toThrow(
    '加密'
  );
  expect(() =>
    decodeTVBoxSubscription(Buffer.from('{name: process.exit()}'))
  ).toThrow('可识别');
});
