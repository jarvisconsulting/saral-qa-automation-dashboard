import { Router, Request, Response, NextFunction } from 'express';
import prisma from '../db/client';
import { APP_TIMEZONE } from '../config';
import { buildPollerService } from '../services/BuildPollerService';

const router = Router();

const dayFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: APP_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const formatDay = (date: Date): string => dayFormatter.format(date);

router.get('/stats', async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    await buildPollerService.ensureRecentSync();

    const todayStr = formatDay(new Date());
    const recentWindow = new Date(Date.now() - 48 * 3600 * 1000);

    const [
      totalModules,
      activeExecutions,
      totalExecutions,
      recentWindowExecs,
      overallStats,
      recentExecutions,
      recentFailures,
    ] = await Promise.all([
      prisma.automationModule.count({ where: { isActive: true } }),
      prisma.execution.count({ where: { status: { in: ['RUNNING', 'QUEUED'] } } }),
      prisma.execution.count(),
      prisma.execution.findMany({
        where: {
          OR: [
            { startTime: { gte: recentWindow } },
            { startTime: null, createdAt: { gte: recentWindow } },
          ],
        },
        select: { startTime: true, createdAt: true, passedTests: true, failedTests: true, skippedTests: true, totalTests: true },
      }),
      prisma.execution.aggregate({
        _sum: { passedTests: true, failedTests: true, skippedTests: true, totalTests: true },
        _avg: { duration: true },
      }),
      prisma.execution.findMany({
        take: 10,
        orderBy: [{ createdAt: 'desc' }],
        include: { module: { select: { id: true, name: true, displayName: true, platform: true, color: true } } },
      }),
      prisma.execution.findMany({
        where: { failedTests: { gt: 0 } },
        take: 5,
        orderBy: [{ createdAt: 'desc' }],
        include: { module: { select: { name: true, displayName: true } } },
      }),
    ]);

    let todayPassed = 0;
    let todayFailed = 0;
    let todayTotal = 0;
    for (const e of recentWindowExecs) {
      if (formatDay(e.startTime || e.createdAt) === todayStr) {
        todayPassed += e.passedTests;
        todayFailed += e.failedTests;
        todayTotal += e.totalTests;
      }
    }

    const totalPassed = overallStats._sum.passedTests || 0;
    const totalFailed = overallStats._sum.failedTests || 0;
    const totalTests = overallStats._sum.totalTests || 0;
    const passRate = totalTests > 0 ? Math.round((totalPassed / totalTests) * 100) : 0;

    res.json({
      totalModules,
      activeExecutions,
      totalExecutions,
      todayPassed,
      todayFailed,
      todayTotal,
      totalPassed,
      totalFailed,
      totalSkipped: overallStats._sum.skippedTests || 0,
      totalTests,
      passRate,
      avgDuration: Math.round(overallStats._avg.duration || 0),
      recentExecutions,
      recentFailures,
      environment: 'staging',
    });
  } catch (err) {
    next(err);
  }
});

router.get('/trends', async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    await buildPollerService.ensureRecentSync();

    const days = parseInt(req.query.days as string || '30');
    const since = new Date();
    since.setDate(since.getDate() - days);

    const executions = await prisma.execution.findMany({
      where: {
        status: { notIn: ['PENDING', 'QUEUED'] },
        OR: [
          { startTime: { gte: since } },
          { startTime: null, createdAt: { gte: since } },
        ],
      },
      select: { startTime: true, createdAt: true, passedTests: true, failedTests: true, skippedTests: true, duration: true },
    });

    executions.sort((a, b) => (a.startTime || a.createdAt).getTime() - (b.startTime || b.createdAt).getTime());

    // Group by actual execution calendar day in APP_TIMEZONE
    const trendMap = new Map<string, { date: string; passed: number; failed: number; skipped: number; executions: number; totalDuration: number }>();
    for (const e of executions) {
      const day = formatDay(e.startTime || e.createdAt);
      if (!trendMap.has(day)) {
        trendMap.set(day, { date: day, passed: 0, failed: 0, skipped: 0, executions: 0, totalDuration: 0 });
      }
      const d = trendMap.get(day)!;
      d.passed += e.passedTests;
      d.failed += e.failedTests;
      d.skipped += e.skippedTests;
      d.executions += 1;
      d.totalDuration += e.duration || 0;
    }

    res.json(Array.from(trendMap.values()).map(d => ({
      ...d,
      avgDuration: d.executions > 0 ? Math.round(d.totalDuration / d.executions) : 0,
    })));
  } catch (err) {
    next(err);
  }
});

export default router;
