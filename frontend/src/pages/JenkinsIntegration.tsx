import React, { useState } from 'react';
import { Server, CheckCircle2, XCircle, RotateCw, ExternalLink, Terminal, Shield, Layers } from 'lucide-react';
import { useJenkinsStatus, useJenkinsJob, useJenkinsJobParameters, useJenkinsJobs, useSettings } from '../api/hooks';
import { LoadingSpinner } from '../components/ui/LoadingSpinner';

export const JenkinsIntegration: React.FC = () => {
  const { data: status, isLoading, refetch } = useJenkinsStatus();
  const { data: settingsData } = useSettings();
  const { data: jobsData } = useJenkinsJobs();
  const jobsList = jobsData?.jobs || [];

  const [selectedJob, setSelectedJob] = useState('event_module_automation');

  const activeJob = selectedJob || (jobsList[0]?.name ?? 'event_module_automation');
  const { data: jobData } = useJenkinsJob(activeJob);
  const { data: paramsData } = useJenkinsJobParameters(activeJob);

  const job = jobData?.job;
  const parameters = paramsData?.parameters || [];

  const jenkinsUrl = (status as any)?.url || settingsData?.settings?.jenkinsUrl || '';
  const jenkinsHost = jenkinsUrl ? (() => { try { return new URL(jenkinsUrl).host; } catch { return jenkinsUrl; } })() : '';

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <Server className="w-5 h-5 text-blue-600" />
            <span>Jenkins Linux VM Pipeline Integration</span>
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Direct integration with QA execution pipeline ({jenkinsUrl ? <code className="font-mono">{jenkinsUrl}</code> : <span>configured via JENKINS_URL</span>})
          </p>
        </div>

        <button
          onClick={() => refetch()}
          className="btn-secondary text-xs py-2 px-3 flex items-center gap-1.5 self-start sm:self-auto"
        >
          <RotateCw className="w-3.5 h-3.5" />
          <span>Test Connection</span>
        </button>
      </div>

      {/* Connection Status Card */}
      <div className="card p-5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div
              className={`w-3 h-3 rounded-full ${
                status?.connected ? 'bg-emerald-500 animate-pulse' : 'bg-red-500'
              }`}
            />
            <div>
              <h3 className="font-bold text-sm text-slate-900 dark:text-white">
                {status?.connected ? 'Connected to Jenkins Server' : 'Jenkins Disconnected'}
              </h3>
              <p className="text-xs text-slate-400 font-mono mt-0.5">
                Target: {jenkinsUrl || 'Configured via JENKINS_URL'} • Primary Pipeline: <code>{activeJob}</code>
              </p>
            </div>
          </div>

          <span
            className={`px-2.5 py-1 rounded-full text-xs font-semibold border ${
              status?.connected
                ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800'
                : 'bg-red-50 text-red-700 border-red-200 dark:bg-red-950/40 dark:text-red-300 dark:border-red-800'
            }`}
          >
            {status?.connected ? `v${status.version || '2.x'}` : 'Offline / Unreachable'}
          </span>
        </div>

        {!status?.connected && (
          <div className="mt-4 p-4 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/40 text-xs text-amber-800 dark:text-amber-300 leading-relaxed space-y-3">
            <div className="flex items-center justify-between">
              <p className="font-semibold text-amber-900 dark:text-amber-200">
                Jenkins Connection Diagnostics:
              </p>
              <button
                type="button"
                onClick={() => refetch()}
                className="px-2.5 py-1 text-[11px] bg-amber-200/80 dark:bg-amber-900/60 hover:bg-amber-300 dark:hover:bg-amber-800 text-amber-900 dark:text-amber-100 rounded font-medium transition-colors"
              >
                Retry Connection
              </button>
            </div>

            {/* Environment Variable Detection */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 py-1 text-[11px] font-mono">
              <div className="flex items-center gap-1.5 p-2 rounded bg-white/70 dark:bg-slate-900/50 border border-amber-200/60 dark:border-amber-900/40">
                <span>{status?.hasUrl ? '✅' : '❌'}</span>
                <span>JENKINS_URL: {status?.hasUrl ? 'Detected' : 'Missing'}</span>
              </div>
              <div className="flex items-center gap-1.5 p-2 rounded bg-white/70 dark:bg-slate-900/50 border border-amber-200/60 dark:border-amber-900/40">
                <span>{status?.hasUser ? '✅' : '❌'}</span>
                <span>JENKINS_USER: {status?.hasUser ? 'Detected' : 'Missing'}</span>
              </div>
              <div className="flex items-center gap-1.5 p-2 rounded bg-white/70 dark:bg-slate-900/50 border border-amber-200/60 dark:border-amber-900/40">
                <span>{status?.hasToken ? '✅' : '❌'}</span>
                <span>JENKINS_TOKEN: {status?.hasToken ? 'Detected' : 'Missing'}</span>
              </div>
            </div>

            {/* Exact Error Feedback */}
            {status?.error && (
              <div className="p-2.5 rounded bg-red-100/90 dark:bg-red-950/70 border border-red-300 dark:border-red-900/60 text-red-800 dark:text-red-200 font-mono text-[11px] break-all">
                <span className="font-bold">Failure Reason:</span> {status.error}
              </div>
            )}

            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Target Server:{' '}
              <code className="text-amber-700 dark:text-amber-300">{status?.url || jenkinsUrl || 'Not configured'}</code>.
              Configure these in Google Cloud Run environment variables (production) or <code>backend/.env</code> (local).
            </p>
          </div>
        )}
      </div>

      {/* Discovered Pipeline Parameters */}
      <div className="card p-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
          <div>
            <h3 className="font-semibold text-sm text-slate-900 dark:text-white flex items-center gap-2">
              <Layers className="w-4 h-4 text-blue-500" />
              <span>Discovered Jenkins Pipeline Parameters</span>
            </h3>
            <p className="text-xs text-slate-400">
              Live parameters extracted directly from Jenkins for <code>{activeJob}</code>
            </p>
          </div>

          <div className="flex items-center gap-2">
            <span className="text-xs text-slate-400 font-medium">Select Job:</span>
            <select
              value={activeJob}
              onChange={(e) => setSelectedJob(e.target.value)}
              className="text-xs font-mono p-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white"
            >
              {(jobsList.length > 0 ? jobsList : [
                { name: 'event_module_automation' },
                { name: 'Saral_Web_Automation' },
                { name: 'form_builder_automation' },
                { name: 'mann_ki_baat_automation' },
                { name: 'saral_attendance_automation' },
                { name: 'saral-android-automation' },
                { name: 'voters_outreach_automation' },
              ]).map((j: any) => (
                <option key={j.name} value={j.name}>
                  {j.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="space-y-3">
          {parameters.length > 0 ? (
            parameters.map((param: any) => (
              <div
                key={param.name}
                className="p-3 rounded-lg border border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-850 text-xs"
              >
                <div className="flex items-center justify-between mb-1 font-mono">
                  <span className="font-bold text-blue-600 dark:text-blue-400">{param.name}</span>
                  <span className="text-[10px] uppercase px-1.5 py-0.5 rounded bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-300 font-semibold">
                    {param.type}
                  </span>
                </div>
                <p className="text-slate-500 text-[11px] mb-2">{param.description}</p>
                {param.choices && (
                  <div className="flex flex-wrap gap-1">
                    {param.choices.slice(0, 8).map((ch: string) => (
                      <span
                        key={ch}
                        className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300"
                      >
                        {ch}
                      </span>
                    ))}
                    {param.choices.length > 8 && (
                      <span className="text-[10px] text-slate-400 px-1 py-0.5">
                        +{param.choices.length - 8} more choices
                      </span>
                    )}
                  </div>
                )}
              </div>
            ))
          ) : (
            <div className="text-center py-8 text-xs text-slate-400 italic">
              Discovered pipeline parameters: <code>TEST_COMMAND</code> (35+ scripts),{' '}
              <code>ANDROID_DEVICE_TYPE</code> (virtual/real), <code>EMULATOR_NAME</code>{' '}
              (DEVICE-ANDROID-5 through 16), <code>WEB_TAGS</code>, <code>EMAIL</code>.
            </div>
          )}
        </div>
      </div>

      {/* Linux VM Architecture Info */}
      <div className="card p-5">
        <h3 className="font-semibold text-sm text-slate-900 dark:text-white mb-2">
          Execution Environment Specifications (Linux VM)
        </h3>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
          <div className="space-y-1.5 text-slate-600 dark:text-slate-400">
            <div>
              <span className="font-semibold text-slate-800 dark:text-slate-200">OS:</span> Linux VM
              (Ubuntu Server)
            </div>
            <div>
              <span className="font-semibold text-slate-800 dark:text-slate-200">Jenkins URL:</span>{' '}
              <code className="font-mono">{jenkinsUrl || 'Configured via JENKINS_URL'}</code>
            </div>
            <div>
              <span className="font-semibold text-slate-800 dark:text-slate-200">Target URL:</span>{' '}
              <code>https://zila-staging.ccdms.in</code> (STAGING)
            </div>
            <div>
              <span className="font-semibold text-slate-800 dark:text-slate-200">Test Container:</span>{' '}
              Docker with KVM hardware acceleration (<code>/dev/kvm</code>)
            </div>
          </div>
          <div className="space-y-1.5 text-slate-600 dark:text-slate-400">
            <div>
              <span className="font-semibold text-slate-800 dark:text-slate-200">VNC Display:</span>{' '}
              Xvfb :99 + x11vnc :5900 + noVNC :6080
            </div>
            <div>
              <span className="font-semibold text-slate-800 dark:text-slate-200">noVNC URL:</span>{' '}
              {jenkinsHost ? (
                <a
                  href={`http://${jenkinsHost.split(':')[0]}:6080/vnc.html`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-blue-600 dark:text-blue-400 hover:underline"
                >
                  http://{jenkinsHost.split(':')[0]}:6080/vnc.html
                </a>
              ) : (
                <span className="text-slate-400">Available on VM port 6080</span>
              )}
            </div>
            <div>
              <span className="font-semibold text-slate-800 dark:text-slate-200">Android SDK:</span>{' '}
              <code>/opt/android-sdk</code> (AVD user: <code>qateam</code>)
            </div>
            <div>
              <span className="font-semibold text-slate-800 dark:text-slate-200">Reporting:</span> Allure
              v2.21 + nodemailer
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
