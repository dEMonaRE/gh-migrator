/**
 * Jenkinsfile to GitHub Actions Converter
 * Uses AWS Bedrock (Claude) to convert Jenkins pipelines to GitHub Actions workflows
 */

import { DynamoDB } from 'aws-sdk';
import { S3 } from 'aws-sdk';

const dynamodb = new DynamoDB.DocumentClient();
const s3 = new S3();

const BEDROCK_MODEL_ID = process.env.BEDROCK_MODEL_ID || 'anthropic.claude-v2:1';

/**
 * Main handler - converts Jenkinsfile to GitHub Actions
 */
export async function main(event) {
  console.log('Converter triggered:', JSON.stringify(event, null, 2));
  
  const job = event.detail || event;
  const { repoFullName, runId, jenkinsfilePath, branch } = job;
  
  try {
    // 1. Fetch Jenkinsfile from S3 or GitHub
    const jenkinsfileContent = await fetchJenkinsfile(repoFullName, jenkinsfilePath);
    
    if (!jenkinsfileContent) {
      await updateJobStatus(repoFullName, runId, 'FAILED', { error: 'Jenkinsfile not found' });
      return { statusCode: 404, body: 'Jenkinsfile not found' };
    }
    
    // 2. Call Bedrock to convert
    const conversionResult = await convertJenkinsfile(jenkinsfileContent, repoFullName);
    
    // 3. Upload converted workflow to S3
    await uploadConvertedWorkflow(repoFullName, runId, conversionResult);
    
    // 4. Update job status
    await updateJobStatus(repoFullName, runId, 'PROCESSING', {
      workflowPath: `.github/workflows/${conversionResult.workflowName}`,
      status: 'Workflow generated, ready for PR',
    });
    
    return {
      statusCode: 200,
      body: JSON.stringify({
        message: 'Conversion complete',
        workflowName: conversionResult.workflowName,
        migrationGuide: conversionResult.migrationGuide,
      }),
    };
    
  } catch (error) {
    console.error('Conversion error:', error);
    await updateJobStatus(repoFullName, runId, 'FAILED', { error: String(error) });
    return { statusCode: 500, body: JSON.stringify({ error: 'Conversion failed' }) };
  }
}

/**
 * Fetch Jenkinsfile content
 */
async function fetchJenkinsfile(repoFullName, jenkinsfilePath) {
  // Try S3 first (cached version)
  try {
    const result = await s3
      .getObject({
        Bucket: process.env.ARTIFACTS_BUCKET,
        Key: `${repoFullName}/jenkinsfiles/${jenkinsfilePath}`,
      })
      .promise();
    
    return result.Body?.toString() || null;
  } catch {
    // Not in S3, would need to fetch from GitHub
    console.log('Jenkinsfile not in S3, need to fetch from GitHub');
    return null;
  }
}

/**
 * Convert Jenkinsfile to GitHub Actions using Bedrock
 */
async function convertJenkinsfile(jenkinsfileContent, repoFullName) {
  const prompt = `
You are a CI/CD migration expert. Convert the following Jenkinsfile to GitHub Actions YAML.

IMPORTANT RULES:
1. Do NOT do a 1:1 mapping. Jenkins and GitHub Actions have different paradigms.
2. Translate the LOGIC, not the syntax.
3. Preserve environment variables, secrets references, and parameter names.
4. Convert Docker builds to appropriate GitHub Actions container jobs.
5. Map Jenkins agents to GitHub Actions runners.
6. Translate when/conditionals to if conditions.
7. Convert parallel stages to matrix strategy.
8. Keep the same level of quality and reliability.

JENKINSFILE:
\`\`\`groovy
${jenkinsfileContent}
\`\`\`

OUTPUT FORMAT (JSON):
{
  "workflowName": "migrated-ci.yml",
  "workflowContent": "# GitHub Actions workflow...",
  "migrationGuide": "## Key Changes Made\n\n1. ...\n2. ...",
  "warnings": ["Warning 1", "Warning 2"]
}

Respond ONLY with valid JSON. No markdown code blocks around the JSON.
`;

  // Call Bedrock
  const bedrockResponse = await callBedrock(prompt);
  
  // Parse response
  let parsed;
  try {
    // Try to extract JSON from response (might be wrapped in markdown)
    const jsonMatch = bedrockResponse.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      parsed = JSON.parse(jsonMatch[0]);
    } else {
      parsed = JSON.parse(bedrockResponse);
    }
  } catch (parseError) {
    console.error('Failed to parse Bedrock response:', bedrockResponse);
    throw new Error('Invalid response from Bedrock');
  }
  
  return {
    workflowName: parsed.workflowName || 'migrated-ci.yml',
    workflowContent: parsed.workflowContent || '',
    migrationGuide: parsed.migrationGuide || 'Migration completed.',
  };
}

/**
 * Call AWS Bedrock with Claude
 */
async function callBedrock(prompt) {
  const endpoint = `https://bedrock.${process.env.AWS_REGION || 'us-east-1'}.amazonaws.com`;
  
  const requestPayload = {
    anthropic_version: 'bedrock-2023-05-31',
    max_tokens: 4096,
    messages: [
      {
        role: 'user',
        content: prompt,
      },
    ],
  };
  
  const response = await fetch(`${endpoint}/model/${BEDROCK_MODEL_ID}/invoke`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Accept': 'application/json',
      'Authorization': `Bearer ${process.env.BEDROCK_API_KEY || ''}`,
    },
    body: JSON.stringify(requestPayload),
  });
  
  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Bedrock API error: ${response.status} - ${errorText}`);
  }
  
  const data = await response.json();
  
  // Extract text from Claude's response
  if (data.content && data.content[0] && data.content[0].type === 'text') {
    return data.content[0].text;
  }
  
  throw new Error('Unexpected Bedrock response format');
}

/**
 * Upload converted workflow to S3
 */
async function uploadConvertedWorkflow(
  repoFullName,
  runId,
  result
) {
  const key = `${repoFullName}/converted/${runId}/${result.workflowName}`;
  
  await s3
    .putObject({
      Bucket: process.env.ARTIFACTS_BUCKET,
      Key: key,
      Body: result.workflowContent,
      ContentType: 'text/yaml',
      Metadata: {
        'original-repo': repoFullName,
        'migration-run-id': runId,
      },
    })
    .promise();
  
  // Also save migration guide
  await s3
    .putObject({
      Bucket: process.env.ARTIFACTS_BUCKET,
      Key: `${repoFullName}/converted/${runId}/MIGRATION_GUIDE.md`,
      Body: result.migrationGuide,
      ContentType: 'text/markdown',
    })
    .promise();
}

/**
 * Update job status in DynamoDB
 */
async function updateJobStatus(
  repoFullName,
  runId,
  status,
  additionalData = {}
) {
  await dynamodb
    .update({
      TableName: process.env.STATE_TABLE_NAME,
      Key: {
        repoFullName,
        runId,
      },
      UpdateExpression: 'SET #status = :status, updatedAt = :updatedAt, ...',
      ExpressionAttributeNames: {
        '#status': 'status',
      },
      ExpressionAttributeValues: {
        ':status': status,
        ':updatedAt': new Date().toISOString(),
        ':data': additionalData,
      },
    })
    .promise();
}