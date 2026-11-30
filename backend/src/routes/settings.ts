import { Router, Request, Response, NextFunction } from 'express';
import prisma from '../db/client';
import { authenticate, requireAdmin, AuthRequest } from '../middleware/auth';
import {
  JENKINS_URL,
  JENKINS_USER,
  JENKINS_TOKEN,
  JENKINS_JOB_NAME,
  GITHUB_TOKEN,
  GITHUB_REPO_OWNER,
  GITHUB_REPO_NAME,
  NODE_ENV,
} from '../config';

const router = Router();

router.get('/', async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const settings = await prisma.setting.findMany();
    const result: Record<string, any> = {};
    for (const s of settings) {
      try { result[s.key] = JSON.parse(s.value); } catch { result[s.key] = s.value; }
    }
    // Add read-only integration status (no credentials leaked)
    result['jenkinsConfigured'] = !!(JENKINS_URL && JENKINS_USER && JENKINS_TOKEN);
    result['githubConfigured'] = !!(GITHUB_TOKEN && GITHUB_REPO_OWNER);
    result['environment'] = NODE_ENV;
    result['jenkinsUrl'] = JENKINS_URL;
    result['jenkinsJobName'] = JENKINS_JOB_NAME;
    result['githubRepo'] = GITHUB_REPO_OWNER && GITHUB_REPO_NAME
      ? `${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}`
      : (GITHUB_REPO_NAME || '');
    res.json({ settings: result });
  } catch (err) { next(err); }
});

router.put('/:key', authenticate, requireAdmin, async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const key = req.params.key as string;
    const { value } = req.body;
    // Protect sensitive keys from direct overwrite without env
    const protectedKeys = ['jenkinsToken', 'githubToken', 'webhookSecret'];
    if (protectedKeys.includes(key)) {
      res.status(403).json({ error: 'Sensitive credentials must be configured via environment variables (.env)' });
      return;
    }
    const setting = await prisma.setting.upsert({
      where: { key },
      update: { value: JSON.stringify(value) },
      create: { key, value: JSON.stringify(value) },
    });
    res.json({ setting });
  } catch (err) { next(err); }
});

export default router;
