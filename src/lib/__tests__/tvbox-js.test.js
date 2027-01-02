/** @jest-environment node */
/* global test, expect */
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

test('real QuickJS runs in Node, resolves approved modules and rejects unapproved code and POST', () => {
  const output = execFileSync(
    process.execPath,
    [join(process.cwd(), 'scripts/check-tvbox-js.cjs')],
    {
      encoding: 'utf8',
      timeout: 30000,
    }
  );
  expect(output).toContain('PASS real QuickJS');
  expect(output).toContain('PASS three overlapping JavaScript searches');
  expect(output).toContain('PASS artifact digest');
  expect(output).toContain('PASS prohibited POST');
}, 35000);
