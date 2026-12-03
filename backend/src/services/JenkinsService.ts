import https from 'https';
import axios, { AxiosInstance } from 'axios';
import {
  JENKINS_URL,
  JENKINS_USER,
  JENKINS_TOKEN,
  JENKINS_JOB_NAME,
  JENKINS_INSECURE_SKIP_VERIFY,
} from '../config';

export interface JenkinsBuildInfo {
  number: number;
  url: string;
  result: string | null;
  building: boolean;
  duration: number;
  timestamp: number;
  displayName: string;
  description: string | null;
  actions: any[];
}

export interface JenkinsQueueItem {
  id: number;
  why: string | null;
  executable?: {
    number: number;
    url: string;
  };
}

export interface JenkinsJobInfo {
  name: string;
  url: string;
  description: string;
  buildable: boolean;
  color: string;
  lastBuild: { number: number; url: string } | null;
  lastSuccessfulBuild: { number: number; url: string } | null;
  lastFailedBuild: { number: number; url: string } | null;
  builds: Array<{ number: number; url: string }>;
  property: any[];
}

const normalizeJobKey = (name: string): string =>
  name.toLowerCase().replace(/[-_\s/]+/g, '_').replace(/^_+|_+$/g, '');

class JenkinsService {
  private client: AxiosInstance;
  private cachedJobNames: string[] = [];
  private jobsCacheAt = 0;
  private readonly JOBS_CACHE_TTL_MS = 60_000;

  constructor() {
    this.client = axios.create({
      baseURL: JENKINS_URL,
      auth: {
        username: JENKINS_USER,
        password: JENKINS_TOKEN,
      },
      timeout: 20000,
      headers: { 'Content-Type': 'application/json' },
      httpsAgent: new https.Agent({
        rejectUnauthorized: !JENKINS_INSECURE_SKIP_VERIFY,
      }),
    });
  }

  private buildJobPath(jobName: string): string {
    return jobName
      .split('/')
      .filter(Boolean)
      .map((seg) => `/job/${encodeURIComponent(seg)}`)
      .join('');
  }

  /**
   * Resolve a module/DB job identifier (e.g. "event_module_automation" or "saral-web-automation")
   * to the actual job name configured on Jenkins (e.g. "Event Module Automation").
   */
  async resolveJobName(jobName: string): Promise<string> {
    if (!jobName || !this.isConfigured) return jobName;

    const matchFromCache = (names: string[]): string | undefined => {
      const exact = names.find((n) => n === jobName);
      if (exact) return exact;
      const lower = jobName.toLowerCase();
      const ci = names.find((n) => n.toLowerCase() === lower);
      if (ci) return ci;
      const norm = normalizeJobKey(jobName);
      return names.find((n) => normalizeJobKey(n) === norm);
    };

    if (Date.now() - this.jobsCacheAt < this.JOBS_CACHE_TTL_MS && this.cachedJobNames.length > 0) {
      const hit = matchFromCache(this.cachedJobNames);
      if (hit) return hit;
    }

    try {
      const jobs = await this.listJobs();
      this.cachedJobNames = jobs.map((j) => j.name);
      this.jobsCacheAt = Date.now();
      const hit = matchFromCache(this.cachedJobNames);
      if (hit) return hit;
    } catch (err: any) {
      console.warn(`[Jenkins] Could not refresh job list while resolving '${jobName}':`, err?.message || err);
    }

    return jobName;
  }

  private async getCrumbHeaders(): Promise<Record<string, string>> {
    try {
      const res = await this.client.get('/crumbIssuer/api/json', { timeout: 5000 });
      if (res.data?.crumbRequestField && res.data?.crumb) {
        return { [res.data.crumbRequestField]: res.data.crumb };
      }
    } catch {
      // Crumb issuer may be disabled or not required when using API tokens
    }
    return {};
  }

  get isConfigured(): boolean {
    return !!(JENKINS_URL && JENKINS_USER && JENKINS_TOKEN);
  }

  async checkConnection(): Promise<{
    connected: boolean;
    version?: string;
    error?: string;
    url?: string;
    hasUrl: boolean;
    hasUser: boolean;
    hasToken: boolean;
  }> {
    const hasUrl = !!JENKINS_URL;
    const hasUser = !!JENKINS_USER;
    const hasToken = !!JENKINS_TOKEN;

    if (!hasUrl || !hasUser || !hasToken) {
      const missing = [
        !hasUrl && 'JENKINS_URL',
        !hasUser && 'JENKINS_USER',
        !hasToken && 'JENKINS_TOKEN',
      ].filter(Boolean).join(', ');
      const errorMsg = `Missing environment variables: ${missing}`;
      console.warn(`[Jenkins] Config check failed: ${errorMsg}`);
      return {
        connected: false,
        error: errorMsg,
        url: JENKINS_URL,
        hasUrl,
        hasUser,
        hasToken,
      };
    }

    try {
      console.log(`[Jenkins] Testing connection to '${JENKINS_URL}' (user: '${JENKINS_USER}')...`);
      const response = await this.client.get('/api/json', { params: { tree: 'mode,nodeDescription' } });
      const version = response.headers['x-jenkins'] || 'unknown';
      console.log(`[Jenkins] Connection successful! Version: ${version}`);
      return { connected: true, version, url: JENKINS_URL, hasUrl, hasUser, hasToken };
    } catch (err: any) {
      let errMsg = err.message || 'Connection failed';
      if (err.response?.status === 401) {
        errMsg = 'Authentication failed (HTTP 401): Invalid JENKINS_USER or JENKINS_TOKEN / API token';
      } else if (err.response?.status === 403) {
        errMsg = 'Access forbidden (HTTP 403): User lacks permission or Jenkins CSRF / Crumb protection blocked the request';
      } else if (err.response?.status === 404) {
        errMsg = `Jenkins API not found (HTTP 404) at ${JENKINS_URL}/api/json. Please verify JENKINS_URL`;
      } else if (err.code === 'ECONNREFUSED') {
        errMsg = `Connection refused at ${JENKINS_URL}. The Jenkins server is not accepting connections on this port`;
      } else if (err.code === 'ETIMEDOUT' || err.code === 'ECONNABORTED') {
        errMsg = `Connection timed out connecting to ${JENKINS_URL}. Cloud Run cannot reach Jenkins over the network (check firewall / VPC network route)`;
      } else if (err.code === 'ENOTFOUND') {
        errMsg = `DNS lookup failed for ${JENKINS_URL}. Hostname cannot be resolved`;
      } else if (err.message && (err.message.includes('self-signed') || err.message.includes('certificate') || err.code === 'DEPTH_ZERO_SELF_SIGNED_CERT')) {
        errMsg = `SSL Certificate verification failed: ${err.message}. If using a self-signed cert, set JENKINS_INSECURE_SKIP_VERIFY=true in Cloud Run env`;
      } else if (err.response?.data?.message) {
        errMsg = `${err.response.data.message} (HTTP ${err.response.status})`;
      }

      console.error(`[Jenkins] Connection test failed: ${errMsg}`);
      return { connected: false, error: errMsg, url: JENKINS_URL, hasUrl, hasUser, hasToken };
    }
  }

  async getJobInfo(jobName: string = JENKINS_JOB_NAME): Promise<JenkinsJobInfo> {
    const resolved = await this.resolveJobName(jobName);
    const response = await this.client.get(`${this.buildJobPath(resolved)}/api/json`, {
      params: {
        tree: 'name,url,description,buildable,color,lastBuild[number,url],lastSuccessfulBuild[number,url],lastFailedBuild[number,url],builds[number,url]{0,20},property[parameterDefinitions[name,type,choices,defaultParameterValue]]',
      },
    });
    return response.data;
  }

  async listJobs(): Promise<Array<{ name: string; url: string; color: string }>> {
    const response = await this.client.get('/api/json', {
      params: { tree: 'jobs[name,fullName,url,color,buildable,jobs[name,fullName,url,color,buildable]]' },
      timeout: 8000,
    });
    const raw = response.data.jobs || [];
    const flat: Array<{ name: string; url: string; color: string }> = [];
    const walk = (items: any[]) => {
      for (const item of items) {
        if (Array.isArray(item.jobs)) {
          walk(item.jobs);
        } else {
          flat.push({ name: item.fullName || item.name, url: item.url, color: item.color });
        }
      }
    };
    walk(raw);
    return flat;
  }

  async getBuildInfo(jobName: string, buildNumber: number): Promise<JenkinsBuildInfo> {
    const resolved = await this.resolveJobName(jobName);
    const response = await this.client.get(`${this.buildJobPath(resolved)}/${buildNumber}/api/json`, {
      params: {
        tree: 'number,url,result,building,duration,timestamp,displayName,description,actions[parameters[name,value],causes[shortDescription,userId,userName]]',
      },
      timeout: 8000,
    });
    return response.data;
  }

  async getAllRecentBuilds(count: number = 20): Promise<Array<{
    name: string;
    fullName?: string;
    color: string;
    builds: Array<{
      number: number;
      url: string;
      building: boolean;
      timestamp: number;
      duration: number;
      result: string | null;
    }>;
  }>> {
    const buildFields = `builds[number,url,building,timestamp,duration,result]{0,${count}}`;
    const response = await this.client.get('/api/json', {
      params: {
        tree: `jobs[name,fullName,color,${buildFields},jobs[name,fullName,color,${buildFields},jobs[name,fullName,color,${buildFields}]]]`,
      },
      timeout: 8000,
    });
    const rawJobs = response.data.jobs || [];
    const flattened: Array<{
      name: string;
      fullName?: string;
      color: string;
      builds: Array<{
        number: number;
        url: string;
        building: boolean;
        timestamp: number;
        duration: number;
        result: string | null;
      }>;
    }> = [];

    const walk = (items: any[]) => {
      for (const item of items) {
        if (Array.isArray(item.builds)) {
          flattened.push({
            name: item.name,
            fullName: item.fullName || item.name,
            color: item.color,
            builds: item.builds,
          });
        }
        if (Array.isArray(item.jobs)) {
          walk(item.jobs);
        }
      }
    };
    walk(rawJobs);
    return flattened;
  }

  async getBuildHistory(jobName: string = JENKINS_JOB_NAME, count: number = 20): Promise<JenkinsBuildInfo[]> {
    const resolved = await this.resolveJobName(jobName);
    const response = await this.client.get(`${this.buildJobPath(resolved)}/api/json`, {
      params: {
        tree: `builds[number,url,result,building,duration,timestamp,displayName,description]{0,${count}}`,
      },
    });
    return response.data.builds || [];
  }

  async triggerBuild(jobName: string = JENKINS_JOB_NAME, parameters: Record<string, string>): Promise<number> {
    const resolved = await this.resolveJobName(jobName);
    const jobPath = this.buildJobPath(resolved);
    const crumbHeaders = await this.getCrumbHeaders();
    const hasParams = Object.keys(parameters).length > 0;

    let response = await this.client.post(
      `${jobPath}/${hasParams ? 'buildWithParameters' : 'build'}`,
      null,
      {
        params: hasParams ? parameters : undefined,
        headers: crumbHeaders,
        maxRedirects: 0,
        validateStatus: (s) => s === 201 || s === 302 || s === 400 || s === 405,
      }
    );

    // If job does not accept parameters, retry against /build
    if (hasParams && (response.status === 400 || response.status === 405)) {
      response = await this.client.post(
        `${jobPath}/build`,
        null,
        {
          headers: crumbHeaders,
          maxRedirects: 0,
          validateStatus: (s) => s === 201 || s === 302,
        }
      );
    }

    if (response.status !== 201 && response.status !== 302) {
      throw new Error(`Jenkins trigger returned unexpected HTTP ${response.status} for job '${resolved}'`);
    }

    const locationHeader = response.headers['location'] as string;
    if (locationHeader) {
      const match = locationHeader.match(/queue\/item\/(\d+)/);
      if (match) return parseInt(match[1]);
    }
    throw new Error(`Could not determine queue item ID from Jenkins response for job '${resolved}'`);
  }

  async getQueueItem(queueItemId: number): Promise<JenkinsQueueItem> {
    const response = await this.client.get(`/queue/item/${queueItemId}/api/json`);
    return response.data;
  }

  async waitForBuildStart(queueItemId: number, maxWaitMs: number = 120000): Promise<number | null> {
    const startTime = Date.now();
    while (Date.now() - startTime < maxWaitMs) {
      const item = await this.getQueueItem(queueItemId);
      if (item.executable?.number) {
        return item.executable.number;
      }
      await new Promise((r) => setTimeout(r, 3000));
    }
    return null;
  }

  getBuildUrl(jobName: string, buildNumber: number): string {
    return JENKINS_URL ? `${JENKINS_URL}${this.buildJobPath(jobName)}/${buildNumber}/` : '';
  }

  async getConsoleLog(jobName: string, buildNumber: number, start: number = 0): Promise<{ text: string; more: boolean; nextStart: number }> {
    try {
      const resolved = await this.resolveJobName(jobName);
      const response = await this.client.get(
        `${this.buildJobPath(resolved)}/${buildNumber}/logText/progressiveText`,
        {
          params: { start },
          responseType: 'text',
          headers: { Accept: 'text/plain' },
        }
      );
      const more = response.headers['x-more-data'] === 'true';
      const nextStart = parseInt(response.headers['x-text-size'] || '0');
      return { text: response.data as string, more, nextStart };
    } catch {
      return { text: '', more: false, nextStart: start };
    }
  }

  async abortBuild(jobName: string, buildNumber: number): Promise<void> {
    const resolved = await this.resolveJobName(jobName);
    const crumbHeaders = await this.getCrumbHeaders();
    await this.client.post(`${this.buildJobPath(resolved)}/${buildNumber}/stop`, null, { headers: crumbHeaders });
  }

  async getConsoleText(jobName: string, buildNumber: number): Promise<string> {
    try {
      const resolved = await this.resolveJobName(jobName);
      const response = await this.client.get(
        `${this.buildJobPath(resolved)}/${buildNumber}/consoleText`,
        { timeout: 15000, responseType: 'text' }
      );
      return typeof response.data === 'string' ? response.data : '';
    } catch {
      return '';
    }
  }

  async getTestReport(jobName: string, buildNumber: number): Promise<any> {
    try {
      const resolved = await this.resolveJobName(jobName);
      const response = await this.client.get(
        `${this.buildJobPath(resolved)}/${buildNumber}/testReport/api/json`,
        { timeout: 8000 }
      );
      return response.data;
    } catch {
      return null;
    }
  }

  async getAllureReport(jobName: string, buildNumber: number): Promise<string | null> {
    try {
      const resolved = await this.resolveJobName(jobName);
      const response = await this.client.get(
        `${this.buildJobPath(resolved)}/${buildNumber}/allure/api/json`,
        { timeout: 6000, validateStatus: (s) => s < 500 }
      );
      if (response.status === 200) {
        return `${JENKINS_URL}${this.buildJobPath(resolved)}/${buildNumber}/allure/`;
      }
    } catch {}
    return null;
  }

  async getJobParameters(jobName: string = JENKINS_JOB_NAME): Promise<any[]> {
    const jobInfo = await this.getJobInfo(jobName);
    const paramProp = jobInfo.property?.find((p: any) => p.parameterDefinitions);
    return paramProp?.parameterDefinitions || [];
  }
}

export const jenkinsService = new JenkinsService();
export default jenkinsService;
