import { expect, test } from '@playwright/test';

// No browser: the lines name tests and steps, whatever drives them.
test('a test with steps', async () => {
  await test.step('the first step', async () => {
    await test.step('a step inside it', () => {
      expect(1).toBe(1);
    });
  });
  await test.step('the second step', () => {
    expect(2).toBe(2);
  });
});

test('a test without steps', () => {
  expect(3).toBe(3);
});
