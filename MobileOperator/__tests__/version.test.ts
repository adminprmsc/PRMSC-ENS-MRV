import { isNewerVersion } from '../src/utils/version';

test.each([
  ['6.1', '6.0', true],
  ['6.10', '6.9', true],
  ['7', '6.9', true],
  ['v6.1', '6.0', true],
  ['6.0', '6.0', false],
  ['6', '6.0', false],
  ['6.0', '6.1', false],
  ['beta', '6.0', false],
])('%s newer than %s: %s', (a, b, expected) => {
  expect(isNewerVersion(a, b)).toBe(expected);
});
