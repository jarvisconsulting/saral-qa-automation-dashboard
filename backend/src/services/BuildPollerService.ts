import prisma from '../db/client';
import { JENKINS_URL } from '../config';
import { jenkinsService } from './JenkinsService';
import { webSocketService } from './WebSocketService';
import { logParserService, ParsedTestCase } from './LogParserService';

type ActiveBuild = {
  executionId: string;
  jenkinsJobName: string;
  jenkinsBuildNumber: number;
  logOffset: number;
};

type CompletedMetrics = {
  status: string;
  totalTests: number;
  passedTests: number;
  failedTests: number;
  skippedTests: number;
  errorDetails: string | null;
  testResults: ParsedTestCase[];
};

const normalizeJobKey = (name: string): string =>
  name.toLowerCase().replace(/[-_\s/]+/g, '_').replace(/^_+|_+$/g, '');

const stripScheduleTokens = (name: string): string =>
  normalizeJobKey(name.replace(/\b(scheduled?|nightly|cron)\b/gi, ' '));

const mapJenkinsResultToStatus = (result: string | null | undefined, fallback = 'UNKNOWN'): string => {
  switch (result) {
    case 'SUCCESS': return 'PASSED';
    case 'FAILURE': return 'FAILED';
    case 'ABORTED': return 'CANCELLED';
    case 'UNSTABLE': return 'FAILED';
    default: return fallback;
  }
};

class BuildPollerService {
  private activeBuilds: Map<string, ActiveBuild> = new Map();
  private pollingInterval: NodeJS.Timeout | null = null;
  private readonly POLL_INTERVAL_MS = 6000; // 6 seconds for fast reactivity
  private isScanning = false;
  private pendingImports = new Set<string>();
  private backfilledIds = new Set<string>();
  private lastScanAt = 0;
  private activeScanPromise: Promise<{ newBuilds: number; updatedBuilds: number; error?: string }> | null = null;

  /**
   * Ensure Jenkins builds are synced recently before serving dashboard/history data.
   * Crucial for Cloud Run where background timers pause when the container is idle.
   */
  async ensureRecentSync(staleAfterMs = 20000, waitTimeoutMs = 4500): Promise<void> {
    if (!jenkinsService.isConfigured) return;
    if (Date.now() - this.lastScanAt < staleAfterMs && !this.activeScanPromise) {
      return;
    }

    const scanPromise = this.activeScanPromise || this.scanExternalJenkinsBuilds();
    await Promise.race([
      scanPromise.catch(() => {}),
      new Promise<void>((resolve) => setTimeout(resolve, waitTimeoutMs)),
    ]);
  }

  startPolling(): void {
    if (this.pollingInterval) return;
    this.pollingInterval = setInterval(async () => {
      try {
        await this.pollAllActiveBuilds();
        await this.scanExternalJenkinsBuilds();
      } catch (err) {
        console.error('[BuildPoller] Polling cycle error:', err);
      }
    }, this.POLL_INTERVAL_MS);
    console.log('[BuildPoller] Started polling for active Jenkins builds (interval: 6s)');
  }

  stopPolling(): void {
    if (this.pollingInterval) {
      clearInterval(this.pollingInterval);
      this.pollingInterval = null;
    }
  }

  trackBuild(executionId: string, jenkinsJobName: string, jenkinsBuildNumber: number): void {
    this.activeBuilds.set(executionId, {
      executionId,
      jenkinsJobName,
      jenkinsBuildNumber,
      logOffset: 0,
    });
    console.log(`[BuildPoller] Tracking build ${jenkinsJobName}#${jenkinsBuildNumber} for execution ${executionId}`);
  }

  stopTracking(executionId: string): void {
    this.activeBuilds.delete(executionId);
  }

  async pollAllActiveBuilds(): Promise<void> {
    for (const [executionId, build] of this.activeBuilds) {
      try {
        await this.pollBuild(executionId, build);
      } catch (err) {
        console.error(`[BuildPoller] Error polling build ${executionId}:`, err);
      }
    }
  }

  private async pollBuild(executionId: string, build: ActiveBuild): Promise<void> {
    if (!jenkinsService.isConfigured) return;

    // Get build info
    const buildInfo = await jenkinsService.getBuildInfo(build.jenkinsJobName, build.jenkinsBuildNumber);

    // Fetch new console log lines
    const logResult = await jenkinsService.getConsoleLog(
      build.jenkinsJobName,
      build.jenkinsBuildNumber,
      build.logOffset
    );

    if (logResult.text) {
      build.logOffset = logResult.nextStart;
      webSocketService.emitLogAppend(executionId, logResult.text);
    }

    // Map Jenkins result to our status
    let status = buildInfo.building
      ? 'RUNNING'
      : mapJenkinsResultToStatus(buildInfo.result);

    const updates: any = { status, updatedAt: new Date() };

    if (!buildInfo.building) {
      updates.endTime = new Date(buildInfo.timestamp + buildInfo.duration);
      updates.duration = Math.round(buildInfo.duration / 1000);

      // Try to get Allure report URL
      const allureUrl = await jenkinsService.getAllureReport(build.jenkinsJobName, build.jenkinsBuildNumber);
      if (allureUrl) {
        updates.allureReportUrl = allureUrl;
      }

      const metrics = await this.collectCompletedBuildMetrics(
        build.jenkinsJobName,
        build.jenkinsBuildNumber,
        status
      );
      status = metrics.status;
      updates.status = status;
      updates.totalTests = metrics.totalTests;
      updates.passedTests = metrics.passedTests;
      updates.failedTests = metrics.failedTests;
      updates.skippedTests = metrics.skippedTests;
      if (metrics.errorDetails) {
        updates.errorDetails = metrics.errorDetails;
      }

      if (metrics.testResults.length > 0) {
        await prisma.testResult.deleteMany({ where: { executionId } });
        await prisma.testResult.createMany({
          data: metrics.testResults.map((tr) => ({
            executionId,
            name: tr.name,
            status: tr.status,
            error: tr.error || null,
          })),
        });
      }
    }

    await prisma.execution.update({ where: { id: executionId }, data: updates });
    webSocketService.emitExecutionUpdated(executionId, updates);

    if (!buildInfo.building) {
      this.stopTracking(executionId);
      webSocketService.emitExecutionCompleted(executionId, {
        status,
        jenkinsBuildNumber: build.jenkinsBuildNumber,
        duration: updates.duration,
      });
      console.log(`[BuildPoller] Build ${executionId} completed: ${status}`);
    }
  }

  /**
   * Collect parsed test metrics from Jenkins console logs and JUnit testReport API fallback.
   */
  private async collectCompletedBuildMetrics(
    jobName: string,
    buildNumber: number,
    initialStatus: string
  ): Promise<CompletedMetrics> {
    let status = initialStatus;
    let totalTests = 0;
    let passedTests = 0;
    let failedTests = 0;
    let skippedTests = 0;
    let errorDetails: string | null = null;
    let testResults: ParsedTestCase[] = [];

    try {
      const consoleText = await jenkinsService.getConsoleText(jobName, buildNumber);
      if (consoleText) {
        const parsed = logParserService.parseLog(consoleText);
        totalTests = parsed.total;
        passedTests = parsed.passed;
        failedTests = parsed.failed;
        skippedTests = parsed.skipped;
        testResults = parsed.testResults;

        if (parsed.failed > 0 || parsed.hasExecutionFailure) {
          status = 'FAILED';
        } else if (parsed.total > 0 && parsed.failed === 0 && (initialStatus === 'PASSED' || consoleText.includes('Finished: SUCCESS'))) {
          status = 'PASSED';
        }
      }

      // Fallback to Jenkins JUnit/TestNG XML testReport API when console regex yields 0 tests
      if (totalTests === 0) {
        const report = await jenkinsService.getTestReport(jobName, buildNumber);
        if (report && (typeof report.passCount === 'number' || typeof report.failCount === 'number')) {
          passedTests = report.passCount || 0;
          failedTests = report.failCount || 0;
          skippedTests = report.skipCount || 0;
          totalTests = passedTests + failedTests + skippedTests;

          if (Array.isArray(report.suites)) {
            for (const suite of report.suites) {
              if (!Array.isArray(suite.cases)) continue;
              for (const c of suite.cases) {
                const caseStatus: 'PASSED' | 'FAILED' | 'SKIPPED' =
                  c.status === 'FAILED' || c.status === 'REGRESSION'
                    ? 'FAILED'
                    : c.status === 'SKIPPED'
                      ? 'SKIPPED'
                      : 'PASSED';
                testResults.push({
                  name: c.name || c.className || 'Test Case',
                  status: caseStatus,
                  error: c.errorDetails ? String(c.errorDetails).slice(0, 300) : undefined,
                });
              }
            }
          }

          if (failedTests > 0) status = 'FAILED';
          else if (totalTests > 0 && status !== 'CANCELLED') status = 'PASSED';
        }
      }

      if (failedTests > 0 && testResults.length > 0) {
        const firstFail = testResults.find((t) => t.status === 'FAILED');
        if (firstFail) {
          errorDetails = `${firstFail.name}: ${firstFail.error || 'Failed'}`;
        }
      }

      if (totalTests === 0 && status === 'FAILED') {
        failedTests = 1;
        totalTests = 1;
      }
    } catch (parseErr) {
      console.error(`[BuildPoller] Error extracting test metrics for ${jobName}#${buildNumber}:`, parseErr);
    }

    return { status, totalTests, passedTests, failedTests, skippedTests, errorDetails, testResults };
  }

  /**
   * Scan Jenkins for external builds (triggered directly from Jenkins UI, CLI, or timers).
   * Automatically ingests active running builds into Live Executions and reconciles completed builds.
   */
  async scanExternalJenkinsBuilds(): Promise<{ newBuilds: number; updatedBuilds: number; error?: string }> {
    if (!jenkinsService.isConfigured) {
      return { newBuilds: 0, updatedBuilds: 0, error: 'Jenkins is not configured' };
    }
    if (this.activeScanPromise) {
      return this.activeScanPromise;
    }

    this.activeScanPromise = this.performScan();
    try {
      return await this.activeScanPromise;
    } finally {
      this.activeScanPromise = null;
    }
  }

  private async performScan(): Promise<{ newBuilds: number; updatedBuilds: number; error?: string }> {
    if (this.isScanning) return { newBuilds: 0, updatedBuilds: 0 };
    this.isScanning = true;
    let newBuilds = 0;
    let updatedBuilds = 0;

    try {
      const modules = await prisma.automationModule.findMany({
        where: { isActive: true },
      });
      if (modules.length === 0) return { newBuilds: 0, updatedBuilds: 0 };

      const exactMap = new Map<string, typeof modules[0]>();
      const normalizedMap = new Map<string, typeof modules[0]>();
      for (const m of modules) {
        if (m.jenkinsJobName) {
          exactMap.set(m.jenkinsJobName.toLowerCase(), m);
          normalizedMap.set(normalizeJobKey(m.jenkinsJobName), m);
        }
        exactMap.set(m.name.toLowerCase(), m);
        normalizedMap.set(normalizeJobKey(m.name), m);
      }

      // Fetch recent builds across Jenkins (including nested folder jobs)
      const jobs = await jenkinsService.getAllRecentBuilds(20);

      // Load existing Jenkins-linked executions in one batch query for fast matching
      const existingExecs = await prisma.execution.findMany({
        where: { jenkinsBuildNumber: { not: null } },
        select: {
          id: true,
          moduleId: true,
          jenkinsJobName: true,
          jenkinsBuildNumber: true,
          status: true,
          totalTests: true,
        },
      });
      const existingByJobBuild = new Map<string, typeof existingExecs[0]>();
      for (const e of existingExecs) {
        if (e.jenkinsJobName && e.jenkinsBuildNumber != null) {
          existingByJobBuild.set(`${e.jenkinsJobName.toLowerCase()}#${e.jenkinsBuildNumber}`, e);
          existingByJobBuild.set(`${normalizeJobKey(e.jenkinsJobName)}#${e.jenkinsBuildNumber}`, e);
        }
      }

      for (const job of jobs) {
        const jobIdentifier = job.fullName || job.name;
        const mod =
          exactMap.get(jobIdentifier.toLowerCase()) ||
          exactMap.get(job.name.toLowerCase()) ||
          normalizedMap.get(normalizeJobKey(jobIdentifier)) ||
          normalizedMap.get(normalizeJobKey(job.name)) ||
          normalizedMap.get(stripScheduleTokens(jobIdentifier)) ||
          normalizedMap.get(stripScheduleTokens(job.name));

        if (!mod || !job.builds || job.builds.length === 0) continue;

        // Process builds from oldest to newest so history stays chronological
        const sortedBuilds = [...job.builds].sort((a, b) => a.number - b.number);

        for (const build of sortedBuilds) {
          const importKey = `${jobIdentifier}#${build.number}`;
          if (this.pendingImports.has(importKey)) continue;

          const existing =
            existingByJobBuild.get(`${jobIdentifier.toLowerCase()}#${build.number}`) ||
            existingByJobBuild.get(`${normalizeJobKey(jobIdentifier)}#${build.number}`);

          if (!existing) {
            this.pendingImports.add(importKey);
            try {
              const created = await this.importExternalBuild(mod, jobIdentifier, build);
              if (created) newBuilds++;
            } finally {
              this.pendingImports.delete(importKey);
            }
          } else if (existing.status === 'RUNNING' || existing.status === 'QUEUED' || existing.status === 'PENDING') {
            if (build.building) {
              if (!this.activeBuilds.has(existing.id)) {
                this.trackBuild(existing.id, jobIdentifier, build.number);
              }
            } else {
              // Build finished on Jenkins while Cloud Run was idle — finalize it immediately!
              await this.pollBuild(existing.id, {
                executionId: existing.id,
                jenkinsJobName: jobIdentifier,
                jenkinsBuildNumber: build.number,
                logOffset: 0,
              });
              updatedBuilds++;
            }
          } else if (
            existing.totalTests === 0 &&
            !build.building &&
            !this.backfilledIds.has(existing.id) &&
            ['PASSED', 'FAILED', 'UNKNOWN'].includes(existing.status)
          ) {
            this.backfilledIds.add(existing.id);
            const metrics = await this.collectCompletedBuildMetrics(
              jobIdentifier,
              build.number,
              mapJenkinsResultToStatus(build.result, existing.status)
            );
            if (metrics.totalTests > 0 || metrics.status !== existing.status) {
              await prisma.execution.update({
                where: { id: existing.id },
                data: {
                  status: metrics.status,
                  totalTests: metrics.totalTests,
                  passedTests: metrics.passedTests,
                  failedTests: metrics.failedTests,
                  skippedTests: metrics.skippedTests,
                  ...(metrics.errorDetails ? { errorDetails: metrics.errorDetails } : {}),
                },
              });
              if (metrics.testResults.length > 0) {
                await prisma.testResult.deleteMany({ where: { executionId: existing.id } });
                await prisma.testResult.createMany({
                  data: metrics.testResults.map((tr) => ({
                    executionId: existing.id,
                    name: tr.name,
                    status: tr.status,
                    error: tr.error || null,
                  })),
                });
              }
              updatedBuilds++;
            }
          }
        }
      }

      this.lastScanAt = Date.now();
      return { newBuilds, updatedBuilds };
    } catch (err: any) {
      console.error('[BuildPoller] Error scanning external Jenkins builds:', err?.message || err);
      return { newBuilds, updatedBuilds, error: err?.message || 'Failed to scan Jenkins builds' };
    } finally {
      this.isScanning = false;
    }
  }

  /**
   * Import an externally-triggered Jenkins build into PostgreSQL and broadcast to connected clients
   */
  private async importExternalBuild(
    mod: { id: string; name: string; displayName: string; jenkinsJobName: string | null; platform: string; framework: string },
    jenkinsJobName: string,
    build: { number: number; url: string; building: boolean; timestamp: number; duration: number; result: string | null }
  ): Promise<boolean> {
    try {
      console.log(`[BuildPoller] Discovered external Jenkins build: ${jenkinsJobName}#${build.number} (building=${build.building})`);

      const buildInfo = await jenkinsService.getBuildInfo(jenkinsJobName, build.number);

      // Extract parameters
      const paramAction = buildInfo.actions?.find((a: any) => a.parameters);
      const params = paramAction?.parameters || [];
      const testCommand = params.find((p: any) => p.name === 'TEST_COMMAND')?.value || null;
      const webTags = params.find((p: any) => p.name === 'WEB_TAGS' || p.name === 'CUCUMBER_TAGS')?.value || null;
      const androidDeviceType = params.find((p: any) => p.name === 'ANDROID_DEVICE_TYPE')?.value || null;
      const emulatorName = params.find((p: any) => p.name === 'EMULATOR_NAME')?.value || null;
      const emailRecipients = params.find((p: any) => p.name === 'EMAIL')?.value || null;

      // Extract cause / triggeredBy
      const causeAction = buildInfo.actions?.find((a: any) => a.causes);
      const firstCause = causeAction?.causes?.[0];
      const triggeredBy = firstCause?.userName || firstCause?.userId || firstCause?.shortDescription || 'Jenkins';

      let triggerType = 'MANUAL';
      const causeDesc = (firstCause?.shortDescription || '').toLowerCase();
      if (/\bscheduled?\b/i.test(jenkinsJobName) || causeDesc.includes('timer') || causeDesc.includes('schedule') || causeDesc.includes('periodic')) {
        triggerType = 'SCHEDULED';
      } else if (causeDesc.includes('push') || causeDesc.includes('github') || causeDesc.includes('webhook')) {
        triggerType = 'WEBHOOK';
      }

      const startTime = new Date(buildInfo.timestamp || build.timestamp);
      const jenkinsBuildUrl = jenkinsService.getBuildUrl(jenkinsJobName, build.number) || buildInfo.url || build.url;

      // Case 1: Build is currently RUNNING on Jenkins
      if (build.building) {
        const execution = await prisma.execution.create({
          data: {
            moduleId: mod.id,
            jenkinsJobName,
            jenkinsBuildNumber: build.number,
            jenkinsBuildUrl,
            testCommand,
            triggerType,
            platform: mod.platform,
            framework: mod.framework,
            environment: 'staging',
            branch: 'main',
            status: 'RUNNING',
            startTime,
            createdAt: startTime,
            triggeredBy,
            webTags,
            androidDeviceType,
            emulatorName,
            emailRecipients,
          },
          include: {
            module: { select: { id: true, name: true, displayName: true, platform: true, color: true } },
          },
        });

        webSocketService.emitExecutionCreated(execution as any);
        this.trackBuild(execution.id, jenkinsJobName, build.number);
        console.log(`[BuildPoller] Successfully ingested RUNNING external build ${jenkinsJobName}#${build.number} -> Execution ${execution.id}`);
        return true;
      }

      // Case 2: Build has already completed on Jenkins
      const initialStatus = mapJenkinsResultToStatus(buildInfo.result || build.result, 'PASSED');
      const durationMs = buildInfo.duration || build.duration || 0;
      const endTime = new Date(startTime.getTime() + durationMs);
      const durationSec = Math.round(durationMs / 1000);

      const [allureReportUrl, metrics] = await Promise.all([
        jenkinsService.getAllureReport(jenkinsJobName, build.number),
        this.collectCompletedBuildMetrics(jenkinsJobName, build.number, initialStatus),
      ]);

      const execution = await prisma.execution.create({
        data: {
          moduleId: mod.id,
          jenkinsJobName,
          jenkinsBuildNumber: build.number,
          jenkinsBuildUrl,
          testCommand,
          triggerType,
          platform: mod.platform,
          framework: mod.framework,
          environment: 'staging',
          branch: 'main',
          status: metrics.status,
          startTime,
          endTime,
          createdAt: startTime,
          duration: durationSec,
          totalTests: metrics.totalTests,
          passedTests: metrics.passedTests,
          failedTests: metrics.failedTests,
          skippedTests: metrics.skippedTests,
          errorDetails: metrics.errorDetails,
          allureReportUrl,
          triggeredBy,
          webTags,
          androidDeviceType,
          emulatorName,
          emailRecipients,
          testResults: metrics.testResults.length > 0 ? {
            create: metrics.testResults.map((tr) => ({
              name: tr.name,
              status: tr.status,
              error: tr.error || null,
            })),
          } : undefined,
        },
        include: {
          module: { select: { id: true, name: true, displayName: true, platform: true, color: true } },
        },
      });

      webSocketService.emitExecutionCreated(execution as any);
      webSocketService.emitExecutionCompleted(execution.id, {
        status: metrics.status,
        jenkinsBuildNumber: build.number,
        duration: durationSec,
      });

      console.log(`[BuildPoller] Successfully ingested completed external build ${jenkinsJobName}#${build.number} -> Execution ${execution.id} (${metrics.status}, ${metrics.totalTests} tests)`);
      return true;
    } catch (importErr) {
      console.error(`[BuildPoller] Failed to import external build ${jenkinsJobName}#${build.number}:`, importErr);
      return false;
    }
  }

  // Resume tracking on server restart for RUNNING builds and backfill metrics
  async resumeActiveBuilds(): Promise<void> {
    if (!jenkinsService.isConfigured) return;

    // 1. Scan Jenkins to detect any external builds
    await this.scanExternalJenkinsBuilds();

    // 2. Resume tracking in-flight builds
    const runningExecutions = await prisma.execution.findMany({
      where: { status: { in: ['RUNNING', 'QUEUED', 'PENDING'] } },
    });
    for (const exec of runningExecutions) {
      if (exec.jenkinsBuildNumber && exec.jenkinsJobName) {
        this.trackBuild(exec.id, exec.jenkinsJobName, exec.jenkinsBuildNumber);
      }
    }
    console.log(`[BuildPoller] Resumed tracking ${runningExecutions.length} active builds`);

    // 3. Backfill any completed builds that currently have 0 tests recorded
    this.syncCompletedExecutionsWithoutMetrics().catch(console.error);
  }

  async syncCompletedExecutionsWithoutMetrics(): Promise<void> {
    if (!jenkinsService.isConfigured) return;
    try {
      const targetExecutions = await prisma.execution.findMany({
        where: {
          totalTests: 0,
          jenkinsBuildNumber: { not: null },
          jenkinsJobName: { not: null },
          status: { in: ['PASSED', 'FAILED', 'UNKNOWN'] },
        },
        take: 25,
        orderBy: { createdAt: 'desc' },
      });

      for (const exec of targetExecutions) {
        if (!exec.jenkinsJobName || !exec.jenkinsBuildNumber || this.backfilledIds.has(exec.id)) continue;
        this.backfilledIds.add(exec.id);

        const metrics = await this.collectCompletedBuildMetrics(
          exec.jenkinsJobName,
          exec.jenkinsBuildNumber,
          exec.status
        );
        if (metrics.totalTests === 0 && metrics.status === exec.status) continue;

        await prisma.execution.update({
          where: { id: exec.id },
          data: {
            status: metrics.status,
            totalTests: metrics.totalTests,
            passedTests: metrics.passedTests,
            failedTests: metrics.failedTests,
            skippedTests: metrics.skippedTests,
            ...(metrics.errorDetails ? { errorDetails: metrics.errorDetails } : {}),
          },
        });

        if (metrics.testResults.length > 0) {
          await prisma.testResult.deleteMany({ where: { executionId: exec.id } });
          await prisma.testResult.createMany({
            data: metrics.testResults.map((tr) => ({
              executionId: exec.id,
              name: tr.name,
              status: tr.status,
              error: tr.error || null,
            })),
          });
        }
        console.log(`[BuildPoller] Backfilled test metrics for execution ${exec.id} (${exec.jenkinsJobName}#${exec.jenkinsBuildNumber}): ${metrics.totalTests} total (${metrics.passedTests}P, ${metrics.failedTests}F)`);
      }
    } catch (err) {
      console.error('[BuildPoller] Error backfilling test metrics:', err);
    }
  }
}

export const buildPollerService = new BuildPollerService();
export default buildPollerService;
