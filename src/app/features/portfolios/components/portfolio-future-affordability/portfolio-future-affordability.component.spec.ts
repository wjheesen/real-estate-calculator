import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { provideRouter } from '@angular/router';
import { SettingsStore } from '../../../../core/state/settings.store';
import type { BudgetInputs, PlannerProperty } from '../../../../models/planner-records';
import { DEFAULT_PLANNER_SETTINGS, type PlannerPreferences } from '../../../../models/planner-settings';
import { emptyBudget } from '../../../budget/budget-calculator';
import { PortfolioFutureAffordabilityComponent } from './portfolio-future-affordability.component';

const timestamps = { createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' };

const oracleABudget: BudgetInputs = {
  ...emptyBudget(DEFAULT_PLANNER_SETTINGS),
  grossIncome: 60000,
  useTwoWeekPayStub: false,
  monthlyExpenses: [{ id: 1, name: 'Living', amount: 2500 }],
};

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

const secondaryRental: PlannerProperty = {
  ...oracleAProperty,
  id: 2,
  portfolioId: 2,
  name: 'Cash-flowing rental',
  expectedRentalIncome: 3000,
};

describe('PortfolioFutureAffordabilityComponent', () => {
  let settingsSignal: ReturnType<typeof signal<Readonly<PlannerPreferences>>>;
  let saveSpy: jasmine.Spy;

  function setup(inputs: {
    budget: BudgetInputs | null;
    secondary?: { id: number; name: string };
    properties?: readonly PlannerProperty[];
  }) {
    settingsSignal = signal<Readonly<PlannerPreferences>>(DEFAULT_PLANNER_SETTINGS);
    saveSpy = jasmine.createSpy('save').and.resolveTo();

    TestBed.configureTestingModule({
      providers: [
        provideNoopAnimations(),
        provideRouter([]),
        {
          provide: SettingsStore,
          useValue: {
            settings: settingsSignal.asReadonly(),
            save: saveSpy,
          },
        },
      ],
    });

    const fixture = TestBed.createComponent(PortfolioFutureAffordabilityComponent);
    fixture.componentRef.setInput('primary', { id: 1, name: 'Primary Plan' });
    fixture.componentRef.setInput('secondary', inputs.secondary);
    fixture.componentRef.setInput('properties', inputs.properties ?? [oracleAProperty, secondaryRental]);
    fixture.componentRef.setInput('budget', inputs.budget);
    fixture.detectChanges();
    return fixture;
  }

  it('renders the Set Budget callout and omits controls, chart, and table when no budget is configured', () => {
    const fixture = setup({ budget: null });
    const el = fixture.nativeElement as HTMLElement;

    expect(el.textContent).toContain('Set up your budget to project future affordability.');
    const link = el.querySelector('a[href="/budget"]');
    expect(link?.textContent?.trim()).toBe('Set Budget');
    expect(el.querySelector('form')).toBeNull();
    expect(el.querySelector('app-cartesian-chart')).toBeNull();
    expect(el.querySelector('table')).toBeNull();
  });

  it('toggles Real vs Nominal on Year 10 table values, keeps last valid projection on invalid input, resets cleanly, and never mutates SettingsStore', () => {
    const fixture = setup({ budget: oracleABudget });
    const el = fixture.nativeElement as HTMLElement;
    const comp = fixture.componentInstance as unknown as {
      form: {
        controls: {
          incomeGrowthPct: { setValue(v: number | null): void; markAsDirty(): void; markAsTouched(): void };
          propertyExpenseGrowthPct: { setValue(v: number | null): void };
        };
      };
      horizonYears: { set(v: number): void };
      basis: { set(v: 'real' | 'nominal'): void };
      resetToDefaults(): void;
    };

    const year10Cell = () => {
      const rows = Array.from(el.querySelectorAll('tbody tr'));
      const row = rows.find((tr) => tr.querySelector('th')?.textContent?.trim() === 'Year 10');
      return row?.querySelector('td')?.textContent?.trim();
    };

    // Default: Today's dollars (Real)
    expect(year10Cell()).toBe('+$912.59');

    // Switch to Nominal dollars
    const nominalBtn = Array.from(el.querySelectorAll('mat-button-toggle button'))
      .find((btn) => btn.textContent?.trim() === 'Nominal dollars') as HTMLButtonElement;
    nominalBtn.click();
    fixture.detectChanges();
    expect(year10Cell()).toBe('+$1,168.19');

    // Invalid input keeps last valid projection and shows error notice
    comp.form.controls.incomeGrowthPct.setValue(75);
    comp.form.controls.incomeGrowthPct.markAsDirty();
    comp.form.controls.incomeGrowthPct.markAsTouched();
    fixture.detectChanges();
    expect(el.textContent).toContain('Showing last valid projection.');
    expect(el.querySelector('mat-error')?.textContent).toContain('-50 to 50');
    expect(year10Cell()).toBe('+$1,168.19');

    // Valid override updates projection, then Reset restores defaults and Today's dollars
    comp.form.controls.incomeGrowthPct.setValue(3);
    comp.form.controls.propertyExpenseGrowthPct.setValue(4);
    fixture.detectChanges();
    expect(year10Cell()).toBe('+$988.05');

    comp.horizonYears.set(20);
    fixture.detectChanges();
    expect(el.querySelectorAll('tbody tr').length).toBe(21);

    const resetBtn = Array.from(el.querySelectorAll('button'))
      .find((btn) => btn.textContent?.trim() === 'Reset to defaults') as HTMLButtonElement;
    resetBtn.click();
    fixture.detectChanges();
    expect(el.querySelectorAll('tbody tr').length).toBe(11);
    expect(year10Cell()).toBe('+$912.59');
    expect(saveSpy).not.toHaveBeenCalled();
  });

  it('renders comparison columns and milestone B values when secondary portfolio is provided', () => {
    const fixture = setup({
      budget: oracleABudget,
      secondary: { id: 2, name: 'Rental Plan' },
    });
    const el = fixture.nativeElement as HTMLElement;

    const headers = Array.from(el.querySelectorAll('thead th')).map((th) => th.textContent?.trim());
    expect(headers).toEqual(['Year', 'Primary Plan', 'Rental Plan', 'Difference (B − A)']);

    const firstMilestone = el.querySelector('.milestone-card');
    expect(firstMilestone?.textContent).toContain('Primary Plan');
    expect(firstMilestone?.textContent).toContain('Rental Plan');
    expect(firstMilestone?.textContent).toContain('Difference (B − A)');
  });
});
