import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import {
  type AbstractControl,
  FormControl,
  FormGroup,
  ReactiveFormsModule,
  type ValidationErrors,
  Validators,
} from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatButtonToggleModule } from '@angular/material/button-toggle';
import { type ErrorStateMatcher } from '@angular/material/core';
import { MatExpansionModule } from '@angular/material/expansion';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { RouterLink } from '@angular/router';
import { SettingsStore } from '../../../../core/state/settings.store';
import type { BudgetInputs, PlannerProperty } from '../../../../models/planner-records';
import {
  CartesianChartComponent,
  type ChartSeries,
} from '../../../../shared/components/charts/cartesian-chart/cartesian-chart.component';
import { formatUsd } from '../../../calculator/calculator-formatting';
import { roundToHundredth } from '../../../calculator/real-estate-calculator';
import {
  AFFORDABILITY_HORIZON_OPTIONS,
  AFFORDABILITY_RATE_MAX,
  AFFORDABILITY_RATE_MIN,
  projectFutureAffordability,
  type AffordabilityAssumptions,
  type FutureAffordabilityRow,
} from '../../future-affordability';
import { budgetFitLabel, signedUsd } from '../../portfolio-formatting';

export interface PortfolioReference {
  readonly id: number;
  readonly name: string;
}

type DollarBasis = 'real' | 'nominal';
type Tone = 'surplus' | 'deficit' | 'neutral';

interface ValidRates {
  readonly incomeGrowthPct: number;
  readonly inflationPct: number;
  readonly rentGrowthPct: number;
  readonly propertyExpenseGrowthPct: number | null;
}

function isRateInRange(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
    && value >= AFFORDABILITY_RATE_MIN && value <= AFFORDABILITY_RATE_MAX;
}

function requiredRateValidator(control: AbstractControl<number | null>): ValidationErrors | null {
  return control.value === null ? null : (isRateInRange(control.value) ? null : { rateRange: true });
}

function optionalRateValidator(control: AbstractControl<number | null>): ValidationErrors | null {
  const value = control.value;
  if (value === null || (value as unknown) === '') return null;
  return isRateInRange(value) ? null : { rateRange: true };
}

function toneFor(value: number): Tone {
  const rounded = roundToHundredth(value);
  return rounded > 0 ? 'surplus' : rounded < 0 ? 'deficit' : 'neutral';
}

const dirtyOrTouchedMatcher: ErrorStateMatcher = {
  isErrorState: (control) => Boolean(control && control.invalid && (control.dirty || control.touched)),
};

@Component({
  selector: 'app-portfolio-future-affordability',
  imports: [
    CartesianChartComponent,
    MatButtonModule,
    MatButtonToggleModule,
    MatExpansionModule,
    MatFormFieldModule,
    MatInputModule,
    ReactiveFormsModule,
    RouterLink,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './portfolio-future-affordability.component.html',
  styleUrl: './portfolio-future-affordability.component.css',
})
export class PortfolioFutureAffordabilityComponent {
  private readonly settingsStore = inject(SettingsStore);

  readonly primary = input.required<PortfolioReference>();
  readonly secondary = input<PortfolioReference>();
  readonly properties = input.required<readonly PlannerProperty[]>();
  readonly budget = input<BudgetInputs | null>(null);

  protected readonly rateMin = AFFORDABILITY_RATE_MIN;
  protected readonly rateMax = AFFORDABILITY_RATE_MAX;
  protected readonly horizonOptions = AFFORDABILITY_HORIZON_OPTIONS;
  protected readonly errorMatcher = dirtyOrTouchedMatcher;

  protected readonly horizonYears = signal<number>(10);
  protected readonly basis = signal<DollarBasis>('real');

  protected readonly form: FormGroup<{
    incomeGrowthPct: FormControl<number | null>;
    inflationPct: FormControl<number | null>;
    rentGrowthPct: FormControl<number | null>;
    propertyExpenseGrowthPct: FormControl<number | null>;
  }>;

  private readonly lastValidRates: ReturnType<typeof signal<ValidRates>>;
  protected readonly formInvalid: ReturnType<typeof computed<boolean>>;

  protected readonly assumptions = computed<AffordabilityAssumptions>(() => ({
    ...this.lastValidRates(),
    horizonYears: this.horizonYears(),
  }));

  protected readonly primaryProjection = computed(() =>
    projectFutureAffordability(this.primary().id, this.properties(), this.budget(), this.assumptions()));

  protected readonly secondaryProjection = computed(() => {
    const other = this.secondary();
    return other
      ? projectFutureAffordability(other.id, this.properties(), this.budget(), this.assumptions())
      : null;
  });

  protected readonly invalidPropertyCount = computed(() => {
    const ids = new Set<number>(this.primaryProjection().invalidPropertyIds);
    for (const id of this.secondaryProjection()?.invalidPropertyIds ?? []) ids.add(id);
    return ids.size;
  });

  protected readonly basisLabel = computed(() =>
    this.basis() === 'real' ? "Today's dollars" : 'Nominal dollars');

  protected readonly chartTitle = computed(() =>
    `Projected monthly budget fit (${this.basisLabel()})`);

  protected readonly chartLabels = computed(() =>
    this.primaryProjection().rows.map((row) => `Year ${row.year}`));

  protected readonly chartSeries = computed<readonly ChartSeries[]>(() => {
    const primaryRows = this.primaryProjection().rows;
    if (!primaryRows.length) return [];
    const real = this.basis() === 'real';
    const pick = (row: FutureAffordabilityRow) =>
      roundToHundredth(real ? row.monthlyBudgetFitReal : row.monthlyBudgetFitNominal);

    const series: ChartSeries[] = [
      { label: this.primary().name, values: primaryRows.map(pick), color: 'primary' },
    ];
    const other = this.secondary();
    const otherProjection = this.secondaryProjection();
    if (other && otherProjection) {
      series.push({ label: other.name, values: otherProjection.rows.map(pick), color: 'secondary' });
    }
    series.push({
      label: 'Break-even ($0)',
      values: primaryRows.map(() => 0),
      dashed: true,
      color: 'neutral',
    });
    return series;
  });

  protected readonly milestones = computed(() => {
    const primary = this.primaryProjection();
    const other = this.secondaryProjection();
    const real = this.basis() === 'real';
    const pick = (row: FutureAffordabilityRow) =>
      real ? row.monthlyBudgetFitReal : row.monthlyBudgetFitNominal;

    return primary.milestones.map((row) => {
      const a = pick(row);
      const otherRow = other?.rows[row.year];
      const b = otherRow ? pick(otherRow) : null;
      const delta = b !== null ? b - a : null;
      return {
        year: row.year,
        primaryValue: signedUsd(a),
        primaryLabel: budgetFitLabel(a),
        primaryTone: toneFor(a),
        secondaryValue: b !== null ? signedUsd(b) : null,
        secondaryLabel: b !== null ? budgetFitLabel(b) : null,
        secondaryTone: b !== null ? toneFor(b) : null,
        deltaValue: delta !== null ? signedUsd(delta) : null,
        deltaTone: delta !== null ? toneFor(delta) : null,
      };
    });
  });

  protected readonly breakEvenNotes = computed(() => {
    const horizon = this.horizonYears();
    const entries: { readonly name: string; readonly text: string; readonly tone: Tone }[] = [];
    const addNote = (name: string, breakEvenYear: number | null) => {
      if (breakEvenYear === null) {
        entries.push({ name, text: `Deficit through Year ${horizon}`, tone: 'deficit' });
      } else if (breakEvenYear > 0) {
        entries.push({ name, text: `Reaches break-even in Year ${breakEvenYear}`, tone: 'surplus' });
      }
    };
    const primary = this.primaryProjection();
    if (primary.hasBudgetBaseline) addNote(this.primary().name, primary.breakEvenYear);
    const other = this.secondary();
    const otherProj = this.secondaryProjection();
    if (other && otherProj?.hasBudgetBaseline) addNote(other.name, otherProj.breakEvenYear);
    return entries;
  });

  protected readonly tableRows = computed(() => {
    const primaryRows = this.primaryProjection().rows;
    const secondaryRows = this.secondaryProjection()?.rows ?? null;
    const real = this.basis() === 'real';
    const pick = (row: FutureAffordabilityRow) =>
      real ? row.monthlyBudgetFitReal : row.monthlyBudgetFitNominal;

    return primaryRows.map((row, index) => {
      const a = pick(row);
      const b = secondaryRows ? pick(secondaryRows[index]) : null;
      const delta = b !== null ? b - a : null;
      return {
        year: row.year,
        primaryFormatted: signedUsd(a),
        primaryTone: toneFor(a),
        secondaryFormatted: b !== null ? signedUsd(b) : null,
        secondaryTone: b !== null ? toneFor(b) : null,
        deltaFormatted: delta !== null ? signedUsd(delta) : null,
        deltaTone: delta !== null ? toneFor(delta) : null,
      };
    });
  });

  protected readonly tooltipFooter = (seriesIndex: number, pointIndex: number): string[] => {
    const secondary = this.secondaryProjection();
    const row = seriesIndex === 0
      ? this.primaryProjection().rows[pointIndex]
      : (seriesIndex === 1 && secondary ? secondary.rows[pointIndex] : undefined);
    if (!row) return [];

    const divisor = this.basis() === 'real' ? row.deflator : 1;
    return [
      `Net income: ${formatUsd(row.netIncomeNominal / divisor)}/mo`,
      `Living expenses: ${formatUsd(row.nonHousingNominal / divisor)}/mo`,
      `Rent: ${formatUsd(row.rentalIncomeNominal / divisor)}/mo`,
      `Fixed debt (P&I + PMI): ${formatUsd(row.fixedDebtNominal / divisor)}/mo`,
      `Variable property costs: ${formatUsd(row.variablePropertyExpensesNominal / divisor)}/mo`,
      `Surplus/Deficit: ${signedUsd(row.monthlyBudgetFitNominal / divisor)}/mo`,
    ];
  };

  constructor() {
    const seeded = this.seedRatesFromSettings();
    this.lastValidRates = signal<ValidRates>(seeded);
    this.form = new FormGroup({
      incomeGrowthPct: new FormControl<number | null>(seeded.incomeGrowthPct, [
        Validators.required,
        requiredRateValidator,
      ]),
      inflationPct: new FormControl<number | null>(seeded.inflationPct, [
        Validators.required,
        requiredRateValidator,
      ]),
      rentGrowthPct: new FormControl<number | null>(seeded.rentGrowthPct, [
        Validators.required,
        requiredRateValidator,
      ]),
      propertyExpenseGrowthPct: new FormControl<number | null>(null, [optionalRateValidator]),
    });

    const status = toSignal(this.form.statusChanges, { initialValue: this.form.status });
    this.formInvalid = computed(() => status() !== 'VALID');

    this.form.valueChanges.pipe(takeUntilDestroyed()).subscribe(() => {
      if (!this.form.valid) return;
      const raw = this.form.getRawValue();
      if (
        isRateInRange(raw.incomeGrowthPct)
        && isRateInRange(raw.inflationPct)
        && isRateInRange(raw.rentGrowthPct)
        && (raw.propertyExpenseGrowthPct === null || isRateInRange(raw.propertyExpenseGrowthPct))
      ) {
        this.lastValidRates.set({
          incomeGrowthPct: raw.incomeGrowthPct,
          inflationPct: raw.inflationPct,
          rentGrowthPct: raw.rentGrowthPct,
          propertyExpenseGrowthPct: raw.propertyExpenseGrowthPct,
        });
      }
    });
  }

  protected resetToDefaults(): void {
    const seeded = this.seedRatesFromSettings();
    this.form.reset(seeded);
    this.lastValidRates.set(seeded);
    this.horizonYears.set(10);
    this.basis.set('real');
  }

  private seedRatesFromSettings(): ValidRates {
    const settings = this.settingsStore.settings();
    return {
      incomeGrowthPct: settings.annualIncomeGrowthPercentage,
      inflationPct: settings.annualInflationPercentage,
      rentGrowthPct: settings.annualRentGrowthPercentage,
      propertyExpenseGrowthPct: null,
    };
  }
}
