import * as fs from 'fs';
import * as path from 'path';
import type { ContentBlock } from '@aws-sdk/client-bedrock-runtime';
import { decide, reviewEvidence, type ConverseFn } from '../lambda/underwriting/agent';
import { evaluateRules, type Application, type Evidence } from '../lambda/underwriting/rules';

const { cases } = JSON.parse(
  fs.readFileSync(path.join(__dirname, '../../site/underwriting-cases.json'), 'utf-8'),
) as { cases: { id: string; application: Application; evidence: Evidence }[] };

const demoCase = (id: string) => cases.find((c) => c.id === id)!;
const { application, evidence } = demoCase('notes');
const approved = evaluateRules(application, evidence);

const toolUse = (name: string, input: object = {}) =>
  ({ toolUse: { toolUseId: name, name, input } }) as unknown as ContentBlock;
const readAll = [toolUse('get_prescription_history'), toolUse('get_driving_record'), toolUse('get_physician_notes')];
const submit = (concerns: object[]) => toolUse('submit_review', { summary: 'Summary.', concerns });

/** A fake model that replies with the given turns in order. */
function model(...turns: ContentBlock[][]): ConverseFn {
  return async () => ({ output: { message: { role: 'assistant', content: turns.shift() ?? [] } } });
}

describe('underwriting rules', () => {
  test('demo cases behave the way the page describes them', () => {
    const outcomes = cases.map((c) => [c.id, evaluateRules(c.application, c.evidence).rateClass]);
    expect(outcomes).toEqual([
      ['clean', 'Preferred'],
      ['controlled', 'Standard'],
      ['notes', 'Preferred'],
      ['undisclosed', null],
    ]);
  });

  test('reports every rule tested, including the ones that passed', () => {
    const { application: a, evidence: e } = demoCase('undisclosed');
    const { checks } = evaluateRules(a, e);

    expect(checks).toHaveLength(9);
    expect(checks.filter((c) => !c.passed).map((c) => c.rule)).toEqual([
      expect.stringContaining('No prescriptions for'),
      'Every prescription is disclosed on the application',
    ]);
  });

  test('a cessation prescription contradicting a non-tobacco answer refers', () => {
    const result = evaluateRules(
      { ...application, disclosedMedications: ['varenicline'] },
      { ...evidence, prescriptions: [{ drug: 'varenicline', treats: 'smoking cessation', fills: 2 }] },
    );
    expect(result.outcome).toBe('refer');
  });
});

describe('underwriting agent authority', () => {
  test('a quoted concern turns a rules approval into a referral', async () => {
    const review = await reviewEvidence(application, evidence, model(
      readAll,
      [submit([{ title: 'Pending stress test', source: 'physician_notes', quote: 'stress test, not yet completed' }])],
    ));

    expect(review.concerns[0].verified).toBe(true);
    expect(decide(approved, review)).toMatchObject({ outcome: 'refer', rateClass: null });
  });

  test('a fabricated quote is marked unverified and still goes to a person', async () => {
    const review = await reviewEvidence(application, evidence, model(
      readAll,
      [submit([{ title: 'Invented', source: 'physician_notes', quote: 'history of stroke' }])],
    ));

    expect(review.concerns[0].verified).toBe(false);
    expect(decide(approved, review).outcome).toBe('refer');
  });

  test('a clean review cannot override a rules referral', async () => {
    const other = demoCase('undisclosed');
    const review = await reviewEvidence(other.application, other.evidence, model(readAll, [submit([])]));

    expect(review.status).toBe('completed');
    expect(decide(evaluateRules(other.application, other.evidence), review).outcome).toBe('refer');
  });

  test.each([
    ['never submits', model()],
    ['submits without reading the evidence', model([submit([])])],
    ['submits in the same turn as its reads', model([...readAll, submit([])])],
    ['errors', (async () => { throw new Error('throttled'); }) as ConverseFn],
  ])('refers when the model %s', async (_name, converse) => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const review = await reviewEvidence(application, evidence, converse);

    expect(review.status).toBe('failed');
    expect(decide(approved, review).outcome).toBe('refer');
  });
});
