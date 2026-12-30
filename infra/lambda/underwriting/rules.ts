/**
 * Deterministic instant-decision rules for the underwriting demo.
 *
 * Illustrative thresholds over synthetic data — not any carrier's actual
 * underwriting guidelines. There is deliberately no "decline" outcome: the
 * system either approves instantly or sends the case to a person.
 */

export interface Application {
  age: number;
  faceAmount: number;
  termYears: number;
  heightInches: number;
  weightPounds: number;
  tobacco: boolean;
  disclosedConditions: string[];
  disclosedMedications: string[];
}

export interface Evidence {
  prescriptions: { drug: string; treats: string; fills: number }[];
  drivingRecord: { violation: string; yearsAgo: number }[];
  physicianNotes: string;
}

export interface RuleCheck {
  rule: string;
  found: string;
  passed: boolean;
}

export interface RulesResult {
  outcome: 'approve' | 'refer';
  rateClass: 'Preferred' | 'Standard' | 'Standard Tobacco' | null;
  rateBasis: string;
  reasons: string[];
  checks: RuleCheck[];
}

const INSTANT_AGE = { min: 18, max: 60 };
const INSTANT_MAX_FACE = 500_000;
const INSTANT_BMI = { min: 18.5, max: 32 };
const PREFERRED_MAX_BMI = 27;
const INSTANT_CONDITIONS = ['hypertension', 'high cholesterol', 'seasonal allergies'];
const HIGH_RISK_TREATMENTS = ['diabetes', 'heart disease', 'cancer', 'opioid pain'];

export function bmi({ heightInches, weightPounds }: Application): number {
  return Math.round((703 * weightPounds) / (heightInches * heightInches) * 10) / 10;
}

export function evaluateRules(application: Application, evidence: Evidence): RulesResult {
  const reasons: string[] = [];
  const checks: RuleCheck[] = [];
  const check = (rule: string, found: string, failures: string[]) => {
    checks.push({ rule, found, passed: failures.length === 0 });
    reasons.push(...failures);
  };
  const failIf = (failed: boolean, reason: string) => (failed ? [reason] : []);

  const build = bmi(application);
  const has = (list: string[], value: string) => list.some((v) => v.toLowerCase() === value.toLowerCase());
  const listed = (items: string[]) => items.join(', ') || 'None';
  const money = (amount: number) => `$${amount.toLocaleString('en-US')}`;

  const { age, faceAmount, tobacco, disclosedConditions, disclosedMedications } = application;
  const { prescriptions, drivingRecord } = evidence;
  const onFile = listed(prescriptions.map((rx) => `${rx.drug} (${rx.treats})`));
  const driving = listed(drivingRecord.map((v) => `${v.violation}, ${v.yearsAgo} years ago`));
  const moving = drivingRecord.filter((v) => v.violation !== 'DUI' && v.yearsAgo <= 3).length;

  check(`Age ${INSTANT_AGE.min} to ${INSTANT_AGE.max}`, String(age),
    failIf(age < INSTANT_AGE.min || age > INSTANT_AGE.max, `Age ${age} is outside the instant-decision range.`));
  check(`Coverage up to ${money(INSTANT_MAX_FACE)}`, money(faceAmount),
    failIf(faceAmount > INSTANT_MAX_FACE, 'Face amount is above the instant-decision limit.'));
  check(`BMI ${INSTANT_BMI.min} to ${INSTANT_BMI.max}`, String(build),
    failIf(build < INSTANT_BMI.min || build > INSTANT_BMI.max, `BMI ${build} is outside the instant-decision range.`));
  check(`Disclosed conditions limited to ${INSTANT_CONDITIONS.join(', ')}`, listed(disclosedConditions),
    disclosedConditions.filter((c) => !has(INSTANT_CONDITIONS, c)).map((c) => `Disclosed condition needs review: ${c}.`));
  check(`No prescriptions for ${HIGH_RISK_TREATMENTS.join(', ')}`, onFile,
    prescriptions.filter((rx) => has(HIGH_RISK_TREATMENTS, rx.treats))
      .map((rx) => `Prescription history shows treatment for ${rx.treats} (${rx.drug}).`));
  check('Every prescription is disclosed on the application', onFile,
    prescriptions.filter((rx) => !has(disclosedMedications, rx.drug))
      .map((rx) => `Prescription not disclosed on the application: ${rx.drug}.`));
  check('No smoking-cessation prescription with a non-tobacco answer', `Tobacco: ${tobacco ? 'yes' : 'no'}`,
    failIf(!tobacco && prescriptions.some((rx) => rx.treats === 'smoking cessation'),
      'Smoking-cessation prescription conflicts with a non-tobacco answer.'));
  check('No DUI in the last 5 years', driving,
    failIf(drivingRecord.some((v) => v.violation === 'DUI' && v.yearsAgo <= 5), 'DUI within the last 5 years.'));
  check('Fewer than 3 moving violations in the last 3 years', String(moving),
    failIf(moving >= 3, 'Three or more moving violations within the last 3 years.'));

  if (reasons.length > 0) return { outcome: 'refer', rateClass: null, rateBasis: '', reasons, checks };

  let rateClass: RulesResult['rateClass'] = 'Standard';
  let rateBasis = `Preferred needs a BMI of ${PREFERRED_MAX_BMI} or less and no disclosed conditions.`;
  if (tobacco) {
    rateClass = 'Standard Tobacco';
    rateBasis = 'Tobacco use was disclosed.';
  } else if (build <= PREFERRED_MAX_BMI && disclosedConditions.length === 0) {
    rateClass = 'Preferred';
    rateBasis = `BMI ${build} is ${PREFERRED_MAX_BMI} or less and no conditions were disclosed.`;
  }
  return { outcome: 'approve', rateClass, rateBasis, reasons, checks };
}
