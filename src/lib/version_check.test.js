/* eslint-env jest */
import { compareVersionValues, UpdateStatus } from './version_check';

test('legacy version renumbering does not suggest rollback', () => {
  expect(compareVersionValues('100.1.11', '0.1.12')).toBe(UpdateStatus.HAS_UPDATE);
  expect(compareVersionValues('0.1.12', '100.1.11')).toBe(UpdateStatus.NO_UPDATE);
  expect(compareVersionValues('100.1.11', '100.1.11')).toBe(UpdateStatus.NO_UPDATE);
  expect(compareVersionValues('0.1.12', '0.1.13')).toBe(UpdateStatus.HAS_UPDATE);
  expect(compareVersionValues('0.1.12', '0.1.12')).toBe(UpdateStatus.NO_UPDATE);
});
