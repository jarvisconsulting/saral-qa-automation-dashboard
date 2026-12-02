import dotenv from 'dotenv';

// Only load local .env file in non-production environments.
// In production (Cloud Run, Docker, GCE), strictly read from Cloud Run container environment variables.
if (process.env.NODE_ENV !== 'production') {
  dotenv.config();
}

// Helper to sanitize env values: trim whitespace and strip surrounding quotes
const clean = (val: string | undefined): string => (val || '').trim().replace(/^["']|["']$/g, '').trim();

export const NODE_ENV = clean(process.env.NODE_ENV) || 'development';
export const IS_PRODUCTION = NODE_ENV === 'production';
export const APP_TIMEZONE = clean(process.env.APP_TIMEZONE) || 'Asia/Kolkata';

// Server & Network
export const PORT = Number(process.env.PORT) || 8080;
export const CORS_ORIGIN = clean(process.env.CORS_ORIGIN) || '*';
export const DATABASE_URL = clean(process.env.DATABASE_URL);

// Security & Authentication
export const JWT_SECRET = clean(process.env.JWT_SECRET) || 'dev_secret_change_in_production';
export const JWT_EXPIRES_IN = '7d';

// Jenkins Automation Server
export const JENKINS_URL = clean(process.env.JENKINS_URL || process.env.JENKINS_BASE_URL || process.env.JENKINS_HOST).replace(/\/+$/, '');
export const JENKINS_USER = clean(process.env.JENKINS_USER || process.env.JENKINS_USERNAME);
export const JENKINS_TOKEN = clean(process.env.JENKINS_TOKEN || process.env.JENKINS_API_TOKEN || process.env.JENKINS_PASSWORD || process.env.JENKINS_PASS);
export const JENKINS_JOB_NAME = clean(process.env.JENKINS_JOB_NAME) || 'event-module-automation';
export const JENKINS_INSECURE_SKIP_VERIFY = process.env.JENKINS_INSECURE_SKIP_VERIFY === 'true' || process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0';

// GitHub Monorepo Integration & Webhooks
export const GITHUB_TOKEN = clean(process.env.GITHUB_TOKEN);
export const GITHUB_REPO_OWNER = clean(process.env.GITHUB_REPO_OWNER);
export const GITHUB_REPO_NAME = clean(process.env.GITHUB_REPO_NAME) || 'saral-automation';
export const GITHUB_WEBHOOK_SECRET = clean(process.env.GITHUB_WEBHOOK_SECRET);
