import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb';
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { BedrockRuntimeClient, ConverseCommand } from '@aws-sdk/client-bedrock-runtime';
import { ddb } from '../common/dynamo';
import { verifySession } from '../common/session';
import { getHmacSecret } from '../common/kvsSecret';
import { getSessionToken, forbidden, jsonResponse } from '../common/http';
import { evaluateRules, type Application, type Evidence } from './rules';
import { decide, reviewEvidence } from './agent';

const RUN_TABLE_NAME = process.env.RUN_TABLE_NAME!;
const SITE_BUCKET_NAME = process.env.SITE_BUCKET_NAME!;
const MODEL_ID = process.env.MODEL_ID!;

// Each run is a few small model calls; this bounds the cost per visitor.
const MAX_RUNS_PER_SESSION = 25;
const RUN_WINDOW_SECONDS = 14 * 24 * 60 * 60;
// Shorter than the Lambda timeout, so a slow model becomes a referral
// rather than a gateway error.
const REVIEW_DEADLINE_MS = 20_000;

const s3 = new S3Client({});
const bedrock = new BedrockRuntimeClient({});

interface DemoCase {
  id: string;
  application: Application;
  evidence: Evidence;
}

// Only server-held synthetic cases are evaluated: visitors send a case ID,
// never free text, so nothing they type reaches the model.
async function loadCase(id: unknown): Promise<DemoCase | undefined> {
  const object = await s3.send(new GetObjectCommand({ Bucket: SITE_BUCKET_NAME, Key: 'underwriting-cases.json' }));
  const { cases } = JSON.parse((await object.Body?.transformToString('utf-8')) ?? '{}') as { cases?: DemoCase[] };
  return cases?.find((c) => c.id === id);
}

export async function handler(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> {
  if (event.requestContext.http.method !== 'POST') return jsonResponse(405, { message: 'Method not allowed.' });

  const token = getSessionToken(event);
  if (!token) return forbidden();
  const session = verifySession(token, await getHmacSecret());
  if (!session) return forbidden();

  let caseId: unknown;
  try {
    caseId = JSON.parse(event.body || '{}').caseId;
  } catch {
    return jsonResponse(400, { message: 'Invalid request body.' });
  }

  const demoCase = await loadCase(caseId);
  if (!demoCase) return jsonResponse(404, { message: 'Unknown case.' });

  try {
    await ddb.send(new UpdateCommand({
      TableName: RUN_TABLE_NAME,
      Key: { email: `underwriting#${session.email}` },
      UpdateExpression: 'ADD runCount :one SET #ttl = if_not_exists(#ttl, :ttl)',
      ConditionExpression: 'attribute_not_exists(runCount) OR runCount < :cap',
      ExpressionAttributeNames: { '#ttl': 'ttl' },
      ExpressionAttributeValues: {
        ':one': 1,
        ':cap': MAX_RUNS_PER_SESSION,
        ':ttl': Math.floor(Date.now() / 1000) + RUN_WINDOW_SECONDS,
      },
    }));
  } catch (err) {
    if (err instanceof ConditionalCheckFailedException) {
      return jsonResponse(429, { message: 'You\'ve reached the demo run limit.' });
    }
    throw err;
  }

  const started = Date.now();
  const abortSignal = AbortSignal.timeout(REVIEW_DEADLINE_MS);
  const rules = evaluateRules(demoCase.application, demoCase.evidence);
  const review = await reviewEvidence(demoCase.application, demoCase.evidence, (input) =>
    bedrock.send(
      new ConverseCommand({ ...input, modelId: MODEL_ID, inferenceConfig: { maxTokens: 900, temperature: 0 } }),
      { abortSignal },
    ),
  );

  return jsonResponse(200, { rules, review, decision: decide(rules, review), elapsedMs: Date.now() - started });
}
