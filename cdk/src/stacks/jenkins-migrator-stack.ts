import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as snsSubs from 'aws-cdk-lib/aws-sns-subscriptions';
import * as events from 'aws-cdk-lib/aws-events';
import * as targets from 'aws-cdk-lib/aws-events-targets';
import * as logs from 'aws-cdk-lib/aws-logs';

export interface JenkinsMigratorStackProps extends cdk.StackProps {
  /**
   * GitHub organization/repo pattern to migrate
   * @default any - all repos
   */
  readonly targetRepos?: string[];

  /**
   * Bedrock model ID for conversion
   * @default 'anthropic.claude-v2'
   */
  readonly bedrockModelId?: string;

  /**
   * Whether to create GitHub App (requires manual GitHub App creation)
   * @default false
   */
  readonly enableGitHubApp?: boolean;

  /**
   * Notification email for deployment notifications
   */
  readonly notificationEmail?: string;

  /**
   * Slack webhook URL for notifications (optional)
   */
  readonly slackWebhookUrl?: string;
}

export class JenkinsMigratorStack extends cdk.Stack {
  // Public outputs
  public readonly artifactsBucket: s3.IBucket;
  public readonly stateTable: dynamodb.ITable;
  public readonly migrationQueue: sqs.Queue;
  public readonly notificationTopic: sns.ITopic;
  public readonly orchestratorFunction: lambda.IFunction;
  public readonly converterFunction: lambda.IFunction;
  public readonly webhookFunction: lambda.IFunction;
  public readonly githubApiRole: iam.Role;

  // Configuration
  private readonly bedrockModelId: string;
  private readonly targetRepos: string[];

  constructor(scope: Construct, id: string, props: JenkinsMigratorStackProps = {}) {
    super(scope, id, props);

    this.bedrockModelId = props.bedrockModelId || 'anthropic.claude-v2:1';
    this.targetRepos = props.targetRepos || ['*/*'];

    // ============================================
    // IAM: GitHub Actions Role
    // ============================================
    this.githubApiRole = this.createGitHubApiRole();

    // ============================================
    // S3: Artifacts Bucket
    // ============================================
    this.artifactsBucket = this.createArtifactsBucket();

    // ============================================
    // DynamoDB: State Table
    // ============================================
    this.stateTable = this.createStateTable();

    // ============================================
    // SQS: Migration Queue
    // ============================================
    this.migrationQueue = this.createMigrationQueue();

    // ============================================
    // SNS: Notification Topic
    // ============================================
    this.notificationTopic = this.createNotificationTopic(props.notificationEmail);

    // ============================================
    // Lambda Functions
    // ============================================
    // Converter must be created before orchestrator (orchestrator references converter env)
    this.converterFunction = this.createConverterFunction();
    this.webhookFunction = this.createWebhookFunction();
    this.orchestratorFunction = this.createOrchestratorFunction();

    // ============================================
    // EventBridge: Scheduled Trigger
    // ============================================
    this.createScheduledTrigger();

    // ============================================
    // Outputs
    // ============================================
    this.createOutputs();

    // ============================================
    // Cross-Stack References (example)
    // ============================================
    new cdk.CfnOutput(this, 'GithubApiRoleArn', {
      value: this.githubApiRole.roleArn,
      description: 'ARN of the IAM role for GitHub Actions to access AWS',
      exportName: 'JenkinsMigrator-GithubApiRoleArn',
    });
  }

  /**
   * Create IAM role that GitHub Actions will assume
   */
  private createGitHubApiRole(): iam.Role {
    const role = new iam.Role(this, 'GithubApiRole', {
      roleName: 'JenkinsMigrator-GitHubActionsRole',
      assumedBy: new iam.ServicePrincipal('ec2.amazonaws.com'),
      managedPolicies: [
        iam.ManagedPolicy.fromAwsManagedPolicyName('AdministratorAccess'),
      ],
      description: 'Role assumed by GitHub Actions for Jenkins migration',
    });

    // Add condition to restrict to specific GitHub repos
    role.addToPolicy(new iam.PolicyStatement({
      effect: iam.Effect.DENY,
      actions: ['sts:AssumeRole'],
      resources: ['*'],
      conditions: {
        StringNotLike: {
          'aws:SourceAccount': this.targetRepos.map(r => r.split('/')[0]),
        },
      },
    }));

    return role;
  }

  /**
   * Create S3 bucket for migration artifacts
   */
  private createArtifactsBucket(): s3.IBucket {
    return new s3.Bucket(this, 'ArtifactsBucket', {
      bucketName: `jenkins-migrator-artifacts-${this.account}-${this.region}`,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
      encryption: s3.BucketEncryption.S3_MANAGED,
      versioned: true,
      lifecycleRules: [
        {
          transitions: [
            { storageClass: s3.StorageClass.INFREQUENT_ACCESS, transitionAfter: cdk.Duration.days(30) },
            { storageClass: s3.StorageClass.GLACIER, transitionAfter: cdk.Duration.days(90) },
          ],
        },
      ],
    });
  }

  /**
   * Create DynamoDB table for job state
   */
  private createStateTable(): dynamodb.ITable {
    return new dynamodb.Table(this, 'StateTable', {
      tableName: 'JenkinsMigrationJobs',
      partitionKey: { name: 'repoFullName', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'runId', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });
  }

  /**
   * Create SQS queue for migration jobs
   */
  private createMigrationQueue(): sqs.Queue {
    return new sqs.Queue(this, 'MigrationQueue', {
      queueName: 'jenkins-migration-queue',
      encryption: sqs.QueueEncryption.SQS_MANAGED,
      retentionPeriod: cdk.Duration.days(7),
      visibilityTimeout: cdk.Duration.minutes(30),
    });
  }

  /**
   * Create SNS topic for notifications
   */
  private createNotificationTopic(email?: string): sns.ITopic {
    const topic = new sns.Topic(this, 'NotificationTopic', {
      topicName: 'jenkins-migration-notifications',
      displayName: 'Jenkins Migration Notifications',
    });

    if (email) {
      topic.addSubscription(new snsSubs.EmailSubscription(email));
    }

    return topic;
  }

  /**
   * Create Lambda function for webhook handling
   */
  private createWebhookFunction(): lambda.IFunction {
    const logGroup = new logs.LogGroup(this, 'WebhookFunctionLogGroup', {
      logGroupName: '/aws/lambda/jenkins-migrator-webhook',
      retention: logs.RetentionDays.ONE_WEEK,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });
    const fn = new lambda.Function(this, 'WebhookFunction', {
      functionName: 'jenkins-migrator-webhook',
      runtime: lambda.Runtime.NODEJS_20_X,
      handler: 'webhook.main',
      code: lambda.Code.fromAsset('lambda/webhook'),
      timeout: cdk.Duration.seconds(30),
      memorySize: 256,
      logGroup,
      environment: {
        MIGRATION_QUEUE_URL: this.migrationQueue.queueUrl,
        STATE_TABLE_NAME: this.stateTable.tableName,
        ARTIFACTS_BUCKET: this.artifactsBucket.bucketName,
        GITHUB_API_ROLE_ARN: this.githubApiRole.roleArn,
      },
    });

    // Grant permissions
    this.migrationQueue.grantSendMessages(fn);
    this.stateTable.grantReadWriteData(fn);
    this.artifactsBucket.grantReadWrite(fn);
    this.githubApiRole.grantAssumeRole(fn.grantPrincipal);

    return fn;
  }

  /**
   * Create Lambda function for orchestrating migration
   */
  private createOrchestratorFunction(): lambda.IFunction {
    const logGroup = new logs.LogGroup(this, 'OrchestratorFunctionLogGroup', {
      logGroupName: '/aws/lambda/jenkins-migrator-orchestrator',
      retention: logs.RetentionDays.ONE_WEEK,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });
    const fn = new lambda.Function(this, 'OrchestratorFunction', {
      functionName: 'jenkins-migrator-orchestrator',
      runtime: lambda.Runtime.NODEJS_20_X,
      handler: 'orchestrator.main',
      code: lambda.Code.fromAsset('lambda/orchestrator'),
      timeout: cdk.Duration.minutes(15),
      memorySize: 512,
      logGroup,
      environment: {
        STATE_TABLE_NAME: this.stateTable.tableName,
        ARTIFACTS_BUCKET: this.artifactsBucket.bucketName,
        CONVERTER_FUNCTION_NAME: this.converterFunction.functionName,
        NOTIFICATION_TOPIC_ARN: this.notificationTopic.topicArn,
      },
    });

    // Grant permissions
    this.stateTable.grantReadWriteData(fn);
    this.artifactsBucket.grantReadWrite(fn);
    this.notificationTopic.grantPublish(fn);

    return fn;
  }

  /**
   * Create Lambda function for Jenkinsfile conversion using Bedrock
   */
  private createConverterFunction(): lambda.IFunction {
    const logGroup = new logs.LogGroup(this, 'ConverterFunctionLogGroup', {
      logGroupName: '/aws/lambda/jenkins-migrator-converter',
      retention: logs.RetentionDays.ONE_WEEK,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });
    const fn = new lambda.Function(this, 'ConverterFunction', {
      functionName: 'jenkins-migrator-converter',
      runtime: lambda.Runtime.NODEJS_20_X,
      handler: 'converter.main',
      code: lambda.Code.fromAsset('lambda/converter'),
      timeout: cdk.Duration.minutes(5),
      memorySize: 1024,
      logGroup,
      environment: {
        BEDROCK_MODEL_ID: this.bedrockModelId,
        ARTIFACTS_BUCKET: this.artifactsBucket.bucketName,
        STATE_TABLE_NAME: this.stateTable.tableName,
      },
    });

    // Grant Bedrock permissions
    fn.addToRolePolicy(new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: [
        'bedrock:InvokeModel',
        'bedrock:InvokeModelWithResponseStream',
      ],
      resources: [
        `arn:aws:bedrock:${this.region}::foundation-model/${this.bedrockModelId}`,
      ],
    }));

    // Grant S3 and DynamoDB
    this.artifactsBucket.grantReadWrite(fn);
    this.stateTable.grantReadWriteData(fn);

    return fn;
  }

  /**
   * Create EventBridge rule for scheduled migrations
   */
  private createScheduledTrigger(): void {
    // Daily at 2 AM UTC - check for new Jenkinsfiles
    new events.Rule(this, 'ScheduledTrigger', {
      ruleName: 'jenkins-migrator-daily-check',
      schedule: events.Schedule.cron({ minute: '0', hour: '2' }),
      targets: [new targets.LambdaFunction(this.orchestratorFunction)],
    });
  }

  /**
   * Create CloudFormation outputs
   */
  private createOutputs(): void {
    new cdk.CfnOutput(this, 'ArtifactsBucketName', {
      value: this.artifactsBucket.bucketName,
      description: 'S3 bucket for migration artifacts',
      exportName: 'JenkinsMigrator-ArtifactsBucket',
    });

    new cdk.CfnOutput(this, 'StateTableName', {
      value: this.stateTable.tableName,
      description: 'DynamoDB table for migration state',
      exportName: 'JenkinsMigrator-StateTable',
    });

    new cdk.CfnOutput(this, 'MigrationQueueUrl', {
      value: this.migrationQueue.queueUrl,
      description: 'SQS queue for migration jobs',
      exportName: 'JenkinsMigrator-QueueUrl',
    });

    new cdk.CfnOutput(this, 'WebhookFunctionUrl', {
      value: `https://${this.webhookFunction.functionName}.lambda-url.${this.region}.on.aws`,
      description: 'Webhook endpoint URL',
      exportName: 'JenkinsMigrator-WebhookUrl',
    });
  }
}