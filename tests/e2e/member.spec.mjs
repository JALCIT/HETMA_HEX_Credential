import { test, expect } from '@playwright/test';
import { signInAs, uploadCourse, courseRow, noHorizontalOverflow, pdf, MIGHTY, BASIC_BADGE } from './helpers.mjs';

test('a member signs in with Mighty, finishes HEx Basic and gets HEx Networking through their ANP', async ({ page }) => {
  await signInAs(page, 1001); // Jordan Rivera: holds AVIXA ANP; only AV Associate left for HEx Basic
  await expect(page.getByRole('heading', { name: 'Your HEx credentials' })).toBeVisible();
  await expect(page.getByText('Higher Ed Hub')).toBeVisible();
  await expect(courseRow(page, 'basic', 'AV Certification Level 1')).toContainText('Covered by ANP');
  await expect(page.locator('#cred-basic')).toContainText('12 of 12 hours (20 done) needed');
  await expect(page.locator('a.mini', { hasText: 'HEx Networking' })).toContainText('Met by AVIXA ANP; needs HEx Basic');
  await noHorizontalOverflow(page);

  // A file that isn't really a PDF is refused before upload.
  await courseRow(page, 'basic', 'AV Associate').getByRole('button', { name: /Upload/ }).click();
  const dialog = page.getByRole('dialog');
  await dialog.locator('#up-file').setInputFiles({ name: 'fake.pdf', mimeType: 'application/pdf', buffer: Buffer.from('<html>' + 'x'.repeat(300)) });
  await dialog.locator('#up-attest').check();
  await dialog.getByRole('button', { name: 'Submit' }).click();
  await expect(dialog.getByText('doesn’t look like a real PDF')).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel' }).click();

  await uploadCourse(page, 'basic', 'AV Associate');
  // View opens the certificate in a new tab and leaves this page where it is.
  const [file] = await Promise.all([page.context().waitForEvent('page'), courseRow(page, 'basic', 'AV Associate').getByRole('button', { name: 'View' }).click()]);
  await file.waitForLoadState();
  expect(file.url()).toMatch(/\/api\/files\/[0-9a-f-]{36}$/);
  expect(page.url()).toMatch(/#\/me/);
  await file.close();
  await expect(page.getByRole('heading', { name: 'You’ve earned HEx Basic' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'You’ve earned HEx Networking' })).toBeVisible();

  // The Mighty badge was added (mock records it).
  await expect.poll(async () => (await (await fetch(`${MIGHTY}/__mock/state`)).json()).badges['1001']).toEqual([BASIC_BADGE]);

  // The public page works without signing in.
  const url = await page.locator('.earned code').first().textContent();
  const pub = await page.context().browser().newPage();
  await pub.goto(url);
  await expect(pub.getByRole('heading', { name: 'Jordan Rivera' })).toBeVisible();
  await expect(pub.getByRole('heading', { name: 'HEx Basic' })).toBeVisible();
  await expect(pub.getByText('Active', { exact: true })).toBeVisible();
  await expect(pub.locator('.area-list').first().locator('li')).toHaveCount(8);
  await noHorizontalOverflow(pub);
});

test('a member adds proof of an AVIXA credential with its expiry date', async ({ page }) => {
  await signInAs(page, 1002); // Priya
  const row = page.locator('li.row-item', { has: page.locator('.row-name', { hasText: /^ANP/ }) });
  await row.getByRole('button', { name: 'I hold this' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.locator('#up-file').setInputFiles(pdf('anp.pdf'));
  await dialog.locator('#up-attest').check();
  await dialog.getByRole('button', { name: 'Submit' }).click();
  await expect(dialog.getByText('Add the date your AVIXA credential expires.')).toBeVisible();
  await dialog.locator('#up-exp').fill('2029-06-30');
  await dialog.getByRole('button', { name: 'Submit' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(row).toContainText('expires Jun 30, 2029');
  // A renewal can be uploaded while it's still current; the later expiry shows.
  await row.getByRole('button', { name: 'Upload renewal' }).click();
  await dialog.locator('#up-file').setInputFiles(pdf('anp-renewal.pdf'));
  await dialog.locator('#up-exp').fill('2032-06-30');
  await dialog.locator('#up-attest').check();
  await dialog.getByRole('button', { name: 'Submit' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(row).toContainText('expires Jun 30, 2032');
});

test('CTS-D proof also counts as CTS', async ({ page }) => {
  await signInAs(page, 1001); // Jordan: holds ANP, no CTS
  const row = code => page.locator('li.row-item', { has: page.locator('.avixa-name', { hasText: new RegExp(`^${code} `) }) });
  await row('CTS-D').getByRole('button', { name: 'I hold this' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.locator('#up-file').setInputFiles(pdf('ctsd.pdf'));
  await dialog.locator('#up-exp').fill('2029-03-31');
  await dialog.locator('#up-attest').check();
  await dialog.getByRole('button', { name: 'Submit' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(row('CTS')).toContainText('Through CTS-D');
  await expect(row('CTS')).toContainText('counts through your CTS-D until Mar 31, 2029');
});

test('the sign-in page explains cancelled sign-ins', async ({ page }) => {
  await page.goto('/#/signin');
  await page.getByRole('button', { name: /Sign in with your HETMA community account/ }).click();
  await page.getByRole('link', { name: 'Cancel' }).click();
  await expect(page.getByRole('alert')).toContainText('cancelled');
  await noHorizontalOverflow(page);
});

test('a new person joins HETMA and lands back in the app', async ({ page }) => {
  await page.goto('/#/signin');
  await page.getByRole('button', { name: 'New to HETMA? Join free' }).click();
  await page.locator('#continue').click();
  await page.locator('a[data-member="1003"]').click();
  await expect(page.getByText('Welcome to HETMA!')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Your HEx credentials' })).toBeVisible();
  await expect(page.locator('#cred-basic')).toHaveAttribute('open', '');
});

test('an unknown credential link says so', async ({ page }) => {
  await page.goto('/#/c/abcdefabcdefabcdefabcdef');
  await expect(page.getByRole('heading', { name: 'Credential not found' })).toBeVisible();
});

test('the directory lists holders by credential, with search and expand/collapse', async ({ page }) => {
  await signInAs(page, 1002); // Priya: HEx Basic
  await page.getByRole('link', { name: 'Directory' }).click();
  await expect(page.getByRole('heading', { name: 'Credential directory' })).toBeVisible();
  const totals = page.getByRole('table', { name: 'Credential totals' });
  await expect(totals.locator('td')).toHaveCount(7);
  for (const h of ['HEx Basic', 'HEx Networking', 'HEx Audio', 'CTS', 'CTS-D', 'CTS-I', 'ANP']) await expect(totals.locator(`td[data-label="${h}"]`)).toBeVisible();
  await expect(totals.locator('td[data-label="Members"]')).toHaveCount(0);
  await expect(page.getByText(/members? listed/)).toHaveCount(0);
  const basic = page.locator('details[data-section="basic"]');
  await page.getByRole('button', { name: 'Expand all' }).click();
  await expect(basic.getByText('Priya Shah')).toBeVisible();
  await page.getByRole('button', { name: 'Collapse all' }).click();
  await expect(basic.getByText('Priya Shah')).toBeHidden();
  await page.getByLabel('Search for a member').fill('priya');
  await expect(basic.getByText('Priya Shah')).toBeVisible(); // matching sections open
  await expect(page.locator('details[data-section="audio"]')).toBeHidden(); // sections without a match hide
  await page.getByLabel('Search for a member').fill('nobody here');
  await expect(page.getByText('No members match “nobody here”.')).toBeVisible();
});

test('inside the HETMA community: sign-in in a popup, then the site works without cookies', async ({ page, context }) => {
  await page.goto('/?embed=1#/signin'); // ?embed=1 makes the page behave as it does inside a Mighty embed
  await expect(page.getByText('Sign-in opens in a small window.')).toBeVisible();
  const [popup] = await Promise.all([
    page.waitForEvent('popup'),
    page.getByRole('button', { name: /Sign in with your HETMA community account/ }).click(),
  ]);
  await popup.locator('a[data-member="1002"]').click(); // approve on (mock) Mighty
  await popup.waitForEvent('close');
  await expect(page.getByRole('heading', { name: 'Your HEx credentials' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Full site ↗' })).toBeVisible();

  // Browsers block this site's cookies inside Mighty: the page's own session still works.
  await context.clearCookies();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Your HEx credentials' })).toBeVisible();
  const view = page.getByRole('button', { name: 'View' }).first();
  const [file] = await Promise.all([page.waitForEvent('popup'), view.click()]);
  await expect.poll(() => file.url()).toMatch(/^blob:/);
  await file.close();

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('button', { name: /Sign in with your HETMA community account/ })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('hex-session'))).toBeNull();
});
