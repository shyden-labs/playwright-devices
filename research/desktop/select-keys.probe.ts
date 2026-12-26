/**
 * MEASURING ONLY (shyden-labs/playwright-devices#224 AC1), never merged: what each desktop browser does with keys on a
 * select focused by a real click. Each reading is attached and printed; the probe passes whatever it reads.
 */
import { test } from '@playwright/test';

const PAGE = `<label for="c">Colour</label>
<select id="c"><option>Red</option><option>Green</option><option>Blue</option></select>
<output id="o"></output>
<script>document.getElementById('c').addEventListener('change', (e) => { document.getElementById('o').textContent = e.target.value; });</script>`;

const CASES: { name: string; keys: string[]; typed?: string }[] = [
  { name: 'ArrowDown, Enter', keys: ['ArrowDown', 'Enter'] },
  { name: 'ArrowDown', keys: ['ArrowDown'] },
  { name: 'typed G', keys: [], typed: 'G' },
  { name: 'typed Green, Enter', keys: ['Enter'], typed: 'Green' },
  { name: 'Escape, then typed Green', keys: [], typed: 'Green' },
];

for (const probe of CASES) {
  test(`select keys: ${probe.name}`, async ({ page, browserName }) => {
    await page.setContent(PAGE);
    await page.getByLabel('Colour').click();
    if (probe.name.startsWith('Escape')) await page.keyboard.press('Escape');
    const focused = await page.evaluate(() => document.activeElement?.id ?? 'none');
    if (probe.typed !== undefined) await page.keyboard.type(probe.typed);
    for (const key of probe.keys) await page.keyboard.press(key);
    await page.waitForTimeout(300);
    const value = await page.evaluate(() => (document.getElementById('c') as HTMLSelectElement).value);
    const changed = await page.evaluate(() => document.getElementById('o')?.textContent ?? '');
    const line = `${browserName} | ${probe.name} | focused ${focused} | value ${value} | change event ${changed || 'none'}`;
    console.log(`PROBE ${line}`);
    await test.info().attach('reading', { body: line });
  });
}
