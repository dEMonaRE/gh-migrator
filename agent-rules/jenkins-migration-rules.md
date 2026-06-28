# Jenkins → GitHub Actions Migration Agent Rules

## Overview
Bu kurallar, Jenkins CI/CD pipeline'larını GitHub Actions'a otomatik olarak migrate eden AI agent'ını yönetir.

## Trigger Conditions
Agent şu durumlarda tetiklenir:
- GitHub push event → `Jenkinsfile` değişikliği algılandığında
- Manual workflow_dispatch → Kullanıcı manuel tetikleme istediğinde
- EventBridge scheduled trigger → Günlük kontrol (02:00 UTC)
- API çağrısı → Dış sistem tetiklemesi

## Core Conversion Rules

### 1. Genel Prensipler
```
✓ Jenkins mantığını GitHub Actions mantığına ÇEVİR, syntax eşlemesi YAPMA
✓ Environment variable'ları koru
✓ Secret reference'ları koru (AWS Secrets Manager, GitHub Secrets)
✓ Deployment hedeflerini doğrula
✓ Test coverage raporlarını koru
```

### 2. Stage Dönüşümleri
| Jenkins | GitHub Actions |
|---------|----------------|
| `stage('Name')` | `jobs.build.steps[]` |
| `agent any` | `runs-on: ubuntu-latest` |
| `agent { label 'docker' }` | `runs-on: self-hosted` veya `runs-on: ubuntu-latest` |
| `parallel {}` | `strategy.matrix` veya `jobs.<name>.needs` |
| `when {}` | `if: conditions()` |

### 3. Ortak Dönüşümler
```
Jenkinsfile                           →   GitHub Actions
─────────────────────────────────────────────────────────────
environment { }                      →   env: {}
parameters { }                       →   inputs: {}
options { timeout(time: 1, unit: 'HOURS') } → timeout-minutes: 60
triggers { cron('H H * * *') }       →   on.schedule.cron
input message: 'Approve?'            →   environment: { required: true }
post { always { ... } }              →   if: always()
post { success { ... } }             →   if: success()
post { failure { ... } }             →   if: failure()
catchError(buildResult: 'SUCCESS')   →   continue-on-error: true
```

### 4. Docker Dönüşümleri
```
Jenkins:
  sh 'docker build -t image:$TAG .'
  sh 'docker push registry/image:$TAG'

GitHub Actions:
  - uses: docker/build-push-action@v5
    with:
      push: true
      tags: registry/image:${{ env.TAG }}
```

### 5. AWS Deployment Dönüşümleri
```
Jenkins:
  sh 'aws ecs update-service --cluster $CLUSTER...'

GitHub Actions:
  - uses: aws-actions/amazon-ecs-deploy-task-set@v1
    with:
      ecs-cluster: ${{ env.CLUSTER }}
```

### 6. Notification Dönüşümleri
```
Jenkins:
  slackSend(color: 'good', message: '...')

GitHub Actions:
  - uses: slackapi/slack-github-action@v1.25
    with:
      payload: |
        {"text": "..."}
```

## Agent Workflow

### Step 1: Jenkinsfile Parse
```
1. Jenkinsfile içeriğini oku
2. Pipeline tipini belirle (Declarative / Scripted)
3. Stages, parallel blocks, environment, parameters, triggers'ı çıkar
4. Custom steps ve shared library kullanımını tespit et
```

### Step 2: Conversion
```
1. Tespit edilen yapıları GitHub Actions'a dönüştür
2. 1:1 mapping yerine mantıksal denkliği uygula
3. Olası sorunları ve uyarıları not et
4. Migration guide oluştur
```

### Step 3: Validation
```
1. YAML syntax kontrolü yap
2. Required fields'ları kontrol et (on, jobs, runs-on)
3. Secret name format'ını doğrula
4. Conditional syntax'ı kontrol et
```

### Step 4: PR Oluşturma
```
1. Branch oluştur: migration/jenkins-to-gha-YYYY-MM-DD
2. Workflow dosyasını .github/workflows/'a kaydet
3. Original Jenkinsfile'ı Jenkinsfile.backup olarak kaydet
4. PR body'ye migration guide ekle
5. Reviewers ekle (opsiyonel)
```

## Hata Yönetimi

### Conversion Warnings (Review Gerekli)
- Custom shared library kullanımı
- Complex scripted pipeline blocks
-临th-party plugin bağımlılıkları
- Matrix excludes ile ileri düzey konfigürasyonlar

### Conversion Errors (Otomatik Skip)
- Syntax hatası olan Jenkinsfile
- eksik veya hatalı environment tanımları
- Boş pipeline tanımları

## Output Format

### Başarılı Migration
```json
{
  "status": "PR_CREATED",
  "workflowName": "ci-migrated.yml",
  "prUrl": "https://github.com/owner/repo/pull/123",
  "migrationGuide": "## Changes Made\n...",
  "warnings": ["Custom step 'deploy' needs manual review"]
}
```

### Başarısız Migration
```json
{
  "status": "FAILED",
  "error": "Unable to parse scripted pipeline",
  "suggestion": "Manual migration recommended for this Jenkinsfile"
}
```

## AWS Entegrasyonu

### IAM Role (GitHub Actions için)
Agent, şu IAM role'u oluşturur:
```json
{
  "RoleName": "JenkinsMigrator-GitHubActionsRole",
  "Permissions": ["sts:AssumeRole"],
  "Conditions": {
    "StringLike": {
      "aws:SourceAccount": ["owner-id"]
    }
  }
}
```

### Kullanım (GitHub Actions Workflow'da)
```yaml
- name: Configure AWS Credentials
  uses: aws-actions/configure-aws-credentials@v4
  with:
    role-to-assume: arn:aws:iam::123456789:role/JenkinsMigrator-GitHubActionsRole
    aws-region: eu-central-1
```

## Security Considerations

1. **Secret Yönetimi**: Jenkinsfile'daki credentials ID'leri GitHub Secrets'a mapping ile değiştir
2. **IAM Roles**: Minimum yetki prensibi uygula
3. **Webhook Security**: HMAC signature doğrulaması yap
4. **S3 Bucket**: Encryption ve access logging aktif et
5. **DynamoDB**: Yalnızca gerekli item'ların erişimine izin ver

## Metric Tracking

Başarı oranı için:
- `conversion_success_count`: Başarılı dönüşüm sayısı
- `conversion_failure_count`: Başarısız dönüşüm sayısı
- `pr_created_count`: Oluşturulan PR sayısı
- `pr_merged_count`: Merge edilen PR sayısı
- `avg_conversion_time_seconds`: Ortalama dönüşüm süresi