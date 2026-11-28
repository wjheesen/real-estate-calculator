import type { BudgetInputs, PlannerProperty } from '../../models/planner-records';
import { DEFAULT_PLANNER_SETTINGS } from '../../models/planner-settings';
import { calculateBudget, emptyBudget } from '../budget/budget-calculator';
import { roundToHundredth } from '../calculator/real-estate-calculator';
import {
  projectFutureAffordability,
  type AffordabilityAssumptions,
} from './future-affordability';
import { aggregatePortfolio } from './portfolio-aggregator';

const timestamps = { createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' };

function makeBudget(monthlyNet: number, monthlyLiving: number, benchmarkMonthly = 0): BudgetInputs {
  return {
    ...emptyBudget(DEFAULT_PLANNER_SETTINGS),
    grossIncome: monthlyNet * 12,
    useTwoWeekPayStub: false,
    monthlyExpenses: monthlyLiving > 0 ? [{ id: 1, name: 'Living', amount: monthlyLiving }] : [],
    monthlyHousingExpenses: benchmarkMonthly > 0 ? [{ id: 2, name: 'Benchmark', amount: benchmarkMonthly }] : [],
  };
}

const oracleAProperty: PlannerProperty = {
  ...timestamps,
  id: 1,
  portfolioId: 1,
  name: 'Primary home',
  ownershipStatus: 'to_be_purchased',
  purchasePrice: 400000,
  rehabCosts: 0,
  closingCosts: 0,
  downPayment: 200000,
  usePercentageForDownPayment: false,
  financeRehabAndClosing: false,
  interestRate: 6,
  termYears: 30,
  paymentsPerYear: 12,
  mortgageInsurance: 0,
  usePercentageForMortgageInsurance: false,
  propertyTaxes: 4800,
  insuranceCost: 1200,
  monthlyHOA: 100,
  monthlyUtilities: 300,
  rentalIncomeMode: 'long_term',
  expectedRentalIncome: 0,
  operatingExpenses: 10,
  usePercentageForOpex: true,
  capitalExpenditures: 5,
  usePercentageForCapex: true,
  appreciationRate: 3,
  plannedHoldPeriodYears: 10,
  sellingCostsPercentage: 6,
  scheduleEDeductibleAmount: 0,
  rentalUsePercentage: 0,
};

const oracleBOwnedProperty: PlannerProperty = {
  ...timestamps,
  id: 2,
  portfolioId: 2,
  name: 'Owned rental',
  ownershipStatus: 'already_owned',
  purchasePrice: 250000,
  rehabCosts: 0,
  existingLoanBalance: 60000,
  interestRate: 0,
  termYears: 5,
  mortgageInsurance: 600,
  propertyTaxes: 2400,
  insuranceCost: 1200,
  monthlyHOA: 0,
  monthlyUtilities: 0,
  rentalIncomeMode: 'long_term',
  expectedRentalIncome: 2000,
  operatingExpenses: 10,
  usePercentageForOpex: true,
  capitalExpenditures: 100,
  usePercentageForCapex: false,
  appreciationRate: 3,
  plannedHoldPeriodYears: 10,
  sellingCostsPercentage: 6,
  scheduleEDeductibleAmount: 200000,
  rentalUsePercentage: 100,
};

const oracleBSellingProperty: PlannerProperty = {
  ...timestamps,
  id: 3,
  portfolioId: 2,
  name: 'Sold home',
  ownershipStatus: 'selling',
  purchasePrice: 300000,
  existingLoanBalance: 0,
  sellingCostsPercentage: 6,
};

const oracleCProperty: PlannerProperty = {
  ...oracleBOwnedProperty,
  id: 4,
  portfolioId: 3,
  name: 'Owned rental early payoff',
  existingMonthlyPI: 1500,
};

describe('projectFutureAffordability', () => {
  it('matches Oracle A to the cent with default and overridden property expense growth', () => {
    const budget = makeBudget(5000, 2500, 750); // benchmark housing must be ignored
    const baseAssumptions: AffordabilityAssumptions = {
      incomeGrowthPct: 3,
      inflationPct: 2.5,
      rentGrowthPct: 2.5,
      propertyExpenseGrowthPct: null,
      horizonYears: 10,
    };

    const defaultResult = projectFutureAffordability(1, [oracleAProperty], budget, baseAssumptions);
    expect(defaultResult.hasBudgetBaseline).toBeTrue();
    expect(defaultResult.rows.length).toBe(11);
    expect(defaultResult.milestones.map((m) => m.year)).toEqual([0, 5, 10]);
    expect(defaultResult.breakEvenYear).toBe(0);

    const expectRow = (
      result: typeof defaultResult,
      year: number,
      cf: number,
      fitNom: number,
      fitReal: number,
    ) => {
      const row = result.rows[year];
      expect(roundToHundredth(row.portfolioCashFlowNominal)).toBe(cf);
      expect(roundToHundredth(row.monthlyBudgetFitNominal)).toBe(fitNom);
      expect(roundToHundredth(row.monthlyBudgetFitReal)).toBe(fitReal);
    };

    expectRow(defaultResult, 0, -2099.10, 400.90, 400.90);
    expectRow(defaultResult, 5, -2217.37, 750.48, 663.32);
    expectRow(defaultResult, 10, -2351.18, 1168.19, 912.59);

    const overrideResult = projectFutureAffordability(1, [oracleAProperty], budget, {
      ...baseAssumptions,
      propertyExpenseGrowthPct: 4.0,
    });
    expectRow(overrideResult, 0, -2099.10, 400.90, 400.90);
    expectRow(overrideResult, 5, -2294.09, 673.76, 595.51);
    expectRow(overrideResult, 10, -2531.32, 988.05, 771.86);

    // Year-0 parity with aggregatePortfolio
    const summary = aggregatePortfolio(1, [oracleAProperty], calculateBudget(budget).monthlyAvailable);
    expect(defaultResult.rows[0].portfolioCashFlowNominal).toBeCloseTo(summary.monthlyCashFlowUSD, 9);
    expect(defaultResult.rows[0].monthlyBudgetFitNominal).toBeCloseTo(summary.monthlyBudgetFitUSD!, 9);
  });

  it('matches Oracle B to the cent with Year-5 payoff drop-off and Selling ignored', () => {
    const budget = makeBudget(4000, 2000);
    const properties = [oracleBOwnedProperty, oracleBSellingProperty];
    const assumptions: AffordabilityAssumptions = {
      incomeGrowthPct: 3,
      inflationPct: 2.5,
      rentGrowthPct: 4,
      propertyExpenseGrowthPct: null,
      horizonYears: 10,
    };

    const result = projectFutureAffordability(2, properties, budget, assumptions);
    expect(roundToHundredth(result.rows[0].portfolioCashFlowNominal)).toBe(350.00);
    expect(roundToHundredth(result.rows[0].monthlyBudgetFitNominal)).toBe(2350.00);
    expect(roundToHundredth(result.rows[0].monthlyBudgetFitReal)).toBe(2350.00);

    expect(roundToHundredth(result.rows[4].portfolioCashFlowNominal)).toBe(614.22);
    expect(roundToHundredth(result.rows[4].monthlyBudgetFitNominal)).toBe(2908.63);
    expect(roundToHundredth(result.rows[4].monthlyBudgetFitReal)).toBe(2635.07);
    expect(result.rows[4].fixedDebtNominal).toBe(1050);

    expect(roundToHundredth(result.rows[5].portfolioCashFlowNominal)).toBe(1737.41);
    expect(roundToHundredth(result.rows[5].monthlyBudgetFitNominal)).toBe(4111.69);
    expect(roundToHundredth(result.rows[5].monthlyBudgetFitReal)).toBe(3634.14);
    expect(result.rows[5].fixedDebtNominal).toBe(0);

    expect(roundToHundredth(result.rows[10].portfolioCashFlowNominal)).toBe(2152.41);
    expect(roundToHundredth(result.rows[10].monthlyBudgetFitNominal)).toBe(4967.90);
    expect(roundToHundredth(result.rows[10].monthlyBudgetFitReal)).toBe(3880.92);

    // Selling-only portfolio contributes $0 in every year
    const sellingOnly = projectFutureAffordability(2, [oracleBSellingProperty], budget, assumptions);
    for (const row of sellingOnly.rows) {
      expect(row.portfolioCashFlowNominal).toBe(0);
      expect(row.fixedDebtNominal).toBe(0);
      expect(row.rentalIncomeNominal).toBe(0);
      expect(row.variablePropertyExpensesNominal).toBe(0);
    }

    // Year-0 parity with aggregatePortfolio
    const summary = aggregatePortfolio(2, properties, calculateBudget(budget).monthlyAvailable);
    expect(result.rows[0].portfolioCashFlowNominal).toBeCloseTo(summary.monthlyCashFlowUSD, 9);
    expect(result.rows[0].monthlyBudgetFitNominal).toBeCloseTo(summary.monthlyBudgetFitUSD!, 9);
  });

  it('matches Oracle C to the cent with custom existingMonthlyPI early payoff drop-off', () => {
    const budget = makeBudget(4000, 2000);
    const assumptions: AffordabilityAssumptions = {
      incomeGrowthPct: 3,
      inflationPct: 2.5,
      rentGrowthPct: 4,
      propertyExpenseGrowthPct: null,
      horizonYears: 10,
    };

    const result = projectFutureAffordability(3, [oracleCProperty], budget, assumptions);
    expect(roundToHundredth(result.rows[0].portfolioCashFlowNominal)).toBe(-150.00);
    expect(roundToHundredth(result.rows[0].monthlyBudgetFitNominal)).toBe(1850.00);
    expect(roundToHundredth(result.rows[0].monthlyBudgetFitReal)).toBe(1850.00);

    expect(roundToHundredth(result.rows[3].portfolioCashFlowNominal)).toBe(44.00);
    expect(roundToHundredth(result.rows[3].monthlyBudgetFitNominal)).toBe(2261.13);
    expect(roundToHundredth(result.rows[3].monthlyBudgetFitReal)).toBe(2099.68);
    expect(result.rows[3].fixedDebtNominal).toBe(1550);

    expect(roundToHundredth(result.rows[4].portfolioCashFlowNominal)).toBe(1664.22);
    expect(roundToHundredth(result.rows[4].monthlyBudgetFitNominal)).toBe(3958.63);
    expect(roundToHundredth(result.rows[4].monthlyBudgetFitReal)).toBe(3586.32);
    expect(result.rows[4].fixedDebtNominal).toBe(0);

    const summary = aggregatePortfolio(3, [oracleCProperty], calculateBudget(budget).monthlyAvailable);
    expect(result.rows[0].portfolioCashFlowNominal).toBeCloseTo(summary.monthlyCashFlowUSD, 9);
    expect(result.rows[0].monthlyBudgetFitNominal).toBeCloseTo(summary.monthlyBudgetFitUSD!, 9);
  });

  it('handles absent budget vs configured-zero budget and reports invalid properties', () => {
    const assumptions: AffordabilityAssumptions = {
      incomeGrowthPct: 3,
      inflationPct: 2.5,
      rentGrowthPct: 2.5,
      propertyExpenseGrowthPct: null,
      horizonYears: 10,
    };
    const invalidProp = { ...oracleAProperty, id: 99, purchasePrice: 0 };

    const absent = projectFutureAffordability(1, [oracleAProperty, invalidProp], null, assumptions);
    expect(absent.hasBudgetBaseline).toBeFalse();
    expect(absent.rows).toEqual([]);
    expect(absent.milestones).toEqual([]);
    expect(absent.breakEvenYear).toBeNull();
    expect(absent.invalidPropertyIds).toEqual([99]);

    const zeroBudget = makeBudget(0, 0);
    const configuredZero = projectFutureAffordability(1, [oracleAProperty, invalidProp], zeroBudget, assumptions);
    expect(configuredZero.hasBudgetBaseline).toBeTrue();
    expect(configuredZero.rows.length).toBe(11);
    expect(configuredZero.rows[0].availableForHousingNominal).toBe(0);
    expect(roundToHundredth(configuredZero.rows[0].monthlyBudgetFitNominal)).toBe(-2099.10);
    expect(configuredZero.invalidPropertyIds).toEqual([99]);
  });

  it('handles -50% negative growth and inflation without division by zero, and rejects out-of-range assumptions', () => {
    const budget = makeBudget(5000, 2000);
    const result = projectFutureAffordability(1, [oracleAProperty], budget, {
      incomeGrowthPct: -50,
      inflationPct: -50,
      rentGrowthPct: -50,
      propertyExpenseGrowthPct: -50,
      horizonYears: 5,
    });
    expect(result.rows.length).toBe(6);
    expect(result.rows[5].deflator).toBeCloseTo(Math.pow(0.5, 5), 12);
    expect(Number.isFinite(result.rows[5].monthlyBudgetFitReal)).toBeTrue();

    const valid: AffordabilityAssumptions = {
      incomeGrowthPct: 3, inflationPct: 2.5, rentGrowthPct: 2.5, propertyExpenseGrowthPct: null, horizonYears: 10,
    };
    for (const bad of [
      { ...valid, incomeGrowthPct: -50.1 },
      { ...valid, inflationPct: 50.1 },
      { ...valid, rentGrowthPct: NaN },
      { ...valid, propertyExpenseGrowthPct: 51 },
      { ...valid, horizonYears: 0 },
      { ...valid, horizonYears: 51 },
      { ...valid, horizonYears: 5.5 },
    ]) {
      expect(() => projectFutureAffordability(1, [], budget, bad)).toThrowError(RangeError);
    }
  });

  it('de-duplicates milestones at H=5 and H=1, computes breakEvenYear for 0, later year, and null, and drops biweekly debt on payoff', () => {
    const base: AffordabilityAssumptions = {
      incomeGrowthPct: 5,
      inflationPct: 0,
      rentGrowthPct: 0,
      propertyExpenseGrowthPct: 0,
      horizonYears: 5,
    };

    const h5 = projectFutureAffordability(1, [], makeBudget(1000, 500), base);
    expect(h5.milestones.map((m) => m.year)).toEqual([0, 5]);
    expect(h5.breakEvenYear).toBe(0);

    const h1 = projectFutureAffordability(1, [], makeBudget(1000, 500), { ...base, horizonYears: 1 });
    expect(h1.milestones.map((m) => m.year)).toEqual([0, 1]);

    // Starts in deficit ($1000 - $1100 = -$100), crosses >= 0 at Year 2 ($1000 * 1.05^2 = $1102.50)
    const laterBreakEven = projectFutureAffordability(1, [], makeBudget(1000, 1100), base);
    expect(laterBreakEven.breakEvenYear).toBe(2);

    // Never breaks even within horizon
    const neverBreakEven = projectFutureAffordability(1, [], makeBudget(1000, 2000), base);
    expect(neverBreakEven.breakEvenYear).toBeNull();

    // Biweekly purchase (paymentsPerYear = 26): $60,000 at 0% over 3 years => paid off at Year 3
    const biweeklyPurchase: PlannerProperty = {
      ...oracleAProperty,
      id: 10,
      portfolioId: 10,
      purchasePrice: 100000,
      downPayment: 40000,
      interestRate: 0,
      termYears: 3,
      paymentsPerYear: 26,
      propertyTaxes: 0,
      insuranceCost: 0,
      monthlyHOA: 0,
      monthlyUtilities: 0,
    };
    const biweeklyResult = projectFutureAffordability(10, [biweeklyPurchase], makeBudget(3000, 1000), {
      incomeGrowthPct: 0,
      inflationPct: 0,
      rentGrowthPct: 0,
      propertyExpenseGrowthPct: 0,
      horizonYears: 5,
    });
    expect(biweeklyResult.rows[2].fixedDebtNominal).toBeCloseTo(60000 / 36, 9);
    expect(biweeklyResult.rows[3].fixedDebtNominal).toBe(0);
    expect(biweeklyResult.rows[5].fixedDebtNominal).toBe(0);
  });
});
