import { test, expect } from '@playwright/test';
import { signInAs, MIGHTY, BASIC_BADGE } from './helpers.mjs';

const badgesOf = async id => (await (await fetch(`${MIGHTY}/__mock/state`)).json()).badges[id];

test('an admin spot-checks, verifies and revokes; the credential and badge follow', async ({ page, browser }) => {
  // Priya (1002) holds HEx Basic in the demo data; make sure Mighty shows her badge first.
  const priya = await browser.newPage();
  await signInAs(priya, 1002);
  await expect(priya.getByRole('heading', { name: 'You’ve earned HEx Basic' })).toBeVisible();
  await expect.poll(() => badgesOf('1002')).toEqual([BASIC_BADGE]);
  const credUrl = await priya.locator('.earned code').first().textContent();

  await signInAs(page, 1004); // Alex Kim, super admin
  await page.getByRole('link', { name: 'Admin' }).click();
  await expect(page.getByRole('heading', { name: 'Admin' })).toBeVisible();

  // Verify one of Priya's unchecked uploads.
  await page.getByPlaceholder('Search member, course or provider').fill('priya');
  await expect(page.locator('table.data tbody tr').first()).toContainText('Priya Shah');
  await page.locator('table.data tbody tr').first().getByRole('button', { name: 'Review' }).click();
  await page.getByRole('button', { name: 'Mark verified' }).click();
  await expect(page.getByText('Marked verified.')).toBeVisible();

  // Revoke her AV Associate (a HEx Basic core course): reason required, then HEx Basic ends and the badge comes off.
  await page.getByRole('button', { name: 'All', exact: true }).click();
  await page.getByPlaceholder('Search member, course or provider').fill('AV Associate');
  await expect(page.locator('table.data tbody tr', { hasNotText: 'AV Associate' })).toHaveCount(0); // search applied
  await page.locator('tr', { hasText: 'Priya Shah' }).first().getByRole('button', { name: 'Review' }).click();
  await page.getByRole('button', { name: 'Revoke', exact: true }).click();
  await expect(page.getByText('Add a reason so the member knows why.')).toBeVisible();
  await page.locator('#rv-reason').fill('The provider has no record of this certificate.');
  await page.getByRole('button', { name: 'Revoke', exact: true }).click();
  await expect(page.getByText(/No longer active: HEx Basic/)).toBeVisible();
  await expect.poll(() => badgesOf('1002')).toEqual([]);

  // Members tab and audit log reflect it.
  await page.getByRole('link', { name: 'Members' }).click();
  await expect(page.getByRole('columnheader', { name: 'Mighty badges' })).toBeVisible();
  await expect(page.locator('tr', { hasText: 'Priya Shah' })).toContainText('HEx Basic: ended');
  await page.getByRole('link', { name: 'Audit log' }).click();
  await expect(page.getByRole('columnheader', { name: 'Details' })).toBeVisible();
  await expect(page.getByText('Revoked an upload').first()).toBeVisible();

  // Public page now says not active; Priya sees the reason.
  await priya.goto(credUrl);
  await expect(priya.getByText('This credential is no longer active.')).toBeVisible();
  await priya.goto('/#/me');
  await expect(priya.getByText('The provider has no record of this certificate.')).toBeVisible();
});

test('non-staff members are sent away from the admin workspace', async ({ page }) => {
  await signInAs(page, 1003);
  await page.goto('/#/admin');
  await expect(page.getByRole('link', { name: 'Admin' })).toHaveCount(0);
  await expect(page).toHaveURL(/#\/me/);
});

test('an admin moves a course between core and elective', async ({ page }) => {
  await signInAs(page, 1004);
  await page.goto('/#/admin/credentials');
  const basic = page.locator('section.type-card', { has: page.getByRole('heading', { name: 'HEx Basic' }) });
  await expect(basic).toContainText('8 core');
  await basic.getByRole('combobox', { name: 'Move Math Basics' }).selectOption('core');
  await expect(page.getByText(/Moved to core/)).toBeVisible();
  await expect(basic).toContainText('9 core');
  await basic.getByRole('combobox', { name: 'Move Math Basics' }).selectOption('elective');
  await expect(page.getByText(/Moved to elective/).first()).toBeVisible();
  await expect(basic).toContainText('8 core');
});

test('a super admin adds a course with AVIXA coverage, then deletes it and its provider', async ({ page }) => {
  await signInAs(page, 1004);
  await page.goto('/#/admin/courses');
  await page.getByRole('button', { name: 'Add provider' }).click();
  await page.locator('#pv-name').fill('Example Academy');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.locator('tr', { hasText: 'Example Academy' })).toBeVisible();

  await page.getByRole('button', { name: 'Add course' }).click();
  await page.locator('#co-name').fill('Example Room Design 101');
  await page.locator('#co-prov').selectOption({ label: 'Example Academy' });
  await page.locator('#co-hours').fill('3');
  await page.getByLabel('HEx Audio').selectOption('elective');
  await page.getByRole('checkbox', { name: 'CTS-D' }).check();
  await page.getByRole('button', { name: 'Add course', exact: true }).last().click();
  const row = page.locator('tr', { hasText: 'Example Room Design 101' });
  await expect(row).toContainText('Audio · elective');
  await expect(row).toContainText('CTS-D');

  await row.getByRole('button', { name: 'Edit' }).click();
  await page.getByRole('button', { name: 'Delete course' }).click();
  await page.getByRole('button', { name: 'Click again to delete' }).click();
  await expect(page.getByText('Example Room Design 101 was deleted.')).toBeVisible();
  await expect(page.locator('tr', { hasText: 'Example Room Design 101' })).toHaveCount(0);
  await page.locator('tr', { hasText: 'Example Academy' }).getByRole('button', { name: 'Edit' }).click();
  await page.getByRole('button', { name: 'Delete provider' }).click();
  await page.getByRole('button', { name: 'Click again to delete' }).click();
  await expect(page.getByText('Example Academy was deleted.')).toBeVisible();
});

test('an admin picks which AVIXA credentials cover a course by clicking its AVIXA cell', async ({ page }) => {
  await signInAs(page, 1004);
  await page.goto('/#/admin/credentials');
  const net = page.locator('section.type-card', { has: page.getByRole('heading', { name: 'HEx Networking' }) });
  const cell = net.locator('tr', { hasText: 'AVoIP Foundations' }).getByRole('button', { name: /AVIXA credentials that cover AVoIP Foundations/ });
  await expect(cell).toContainText('None');
  await cell.click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('checkbox', { name: /CTS-D/ }).check();
  await dialog.getByRole('checkbox', { name: /CTS-I/ }).check();
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText(/AVoIP Foundations: covered by CTS-D, CTS-I/)).toBeVisible();
  await expect(cell).toContainText('CTS-D');
  await expect(cell).toContainText('CTS-I');
  // Same course on the Courses tab; take one off there.
  await page.goto('/#/admin/courses');
  const row = page.locator('tr', { hasText: 'AVoIP Foundations' });
  await row.getByRole('button', { name: /AVIXA credentials that cover/ }).click();
  await page.getByRole('dialog').getByRole('checkbox', { name: /CTS-D/ }).uncheck();
  await page.getByRole('dialog').getByRole('checkbox', { name: /CTS-I/ }).uncheck();
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText(/AVoIP Foundations: no AVIXA coverage/)).toBeVisible();
  await expect(row.getByRole('button', { name: /AVIXA credentials that cover/ })).toContainText('None');
});

test('an admin sets what a course also counts as (Q-SYS Level Two counts Level One)', async ({ page }) => {
  await signInAs(page, 1004);
  await page.goto('/#/admin/courses');
  await page.locator('#co-search').fill('Q-SYS Level Two');
  const row = page.locator('tr', { hasText: 'Q-SYS Level Two' });
  await expect(row).toContainText('Also counts as: Q-SYS Level One');
  await row.getByRole('button', { name: 'Edit' }).click();
  const also = page.locator('#co-imp');
  await expect(also.getByRole('checkbox', { name: /Q-SYS Level One/ })).toBeChecked();
  await page.locator('#co-imp-filter').fill('level zero');
  await expect(also.getByRole('checkbox', { name: /Q-SYS Level One/ })).toBeVisible(); // ticked ones stay in view
  await expect(also.getByRole('checkbox', { name: /Dante/ })).toHaveCount(0); // filtered out
  await also.getByRole('checkbox', { name: /Q-SYS Level Zero/ }).check();
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(row).toContainText(/Also counts as: .*Q-SYS Level (One|Zero), Q-SYS Level (One|Zero)/);
  await row.getByRole('button', { name: 'Edit' }).click();
  await page.locator('#co-imp').getByRole('checkbox', { name: /Q-SYS Level Zero/ }).uncheck();
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(row).not.toContainText('Q-SYS Level Zero');
  await expect(row).toContainText('Also counts as: Q-SYS Level One');
});

test('a member suggests a missing course; an admin adds it from Suggestions and the member sees it was added', async ({ page, browser }) => {
  const name = `Tesira Fundamentals ${Date.now()}`;
  await signInAs(page, 1002);
  await page.getByRole('button', { name: 'Suggest a course' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Course name').fill(name);
  await dialog.getByLabel('Course website').fill('https://training.example.org/tesira');
  await dialog.getByLabel('Provider (optional)').fill('Shure');
  await dialog.getByLabel('Cost (optional)').fill('Free');
  await dialog.getByLabel('Credential track').selectOption({ label: 'HEx Audio' });
  await dialog.getByLabel('Core or elective?').selectOption('elective');
  await dialog.getByRole('button', { name: 'Send suggestion' }).click();
  await expect(page.getByText('Thanks! HETMA will review your suggestion.')).toBeVisible();
  const mine = page.locator('.suggest li', { hasText: name });
  await expect(mine).toContainText('Under review');

  const staff = await (await browser.newContext()).newPage();
  await signInAs(staff, 1004);
  await staff.goto('/#/admin/suggestions');
  const row = staff.locator('tr', { hasText: name });
  await expect(row).toContainText('HEx Audio · elective');
  await row.getByRole('button', { name: 'Add course' }).click();
  const form = staff.getByRole('dialog');
  await expect(form.locator('#co-name')).toHaveValue(name);
  await expect(form.locator('#co-prov option:checked')).toHaveText('Shure');
  await expect(form.getByLabel('HEx Audio')).toHaveValue('elective');
  await form.locator('#co-hours').fill('4');
  await form.getByRole('button', { name: 'Add course', exact: true }).click();
  await expect(staff.getByText(/Course added/)).toBeVisible();
  await staff.getByRole('button', { name: /^Added/ }).click();
  await expect(staff.locator('tr', { hasText: name })).toContainText(`as ${name}`);

  await page.reload();
  await expect(page.locator('.suggest li', { hasText: name })).toContainText('Added');
  await expect(page.locator('#cred-audio')).toContainText(name);
  // An admin can delete a suggestion (here, the one just handled); the course itself stays.
  await staff.locator('tr', { hasText: name }).getByRole('button', { name: /Delete suggestion/ }).click();
  await staff.getByRole('button', { name: 'Click again to delete' }).click();
  await expect(staff.getByText('Suggestion deleted.')).toBeVisible();
  await page.reload();
  await expect(page.locator('.suggest li', { hasText: name })).toHaveCount(0);
  await expect(page.locator('#cred-audio')).toContainText(name);
});

test('the members tab starts with totals', async ({ page }) => {
  await signInAs(page, 1004);
  await page.goto('/#/admin/members');
  const totals = page.getByRole('table', { name: 'Totals' });
  for (const h of ['Members', 'HEx Basic', 'HEx Networking', 'HEx Audio', 'CTS', 'CTS-D', 'CTS-I', 'ANP']) await expect(totals.getByRole('columnheader', { name: h, exact: true })).toBeVisible();
  await expect(totals.locator('td').first()).toHaveText(/^[1-9]\d*$/);
});
