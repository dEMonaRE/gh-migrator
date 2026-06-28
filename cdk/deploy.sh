#!/bin/bash
#===============================================================================
# Jenkins → GitHub Actions Migration Platform
# Deployment Script
#===============================================================================

set -e

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

# Configuration
STACK_NAME="JenkinsMigratorStack"
CDK_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(cd "$CDK_DIR/.." && pwd)"

# Defaults
ACTION="${1:-deploy}"
PROFILE="${AWS_PROFILE:-default}"
REGION="${CDK_REGION:-eu-central-1}"

#===============================================================================
# Helper Functions
#===============================================================================

log_info() {
    echo -e "${GREEN}[INFO]${NC} $1"
}

log_warn() {
    echo -e "${YELLOW}[WARN]${NC} $1"
}

log_error() {
    echo -e "${RED}[ERROR]${NC} $1"
}

check_prerequisites() {
    log_info "Checking prerequisites..."
    
    # Check AWS CLI
    if ! command -v aws &> /dev/null; then
        log_error "AWS CLI not found. Install: https://aws.amazon.com/cli/"
        exit 1
    fi
    
    # Check CDK
    if ! command -v cdk &> /dev/null; then
        log_error "CDK CLI not found. Run: npm install -g aws-cdk"
        exit 1
    fi
    
    # Check Node.js
    if ! command -v node &> /dev/null; then
        log_error "Node.js not found."
        exit 1
    fi
    
    log_info "All prerequisites met ✓"
}

check_aws_credentials() {
    log_info "Checking AWS credentials..."
    
    if ! aws sts get-caller-identity --profile "$PROFILE" &> /dev/null; then
        log_error "Invalid AWS credentials for profile: $PROFILE"
        log_info "Run: aws configure --profile $PROFILE"
        exit 1
    fi
    
    local identity=$(aws sts get-caller-identity --profile "$PROFILE" --query 'Arn' --output text)
    log_info "Using identity: $identity"
}

bootstrap_cdk() {
    log_info "Bootstrapping CDK..."
    
    cdk bootstrap \
        --profile "$PROFILE" \
        --region "$REGION" \
        --cloudformation-execution-policies arn:aws:iam::aws:policy/AdministratorAccess
    
    log_info "Bootstrap complete ✓"
}

deploy_stack() {
    log_info "Deploying stack: $STACK_NAME..."
    
    # Install dependencies
    cd "$CDK_DIR"
    npm install
    
    # Build TypeScript
    npm run build
    
    # Deploy
    cdk deploy \
        "$STACK_NAME" \
        --profile "$PROFILE" \
        --region "$REGION" \
        --require-approval never \
        --outputs-file "$PROJECT_DIR/cdk-outputs.json"
    
    log_info "Deployment complete ✓"
    
    # Display outputs
    if [ -f "$PROJECT_DIR/cdk-outputs.json" ]; then
        log_info "Stack outputs:"
        cat "$PROJECT_DIR/cdk-outputs.json"
    fi
}

destroy_stack() {
    log_warn "This will destroy all resources!"
    read -p "Are you sure? (yes/no): " confirm
    
    if [ "$confirm" = "yes" ]; then
        log_info "Destroying stack: $STACK_NAME..."
        cdk destroy "$STACK_NAME" --profile "$PROFILE" --region "$REGION"
        log_info "Stack destroyed ✓"
    else
        log_info "Aborted."
    fi
}

list_outputs() {
    if [ -f "$PROJECT_DIR/cdk-outputs.json" ]; then
        log_info "Current stack outputs:"
        cat "$PROJECT_DIR/cdk-outputs.json"
    else
        log_error "No outputs file found. Run deploy first."
    fi
}

#===============================================================================
# Main
#===============================================================================

main() {
    echo "========================================"
    echo " Jenkins → GHA Migration Platform"
    echo "========================================"
    echo ""
    
    case "$ACTION" in
        deploy)
            check_prerequisites
            check_aws_credentials
            bootstrap_cdk
            deploy_stack
            ;;
        destroy)
            check_prerequisites
            destroy_stack
            ;;
        outputs)
            list_outputs
            ;;
        bootstrap)
            check_prerequisites
            check_aws_credentials
            bootstrap_cdk
            ;;
        diff)
            check_prerequisites
            check_aws_credentials
            cd "$CDK_DIR"
            npm install
            cdk diff "$STACK_NAME" --profile "$PROFILE" --region "$REGION"
            ;;
        *)
            echo "Usage: $0 {deploy|destroy|outputs|bootstrap|diff}"
            echo ""
            echo "  deploy    - Deploy the stack (default)"
            echo "  destroy   - Destroy the stack"
            echo "  outputs   - Show stack outputs"
            echo "  bootstrap - Bootstrap CDK in region"
            echo "  diff      - Show changes to stack"
            exit 1
            ;;
    esac
}

main