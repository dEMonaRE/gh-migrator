import { SQS } from 'aws-sdk';
import { DynamoDB } from 'aws-sdk';
import { S3 } from 'aws-sdk';
import { STS } from 'aws-sdk';

const sqs = new SQS();
const dynamodb = new DynamoDB.DocumentClient();
const s3 = new S3();
const sts = new STS();

interface WebhookEvent {
  action: string;
  repository: {
    full_name: string;
    default_branch: string;
  };
  ref?: string;
  commits?: Array<{
    added: string[];
    modified: string[];
    removed: string[];
  }>;
}

interface MigrationJob {
  repoFullName: string;
  runId: string;
  branch: string;
  jenkinsfilePath: string;
  status: 'QUEUED' | 'PROCESSING' | 'PR_CREATED' | 'FAILED';
  createdAt: string;
  triggeredBy: string;
}

/**
 * Main webhook handler
 * Triggered by GitHub webhook on push or manual dispatch
 */
export async function main(event: any): Promise<any> {
  console.log('Received webhook event:', JSON.stringify(event, null, 2));
  
  try {
    const body = typeof event.body === 'string' ? JSON.parse(event.body) : event.body;
    const headers = event.headers || {};
    
    // Validate webhook signature (optional but recommended)
    // const signature = headers['x-hub-signature-256'];
    // if (!validateSignature(body, signature, process.env.WEBHOOK_SECRET!)) {
    //   return { statusCode: 401, body: 'Invalid signature' };
    // }
    
    const webhookEvent = body as WebhookEvent;
    
    // Handle different event types
    switch (headers['x-github-event']) {
      case 'push':
        return await handlePushEvent(webhookEvent);
      case 'workflow_dispatch':
        return await handleManualDispatch(webhookEvent);
      case 'repository':
        if (webhookEvent.action === 'created') {
          return await handleNewRepo(webhookEvent);
        }
        break;
    }
    
    return { statusCode: 200, body: JSON.stringify({ message: 'Event ignored' }) };
    
  } catch (error) {
    console.error('Webhook processing error:', error);
    return { statusCode: 500, body: JSON.stringify({ error: 'Internal server error' }) };
  }
}

/**
 * Handle push event - check for Jenkinsfile changes
 */
async function handlePushEvent(event: WebhookEvent): Promise<any> {
  const { full_name, default_branch } = event.repository;
  const branch = event.ref?.replace('refs/heads/', '') || default_branch;
  
  // Check if any Jenkinsfile was modified
  const jenkinsfilePaths = findJenkinsfileChanges(event);
  
  if (jenkinsfilePaths.length === 0) {
    return { statusCode: 200, body: JSON.stringify({ message: 'No Jenkinsfile changes' }) };
  }
  
  // Create migration jobs for each Jenkinsfile
  const jobs: MigrationJob[] = [];
  
  for (const path of jenkinsfilePaths) {
    const job: MigrationJob = {
      repoFullName: full_name,
      runId: `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
      branch,
      jenkinsfilePath: path,
      status: 'QUEUED',
      createdAt: new Date().toISOString(),
      triggeredBy: 'push',
    };
    
    await saveJobToDynamoDB(job);
    await sendJobToQueue(job);
    jobs.push(job);
  }
  
  return {
    statusCode: 200,
    body: JSON.stringify({
      message: `Queued ${jobs.length} migration job(s)`,
      jobs: jobs.map(j => ({ repo: j.repoFullName, path: j.jenkinsfilePath })),
    }),
  };
}

/**
 * Handle manual workflow_dispatch from GitHub Actions
 */
async function handleManualDispatch(event: WebhookEvent): Promise<any> {
  const { full_name, default_branch } = event.repository;
  
  const job: MigrationJob = {
    repoFullName: full_name,
    runId: `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
    branch: default_branch,
    jenkinsfilePath: 'Jenkinsfile',
    status: 'QUEUED',
    createdAt: new Date().toISOString(),
    triggeredBy: 'manual',
  };
  
  await saveJobToDynamoDB(job);
  await sendJobToQueue(job);
  
  return {
    statusCode: 200,
    body: JSON.stringify({
      message: 'Migration job queued',
      jobId: job.runId,
    }),
  };
}

/**
 * Handle new repository creation - auto-register
 */
async function handleNewRepo(event: WebhookEvent): Promise<any> {
  const { full_name } = event.repository;
  
  // Check if repo contains Jenkinsfile
  // For now, just log and skip (would need additional API call)
  console.log(`New repository created: ${full_name}`);
  
  return { statusCode: 200, body: JSON.stringify({ message: 'Repo registered' }) };
}

/**
 * Find Jenkinsfile paths that were modified in the push
 */
function findJenkinsfileChanges(event: WebhookEvent): string[] {
  const paths: Set<string> = new Set();
  
  // Common Jenkinsfile locations
  const jenkinsfileNames = ['Jenkinsfile', 'jenkinsfile', 'Jenkinsfile.groovy', 'jenkins/Jenkinsfile'];
  
  if (event.commits) {
    for (const commit of event.commits) {
      for (const file of [...commit.added, ...commit.modified]) {
        const filename = file.split('/').pop() || '';
        if (jenkinsfileNames.includes(filename) || file.includes('Jenkinsfile')) {
          paths.add(file);
        }
      }
    }
  }
  
  return Array.from(paths);
}

/**
 * Save job state to DynamoDB
 */
async function saveJobToDynamoDB(job: MigrationJob): Promise<void> {
  await dynamodb
    .put({
      TableName: process.env.STATE_TABLE_NAME!,
      Item: job,
    })
    .promise();
}

/**
 * Send job to SQS queue
 */
async function sendJobToQueue(job: MigrationJob): Promise<void> {
  await sqs
    .sendMessage({
      QueueUrl: process.env.MIGRATION_QUEUE_URL!,
      MessageBody: JSON.stringify(job),
      MessageAttributes: {
        repoFullName: {
          DataType: 'String',
          StringValue: job.repoFullName,
        },
        priority: {
          DataType: 'String',
          StringValue: job.triggeredBy === 'manual' ? 'high' : 'normal',
        },
      },
    })
    .promise();
}

/**
 * Assume GitHub API role (for cross-account scenarios)
 */
export async function assumeGitHubRole(roleArn: string): Promise<STS.Credentials> {
  const result = await sts
    .assumeRole({
      RoleArn: roleArn,
      RoleSessionName: `github-migration-${Date.now()}`,
    })
    .promise();
  
  return result.Credentials!;
}