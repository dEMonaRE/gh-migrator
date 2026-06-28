#!/usr/bin/env node
import * as cdk from 'aws-cdk-lib';
import { JenkinsMigratorStack } from '../src/stacks/jenkins-migrator-stack';

const app = new cdk.App();

const env = {
  account: process.env.CDK_ACCOUNT || process.env.CDK_DEFAULT_ACCOUNT,
  region: process.env.CDK_REGION || process.env.CDK_DEFAULT_REGION,
};

new JenkinsMigratorStack(app, 'JenkinsMigratorStack', {
  env,
  description: 'Jenkins to GitHub Actions Migration Platform',
});

app.synth();