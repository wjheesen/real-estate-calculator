import { expect, test, type Page } from '@playwright/test';
import JSZip from 'jszip';

const now = '2026-01-01T00:00:00.000Z';
const propertyHeader = 'id,portfolioId,name,description,createdAt,updatedAt,ownershipStatus,purchasePrice,existingLoanBalance,sellingCostsPercentage,rehabCosts,closingCosts,downPayment,usePercentageForDownPayment,financeRehabAndClosing,interestRate,termYears,paymentsPerYear,existingMonthlyPI,insuranceCost,propertyTaxes,mortgageInsurance,usePercentageForMortgageInsurance,monthlyHOA,monthlyUtilities,rentalIncomeMode,expectedRentalIncome,nightlyRate,occupancyRatePercentage,operatingExpenses,usePercentageForOpex,capitalExpenditures,usePercentageForCapex,appreciationRate,plannedHoldPeriodYears,scheduleEDeductibleAmount,rentalUsePercentage';
const budgetHeader = 'section,position,id,name,description,amount,grossIncome,useTwoWeekPayStub,anticipatedMortgageRate,anticipatedMortgageTermYears,createdAt,updatedAt';

async function oracleAFixtureZip(): Promise<Buffer> {
  const zip = new JSZip();
  zip.file('metadata.json', JSON.stringify({
    schemaVersion: 2,
    appVersion: '0.0.0',
    exportedAt: now,
    includeCalculatedFigures: false,
  }));
  zip.file('portfolios.csv', [
    'id,name,description,createdAt,updatedAt',
    `1,Primary Plan,,${now},${now}`,
    `2,Rental Plan,,${now},${now}`,
    '',
  ].join('\r\n'));

  // Portfolio 1: Oracle A primary home ($400k, $200k down, 6%/30yr, taxes $4800, ins $1200, HOA $100, util $300, rent $0)
  const propA = [
    10, 1, 'Primary Home', '', now, now, 'to_be_purchased',
    400000, '', 6,
    0, 0, 200000, 'false', 'false',
    6, 30, 12, '',
    1200, 4800, 0, 'false',
    100, 300, 'long_term', 0, '', '',
    10, 'true', 5, 'true',
    3, 10, 0, 0,
  ].join(',');

  // Portfolio 2: Similar home with $2,500/mo rental income for comparison
  const propB = [
    11, 2, 'Rental Home', '', now, now, 'to_be_purchased',
    400000, '', 6,
    0, 0, 200000, 'false', 'false',
    6, 30, 12, '',
    1200, 4800, 0, 'false',
    100, 300, 'long_term', 2500, '', '',
    10, 'true', 5, 'true',
    3, 10, 300000, 100,
  ].join(',');

  zip.file('properties.csv', [propertyHeader, propA, propB, ''].join('\r\n'));

  // Oracle A budget: $5,000/mo net ($60,000/yr gross, no deductions) and $2,500/mo living expenses
  zip.file('budget.csv', [
    budgetHeader,
    `BASIC,,,,,,60000,false,6.5,30,${now},${now}`,
    'MONTHLY_EXPENSES,0,1,Living,,2500,,,,,,',
    '',
  ].join('\r\n'));

  zip.file('settings.csv', [
    'interestRate,downPaymentPercentage,termInYears,paymentsPerYear,operatingExpensesPercentage,'
      + 'capitalExpendituresPercentage,mortgageInsuranceRatePercentage,appreciationPercentage,'
      + 'plannedHoldPeriodYears,sellingCostsPercentage,defaultStrOccupancyPercentage,'
      + 'annualIncomeGrowthPercentage,annualInflationPercentage,annualRentGrowthPercentage,themeMode',
    '6.5,20,30,12,10,5,0.5,3,10,6,65,3,2.5,2.5,light',
    '',
  ].join('\r\n'));

  return Buffer.from(await zip.generateAsync({ type: 'uint8array' }));
}

async function importZip(page: Page, buffer: Buffer): Promise<void> {
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  const chooserEvent = page.waitForEvent('filechooser');
  await page.getByRole('dialog', { name: 'Replace saved planner data?' })
    .getByRole('button', { name: 'Choose ZIP file' }).click();
  await (await chooserEvent).setFiles({ name: 'oracle-a.zip', mimeType: 'application/zip', buffer });
  await expect(page.getByText('Backup restored.', { exact: true })).toBeVisible();
}

test('projects Oracle A milestones and table, switches Real vs Nominal without mutating Settings, overlays comparison, and fits 375px', async ({ page }) => {
  await page.goto('/portfolios');
  await importZip(page, await oracleAFixtureZip());

  await page.goto('/portfolio/1');
  await expect(page.getByRole('heading', { name: 'Primary Plan', level: 1 })).toBeVisible();

  const panel = page.locator('app-portfolio-future-affordability');
  await expect(panel.getByText('Future affordability')).toBeVisible();
  await expect(panel.getByLabel('Future affordability milestones')).toBeVisible();
  await expect(panel.locator('app-cartesian-chart canvas')).toBeVisible();

  // Open year-by-year table and verify Oracle A Year 10 in Today's dollars vs Nominal dollars
  await panel.getByText('Year-by-year values').click();
  const table = panel.getByRole('table', { name: 'Monthly budget fit by year' });
  const year10Row = table.getByRole('row', { name: /^Year 10\b/ });
  await expect(year10Row).toContainText('+$912.59');

  await panel.getByRole('radio', { name: 'Nominal dollars', exact: true }).click();
  await expect(year10Row).toContainText('+$1,168.19');

  // Edit local growth controls and confirm global Settings remain unchanged
  await panel.getByRole('spinbutton', { name: 'Income growth (%)' }).fill('5');
  await panel.getByRole('spinbutton', { name: 'Property expense growth (%)' }).fill('4');
  await expect(year10Row).not.toContainText('+$1,168.19');

  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const settingsDialog = page.getByRole('dialog', { name: 'Settings' });
  await expect(settingsDialog.getByRole('spinbutton', { name: 'Annual income growth' })).toHaveValue('3');
  await expect(settingsDialog.getByRole('spinbutton', { name: 'Annual inflation / living-expense growth' })).toHaveValue('2.5');
  await expect(settingsDialog.getByRole('spinbutton', { name: 'Annual rent growth' })).toHaveValue('2.5');
  await settingsDialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(settingsDialog).toBeHidden();

  // Reset local controls and verify 375px layout before comparison
  await panel.getByRole('button', { name: 'Reset to defaults', exact: true }).click();
  await expect(year10Row).toContainText('+$912.59');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);

  // Select comparison portfolio and verify overlay columns + milestone B values
  await page.getByRole('combobox', { name: 'Compare with' }).click();
  await page.getByRole('option', { name: 'Rental Plan', exact: true }).click();

  await expect(table.getByRole('columnheader', { name: 'Rental Plan', exact: true })).toBeVisible();
  await expect(table.getByRole('columnheader', { name: 'Difference (B − A)', exact: true })).toBeVisible();
  const milestones = panel.getByLabel('Future affordability milestones');
  await expect(milestones).toContainText('Rental Plan');
  await expect(milestones).toContainText('Difference (B − A)');

  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
});

test('shows Set Budget callout and omits chart when no budget is configured', async ({ page }) => {
  await page.goto('/portfolio/1');
  await expect(page.getByRole('heading', { name: 'My Portfolio', level: 1 })).toBeVisible();

  const panel = page.locator('app-portfolio-future-affordability');
  // Panel starts collapsed when no budget is configured; expand it to verify the callout
  await panel.getByRole('button', { name: /Future affordability/ }).click();
  await expect(panel.getByText('Set up your budget to project future affordability.')).toBeVisible();
  await expect(panel.getByRole('link', { name: 'Set Budget' })).toHaveAttribute('href', '/budget');
  await expect(panel.locator('app-cartesian-chart')).toHaveCount(0);
  await expect(panel.getByRole('table', { name: 'Monthly budget fit by year' })).toHaveCount(0);
});
