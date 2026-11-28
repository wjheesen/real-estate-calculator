import type { BudgetInputs, PlannerProperty } from '../../models/planner-records';
import type { OwnedInputs, PurchaseInputs } from '../../models/property-inputs';
import { calculateBudget } from '../budget/budget-calculator';
import { amortizeLoan } from '../calculator/amortization';
import { calculatePropertyResults } from '../calculator/real-estate-calculator';

export interface AffordabilityAssumptions {
  readonly incomeGrowthPct: number;
  readonly inflationPct: number;
  readonly rentGrowthPct: number;
  readonly propertyExpenseGrowthPct: number | null;
  readonly horizonYears: number;
}

export interface FutureAffordabilityRow {
  readonly year: number;
  readonly netIncomeNominal: number;
  readonly nonHousingNominal: number;
  readonly availableForHousingNominal: number;
  readonly rentalIncomeNominal: number;
  readonly fixedDebtNominal: number;
  readonly variablePropertyExpensesNominal: number;
  readonly portfolioCashFlowNominal: number;
  readonly monthlyBudgetFitNominal: number;
  readonly monthlyBudgetFitReal: number;
  readonly deflator: number;
}

export interface FutureAffordabilityProjection {
  readonly hasBudgetBaseline: boolean;
  readonly rows: readonly FutureAffordabilityRow[];
  readonly milestones: readonly FutureAffordabilityRow[];
  readonly breakEvenYear: number | null;
  readonly invalidPropertyIds: readonly number[];
}

export const AFFORDABILITY_RATE_MIN = -50;
export const AFFORDABILITY_RATE_MAX = 50;
export const AFFORDABILITY_HORIZON_MIN = 1;
export const AFFORDABILITY_HORIZON_MAX = 50;
export const AFFORDABILITY_HORIZON_OPTIONS = [5, 10, 15, 20, 30] as const;

const ACTIVE_DEBT_EPSILON = 1e-6;

function isValidRate(value: number): boolean {
  return typeof value === 'number' && Number.isFinite(value)
    && value >= AFFORDABILITY_RATE_MIN && value <= AFFORDABILITY_RATE_MAX;
}

function validateAssumptions(assumptions: AffordabilityAssumptions): void {
  if (!isValidRate(assumptions.incomeGrowthPct)) {
    throw new RangeError('Income growth must be between -50% and 50%.');
  }
  if (!isValidRate(assumptions.inflationPct)) {
    throw new RangeError('Inflation must be between -50% and 50%.');
  }
  if (!isValidRate(assumptions.rentGrowthPct)) {
    throw new RangeError('Rent growth must be between -50% and 50%.');
  }
  if (assumptions.propertyExpenseGrowthPct !== null && !isValidRate(assumptions.propertyExpenseGrowthPct)) {
    throw new RangeError('Property expense growth must be between -50% and 50%.');
  }
  const { horizonYears } = assumptions;
  if (typeof horizonYears !== 'number' || !Number.isInteger(horizonYears)
    || horizonYears < AFFORDABILITY_HORIZON_MIN || horizonYears > AFFORDABILITY_HORIZON_MAX) {
    throw new RangeError('Horizon must be a whole number between 1 and 50 years.');
  }
}

interface ProjectedProperty {
  readonly initialLoanBalanceUSD: number;
  readonly balancesByYear: readonly number[];
  readonly monthlyFixedDebtUSD: number;
  readonly monthlyRent0USD: number;
  readonly opexRate: number;
  readonly capexRate: number;
  readonly fixedVariable0USD: number;
}

function prepareOperatingProperty(
  raw: PurchaseInputs | OwnedInputs,
  horizonYears: number,
  result: Extract<ReturnType<typeof calculatePropertyResults>, { readonly kind: 'operating' }>,
): ProjectedProperty {
  const balancesByYear: number[] = [result.initialLoanBalanceUSD];
  if (result.initialLoanBalanceUSD > 0) {
    const purchasing = raw.ownershipStatus === 'to_be_purchased';
    const schedule = amortizeLoan({
      balanceUSD: result.initialLoanBalanceUSD,
      annualRatePercentage: raw.interestRate ?? 0,
      termYears: raw.termYears ?? result.holdYears,
      paymentsPerYear: purchasing ? raw.paymentsPerYear : 12,
      projectionYears: horizonYears,
      existingPaymentUSD: purchasing ? undefined : raw.existingMonthlyPI,
    });
    for (const year of schedule.years) balancesByYear.push(year.endingBalanceUSD);
  } else {
    for (let y = 1; y <= horizonYears; y++) balancesByYear.push(0);
  }

  return {
    initialLoanBalanceUSD: result.initialLoanBalanceUSD,
    balancesByYear,
    monthlyFixedDebtUSD: result.monthlyPrincipalAndInterestUSD + result.monthlyMortgageInsuranceUSD,
    monthlyRent0USD: result.monthlyRentalIncomeUSD,
    opexRate: raw.usePercentageForOpex ? raw.operatingExpenses / 100 : 0,
    capexRate: raw.usePercentageForCapex ? raw.capitalExpenditures / 100 : 0,
    fixedVariable0USD: result.monthlyPropertyTaxesUSD
      + result.monthlyInsuranceUSD
      + result.monthlyHoaUSD
      + result.monthlyUtilitiesUSD
      + (raw.usePercentageForOpex ? 0 : raw.operatingExpenses)
      + (raw.usePercentageForCapex ? 0 : raw.capitalExpenditures),
  };
}

export function projectFutureAffordability(
  portfolioId: number,
  properties: readonly PlannerProperty[],
  budget: BudgetInputs | null,
  assumptions: AffordabilityAssumptions,
): FutureAffordabilityProjection {
  validateAssumptions(assumptions);

  const invalidPropertyIds: number[] = [];
  const prepared: ProjectedProperty[] = [];

  for (const property of properties) {
    if (property.portfolioId !== portfolioId) continue;
    const result = calculatePropertyResults(property);
    if (result.kind === 'invalid') {
      invalidPropertyIds.push(property.id);
    } else if (result.kind === 'operating' && property.ownershipStatus !== 'selling') {
      prepared.push(prepareOperatingProperty(property, assumptions.horizonYears, result));
    }
  }

  if (budget === null) {
    return {
      hasBudgetBaseline: false,
      rows: [],
      milestones: [],
      breakEvenYear: null,
      invalidPropertyIds,
    };
  }

  const { monthlyNet, monthlyLiving } = calculateBudget(budget);
  const gInc = assumptions.incomeGrowthPct / 100;
  const gInf = assumptions.inflationPct / 100;
  const gRent = assumptions.rentGrowthPct / 100;
  const gProp = (assumptions.propertyExpenseGrowthPct ?? assumptions.inflationPct) / 100;

  const rows: FutureAffordabilityRow[] = [];
  let breakEvenYear: number | null = null;

  for (let year = 0; year <= assumptions.horizonYears; year++) {
    const incFactor = Math.pow(1 + gInc, year);
    const deflator = Math.pow(1 + gInf, year);
    const rentFactor = Math.pow(1 + gRent, year);
    const propFactor = Math.pow(1 + gProp, year);

    const netIncomeNominal = monthlyNet * incFactor;
    const nonHousingNominal = monthlyLiving * deflator;
    const availableForHousingNominal = netIncomeNominal - nonHousingNominal;

    let rentalIncomeNominal = 0;
    let fixedDebtNominal = 0;
    let variablePropertyExpensesNominal = 0;
    let portfolioCashFlowNominal = 0;

    for (const item of prepared) {
      const debtActive = item.initialLoanBalanceUSD > 0 && item.balancesByYear[year] > ACTIVE_DEBT_EPSILON;
      const debtY = debtActive ? item.monthlyFixedDebtUSD : 0;
      const rentY = item.monthlyRent0USD * rentFactor;
      const pctCostsY = (item.opexRate + item.capexRate) * rentY;
      const fixedY = item.fixedVariable0USD * propFactor;
      const varExpY = pctCostsY + fixedY;

      rentalIncomeNominal += rentY;
      fixedDebtNominal += debtY;
      variablePropertyExpensesNominal += varExpY;
      portfolioCashFlowNominal += rentY - debtY - varExpY;
    }

    const monthlyBudgetFitNominal = availableForHousingNominal + portfolioCashFlowNominal;
    const monthlyBudgetFitReal = monthlyBudgetFitNominal / deflator;

    if (breakEvenYear === null && monthlyBudgetFitNominal >= 0) {
      breakEvenYear = year;
    }

    rows.push({
      year,
      netIncomeNominal,
      nonHousingNominal,
      availableForHousingNominal,
      rentalIncomeNominal,
      fixedDebtNominal,
      variablePropertyExpensesNominal,
      portfolioCashFlowNominal,
      monthlyBudgetFitNominal,
      monthlyBudgetFitReal,
      deflator,
    });
  }

  const milestoneYears = new Set<number>([0]);
  if (5 < assumptions.horizonYears) milestoneYears.add(5);
  milestoneYears.add(assumptions.horizonYears);
  const milestones = [...milestoneYears].sort((a, b) => a - b).map((year) => rows[year]);

  return {
    hasBudgetBaseline: true,
    rows,
    milestones,
    breakEvenYear,
    invalidPropertyIds,
  };
}
