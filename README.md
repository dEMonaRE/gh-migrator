# Jenkins → GitHub Actions Migration Platform

Otomatik Jenkins CI/CD pipeline'larını GitHub Actions'a migrate eden AWS CDK tabanlı platform.

## 🏗️ Mimari

```
┌─────────────────────────────────────────────────────────────────┐
│                        AWS Cloud                                 │
│  ┌──────────────┐    ┌──────────────┐    ┌──────────────┐       │
│  │   DynamoDB   │    │     SQS      │    │     SNS      │       │
│  │  State Table │    │    Queue     │    │ Notifications│       │
│  └──────┬───────┘    └──────┬───────┘    └──────────────┘       │
│         │                   │                                     │
│  ┌──────▼───────────────────▼───────┐                           │
│  │         Lambda Functions          │                           │
│  │  ┌──────────┐ ┌──────────────┐   │                           │
│  │  │  Webhook │ │ Orchestrator │   │                           │
│  │  └────┬─────┘ └──────┬───────┘   │                           │
│  │       │              │           │                           │
│  │       │      ┌───────▼───────┐   │                           │
│  │       │      │   Converter  │   │                           │
│  │       │      │  (Bedrock)   │   │                           │
│  │       │      └──────────────┘   │                           │
│  └───────┼─────────────────────────┘                           │
│          │                                                      │
│  ┌───────▼───────┐                                            │
│  │      S3       │  (Artifacts + Jenkinsfiles)                 │
│  └───────────────┘                                            │
│          │                                                      │
│  ┌───────▼─────────────────────────────────┐                  │
│  │     IAM Role (GitHub Actions AWS Access) │                  │
│  └──────────────────────────────────────────┘                  │
└─────────────────────────────────────────────────────────────────┘
```

## 📁 Proje Yapısı

```
fe-workspace/
├── cdk/                              # AWS CDK Infrastructure
│   ├── bin/
│   │   └── jenkins-migrator.ts       # CDK uygulama giriş noktası
│   ├── src/
│   │   └── stacks/
│   │       └── jenkins-migrator-stack.ts  # Ana stack
│   ├── lambda/
│   │   ├── webhook/                  # GitHub webhook handler
│   │   ├── orchestrator/             # Migration workflow coordinator
│   │   └── converter/                # Bedrock AI conversion
│   ├── package.json
│   ├── tsconfig.json
│   └── cdk.json
├── sample-jenkins/                   # Örnek Jenkinsfile'lar
│   ├── Jenkinsfile.simple
│   ├── Jenkinsfile.complex
│   └── Jenkinsfile.matrix
├── agent-rules/                      # AI Agent kuralları
│   └── jenkins-migration-rules.md
└── .github/
    └── workflows/
        └── migrated-ci.yml           # Örnek çıktı
```

## 🚀 Quick Start

### 1. CDK Deploy

```bash
cd fe-workspace/cdk

# AWS credentials ayarla
export AWS_PROFILE=your-profile
export CDK_ACCOUNT=123456789012
export CDK_REGION=eu-central-1

# Dependencies install
npm install

# Deploy
npm run deploy
```

### 2. GitHub App Kurulumu

1. GitHub Settings → Developer settings → GitHub Apps
2. Yeni GitHub App oluştur:
   - Webhook URL: CDK output'undan Webhook URL'yi al
   - Repository permissions: `contents: write`, `pull_requests: write`
3. Private key indir, Secrets Manager'a kaydet
4. App ID'yi CDK context'e ekle

### 3. Migration Tetikleme

```bash
# Manual tetikleme
curl -X POST https://your-webhook-url.lambda-url.region.on.aws \
  -H "Content-Type: application/json" \
  -d '{"action": "manual", "repository": {"full_name": "owner/repo"}}'
```

## 🔄 Migration Flow

1. **Trigger** → GitHub push veya manual dispatch
2. **Parse** → Jenkinsfile yapısını analiz et
3. **Convert** → Bedrock (Claude) ile GHA'ya çevir
4. **Validate** → YAML syntax ve mantıksal doğrulama
5. **PR Create** → Branch + PR oluştur, migration guide ekle
6. **Notify** → SNS ile Slack/Email bildirimi

## 🔑 AWS IAM Role (GitHub Actions için)

Deploy sonrası oluşan role:

```json
{
  "RoleName": "JenkinsMigrator-GitHubActionsRole",
  "Arn": "arn:aws:iam::123456789:role/JenkinsMigrator-GitHubActionsRole"
}
```

GitHub Actions workflow'unda kullanımı:

```yaml
- name: Configure AWS Credentials
  uses: aws-actions/configure-aws-credentials@v4
  with:
    role-to-assume: arn:aws:iam::123456789:role/JenkinsMigrator-GitHubActionsRole
    aws-region: eu-central-1
```

## 📊 DynamoDB State Schema

```json
{
  "repoFullName": "owner/repo",        // PK
  "runId": "1234567890-abc123",        // SK
  "status": "PR_CREATED",
  "branch": "main",
  "jenkinsfilePath": "Jenkinsfile",
  "triggeredBy": "push",
  "prUrl": "https://github.com/owner/repo/pull/123",
  "createdAt": "2024-01-15T10:30:00Z",
  "updatedAt": "2024-01-15T10:31:00Z"
}
```

## 🔒 Security

- **Webhook**: HMAC SHA-256 signature doğrulaması
- **S3**: SSE-S3 encryption, versioning enabled
- **DynamoDB**: On-demand pricing, IAM least-privilege
- **IAM**: Conditional role assumption (source account restriction)
- **Secrets**: AWS Secrets Manager for GitHub App credentials

## 📈 Monitoring

```bash
# CloudWatch Logs
aws logs tail /aws/lambda/jenkins-migrator-converter --follow

# DynamoDB state kontrolü
aws dynamodb scan --table-name JenkinsMigrationJobs
```

## 🛠️ Troubleshooting

### Conversion başarısız
- Bedrock model permissions kontrol et
- Lambda logs incele
- Jenkinsfile syntax doğrula

### PR oluşturulmuyor
- GitHub App permissions kontrol et
- GitHub API rate limit kontrol et
- PAT veya App token geçerliliğini kontrol et

### AWS role assume başarısız
- Trust policy kontrol et
- Source account condition doğru mu?
- Role ARN doğru mu?

## 📝 Lisans

MIT