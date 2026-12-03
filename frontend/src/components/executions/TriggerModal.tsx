import React, { useState, useMemo, useEffect } from 'react';
import { Play, AlertCircle, Info, Smartphone, Search, Tag, Check, Filter } from 'lucide-react';
import { Modal } from '../ui/Modal';
import { useModules, useTriggerExecution, useJenkinsJobParameters } from '../../api/hooks';

interface TriggerModalProps {
  isOpen: boolean;
  onClose: () => void;
  defaultModuleId?: string;
}

const TAG_CATEGORIES = [
  { id: 'all', label: 'All' },
  { id: 'core', label: 'Smoke & Regression', match: ['smoke', 'regression'] },
  { id: 'auth', label: 'Login & Auth', match: ['login', 'otp', 'totp', 'logout'] },
  { id: 'users', label: 'User Management', match: ['user', 'profile', 'sso'] },
  { id: 'data', label: 'Data Entry', match: ['dataentry', 'qcflow', 'search'] },
  { id: 'abhiyan', label: 'Abhiyan', match: ['abhiyan'] },
  { id: 'er', label: 'Elected Reps (ER)', match: ['er', 'loksabha', 'vidhansabha', 'rajyasabha', 'mlc', 'panchayat', 'municipal'] },
  { id: 'sangathan', label: 'Sangathan', match: ['sangathan', 'shaktikendra', 'panna', 'booth', 'mandal', 'zila'] },
  { id: 'campaigns', label: 'Campaigns & Forms', match: ['campaign', 'buildform'] },
];

export const TriggerModal: React.FC<TriggerModalProps> = ({
  isOpen,
  onClose,
  defaultModuleId,
}) => {
  const { data: modulesData } = useModules();
  const triggerMutation = useTriggerExecution();

  const modules = modulesData?.modules || [];
  const [selectedModuleId, setSelectedModuleId] = useState<string>(
    defaultModuleId || (modules[0]?.id ?? '')
  );

  useEffect(() => {
    if (defaultModuleId) {
      setSelectedModuleId(defaultModuleId);
    } else if (modules.length > 0 && !selectedModuleId) {
      setSelectedModuleId(modules[0].id);
    }
  }, [defaultModuleId, modules]);

  const currentModule = modules.find((m) => m.id === selectedModuleId) || modules[0];

  // Fetch live Jenkins parameter definitions for this specific job
  const { data: paramsData, isLoading: isLoadingParams } = useJenkinsJobParameters(
    currentModule?.jenkinsJobName || currentModule?.name || ''
  );

  const jenkinsParameters: any[] = paramsData?.parameters || [];

  // Extract TEST_COMMAND parameter choices if present on Jenkins
  const testCmdParam = jenkinsParameters.find((p) => p.name === 'TEST_COMMAND');
  const jenkinsTestCommands: string[] = testCmdParam?.choices || [];
  const availableCommands = jenkinsTestCommands.length > 0
    ? jenkinsTestCommands
    : (currentModule?.testCommands || []);

  // Extract CUCUMBER_TAGS parameter choices if present on Jenkins
  const cucumberParam = jenkinsParameters.find((p) => p.name === 'CUCUMBER_TAGS');
  const jenkinsCucumberTags: string[] = cucumberParam?.choices || [];

  const isCucumberJob =
    currentModule?.framework === 'SELENIUM' ||
    (currentModule?.jenkinsJobName || '').toLowerCase().replace(/[-_\s]+/g, '_') === 'saral_web_automation' ||
    !!cucumberParam;

  // Combine all available tags from Jenkins parameter + module database test case tags
  const allAvailableTags: string[] = useMemo(() => {
    const set = new Set<string>();
    if (jenkinsCucumberTags.length > 0) {
      jenkinsCucumberTags.forEach((t) => set.add(t));
    }
    if (currentModule?.availableTags && currentModule.availableTags.length > 0) {
      currentModule.availableTags.forEach((t) => set.add(t));
    }
    return Array.from(set);
  }, [jenkinsCucumberTags, currentModule]);

  const [branch, setBranch] = useState('main');
  const [testCommand, setTestCommand] = useState('');
  const [androidDeviceType, setAndroidDeviceType] = useState<'virtual' | 'real'>('virtual');
  const [emulatorName, setEmulatorName] = useState('DEVICE-ANDROID-9');
  const [webTags, setWebTags] = useState('');
  const [emailRecipients, setEmailRecipients] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  // Cucumber tag search & category filter state
  const [tagSearch, setTagSearch] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('all');

  // Reset or initialize default selection when module changes
  useEffect(() => {
    if (isCucumberJob) {
      if (allAvailableTags.length > 0 && !webTags) {
        setWebTags(allAvailableTags[0] || 'Regression');
      }
    } else {
      if (availableCommands.length > 0 && !testCommand) {
        setTestCommand(availableCommands[0]);
      }
    }
  }, [currentModule?.id, isCucumberJob, allAvailableTags, availableCommands]);

  const isMobileCommand =
    testCommand.includes('android') ||
    testCommand.includes('web-androidapp') ||
    currentModule?.platform === 'MOBILE';

  // Filtered tags for Cucumber job
  const filteredCucumberTags = useMemo(() => {
    let tags = allAvailableTags;

    if (selectedCategory !== 'all') {
      const cat = TAG_CATEGORIES.find((c) => c.id === selectedCategory);
      if (cat?.match) {
        tags = tags.filter((t) =>
          cat.match!.some((m) => t.toLowerCase().includes(m))
        );
      }
    }

    if (tagSearch.trim()) {
      const q = tagSearch.toLowerCase();
      tags = tags.filter((t) => t.toLowerCase().includes(q));
    }

    return tags;
  }, [allAvailableTags, selectedCategory, tagSearch]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');

    if (!selectedModuleId && !defaultModuleId) {
      setErrorMsg('Please select an automation module');
      return;
    }

    try {
      await triggerMutation.mutateAsync({
        moduleId: currentModule.id,
        testCommand: isCucumberJob ? (webTags ? `mvn test -Dcucumber.filter.tags="@${webTags}"` : 'test') : (testCommand || availableCommands[0] || 'test'),
        branch,
        androidDeviceType: isMobileCommand ? androidDeviceType : undefined,
        emulatorName: isMobileCommand && androidDeviceType === 'virtual' ? emulatorName : undefined,
        webTags: webTags.trim() || undefined,
        emailRecipients: emailRecipients.trim() || undefined,
      });

      onClose();
    } catch (err: any) {
      const apiErr = err.response?.data?.error;
      const apiDetails = err.response?.data?.details;
      setErrorMsg(
        apiErr && apiDetails
          ? `${apiErr}: ${apiDetails}`
          : (apiErr || err.message || 'Failed to trigger Jenkins execution')
      );
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Trigger Jenkins Automation Pipeline"
      description="Configure and dispatch an execution on the Jenkins Linux VM"
      maxWidth="lg"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {/* Environment Alert constraint */}
        <div className="flex items-center gap-2 p-3 rounded-lg bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-900/50 text-xs text-blue-700 dark:text-blue-300">
          <Info className="w-4 h-4 shrink-0 text-blue-500" />
          <span>
            <strong>Environment Constraint:</strong> Automation coverage currently available for{' '}
            <strong>Staging environment only</strong> (<code>https://zila-staging.ccdms.in</code>).
          </span>
        </div>

        {errorMsg && (
          <div className="flex items-center gap-2 p-3 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-600 dark:text-red-300">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* Module Selection */}
        <div>
          <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
            Automation Module
          </label>
          <select
            value={currentModule?.id || ''}
            onChange={(e) => {
              setSelectedModuleId(e.target.value);
              setTestCommand('');
              setWebTags('');
              setTagSearch('');
              setSelectedCategory('all');
            }}
            className="w-full text-xs p-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white focus:ring-2 focus:ring-blue-500 font-medium"
          >
            {modules.map((m) => (
              <option key={m.id} value={m.id}>
                {m.displayName} ({m.framework} - {m.platform})
              </option>
            ))}
          </select>
        </div>

        {/* CUCUMBER MODULE (Saral_Web_Automation): Full Searchable Tag Selector with all 200+ tags */}
        {isCucumberJob ? (
          <div className="p-3.5 rounded-xl border border-blue-200 dark:border-blue-900/40 bg-blue-50/20 dark:bg-blue-950/20 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-xs font-bold text-blue-700 dark:text-blue-300">
                <Tag className="w-4 h-4 text-blue-500" />
                <span>Jenkins Cucumber Test Tags</span>
                <span className="px-1.5 py-0.5 rounded-full bg-blue-100 dark:bg-blue-900/60 text-[10px] font-mono text-blue-700 dark:text-blue-300">
                  {allAvailableTags.length} tags on Jenkins
                </span>
              </div>
              <span className="text-[10px] text-slate-400 font-mono">Param: CUCUMBER_TAGS</span>
            </div>

            {/* Currently Selected Tag Banner */}
            <div className="flex items-center justify-between p-2.5 rounded-lg bg-white dark:bg-slate-800 border border-blue-200 dark:border-blue-800">
              <span className="text-xs text-slate-500 dark:text-slate-400">Selected Tag:</span>
              <span className="text-xs font-mono font-bold text-blue-600 dark:text-blue-400 flex items-center gap-1.5">
                <Check className="w-3.5 h-3.5 text-emerald-500" />
                @{webTags || 'Regression'}
              </span>
            </div>

            {/* Search Input */}
            <div className="relative">
              <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={tagSearch}
                onChange={(e) => setTagSearch(e.target.value)}
                placeholder="Search across all 203 Jenkins tags (e.g. Smoke, Abhiyan, Login, ER, UserManagement)..."
                className="w-full text-xs pl-8 pr-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white"
              />
            </div>

            {/* Category Filter Chips */}
            <div className="flex flex-wrap gap-1">
              {TAG_CATEGORIES.map((cat) => (
                <button
                  type="button"
                  key={cat.id}
                  onClick={() => setSelectedCategory(cat.id)}
                  className={`text-[10px] px-2 py-0.5 rounded-md transition-colors ${
                    selectedCategory === cat.id
                      ? 'bg-blue-600 text-white font-semibold'
                      : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:bg-slate-100'
                  }`}
                >
                  {cat.label}
                </button>
              ))}
            </div>

            {/* Scrollable Tag Selector */}
            <div className="max-h-48 overflow-y-auto rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-2 space-y-1">
              {filteredCucumberTags.length > 0 ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1">
                  {filteredCucumberTags.map((tag) => {
                    const isSelected = webTags === tag || webTags === `@${tag}`;
                    return (
                      <button
                        type="button"
                        key={tag}
                        onClick={() => setWebTags(tag)}
                        className={`text-left text-xs px-2.5 py-1.5 rounded-md font-mono flex items-center justify-between transition-colors ${
                          isSelected
                            ? 'bg-blue-600 text-white font-bold shadow-sm'
                            : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700/50'
                        }`}
                      >
                        <span className="truncate">@{tag}</span>
                        {isSelected && <Check className="w-3.5 h-3.5 shrink-0" />}
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div className="text-center py-4 text-xs text-slate-400">
                  No tags match "{tagSearch}". You can still type custom tag below.
                </div>
              )}
            </div>

            {/* Manual Tag Override Input */}
            <div>
              <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                Custom Tag / Manual Override
              </label>
              <input
                type="text"
                value={webTags}
                onChange={(e) => setWebTags(e.target.value)}
                placeholder="Or type custom tag name (e.g. Smoke or Regression)"
                className="w-full text-xs p-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 font-mono"
              />
            </div>
          </div>
        ) : (
          /* STANDARD MODULES (Event Module, Form Builder, MKB, Attendance, Voters, Android, iOS) */
          <>
            {/* Test Command selection */}
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Test Command ({availableCommands.length} available)
                </label>
                <span className="text-[10px] text-slate-400 font-mono">Param: TEST_COMMAND</span>
              </div>
              <select
                value={testCommand || availableCommands[0] || ''}
                onChange={(e) => setTestCommand(e.target.value)}
                className="w-full text-xs font-mono p-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white focus:ring-2 focus:ring-blue-500"
              >
                {availableCommands.map((cmd) => (
                  <option key={cmd} value={cmd}>
                    {cmd}
                  </option>
                ))}
              </select>
            </div>

            {/* Available Tags for the Module */}
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Tags / Grep Expression (Optional)
                </label>
                <span className="text-[10px] text-slate-400 font-mono">Param: WEB_TAGS</span>
              </div>
              <input
                type="text"
                value={webTags}
                onChange={(e) => setWebTags(e.target.value)}
                placeholder="e.g. @Smoke, @Regression, @Admin or spec path"
                className="w-full text-xs p-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white font-mono"
              />

              {/* Tag Quick-Select Chips */}
              {allAvailableTags.length > 0 && (
                <div className="mt-2 space-y-1">
                  <span className="text-[11px] text-slate-400">Available Tags on Jenkins & Test Suite:</span>
                  <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto p-1 rounded-lg border border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-850">
                    {allAvailableTags.map((tag) => {
                      const clean = tag.replace(/^@+/, '');
                      const isSelected = webTags.includes(clean);
                      return (
                        <button
                          type="button"
                          key={tag}
                          onClick={() => {
                            if (isSelected) {
                              setWebTags(webTags.replace(clean, '').replace(/,\s*,/g, ',').trim());
                            } else {
                              setWebTags(webTags ? `${webTags}, ${clean}` : `@${clean}`);
                            }
                          }}
                          className={`text-[11px] px-2 py-0.5 rounded-md transition-colors font-mono ${
                            isSelected
                              ? 'bg-blue-600 text-white font-bold shadow-xs'
                              : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700'
                          }`}
                        >
                          @{clean}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </>
        )}

        {/* Git Branch */}
        <div>
          <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
            Git Branch
          </label>
          <input
            type="text"
            value={branch}
            onChange={(e) => setBranch(e.target.value)}
            placeholder="main"
            className="w-full text-xs p-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white focus:ring-2 focus:ring-blue-500 font-mono"
          />
        </div>

        {/* Conditional Mobile Execution Parameters */}
        {isMobileCommand && (
          <div className="p-3.5 rounded-xl border border-purple-200 dark:border-purple-900/40 bg-purple-50/30 dark:bg-purple-950/20 space-y-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-purple-700 dark:text-purple-300">
              <Smartphone className="w-4 h-4" />
              <span>Android Execution Parameters</span>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Device Type
                </label>
                <select
                  value={androidDeviceType}
                  onChange={(e) => setAndroidDeviceType(e.target.value as any)}
                  className="w-full text-xs p-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800"
                >
                  <option value="virtual">Virtual (AVD Emulator)</option>
                  <option value="real">Real Device</option>
                </select>
              </div>

              {androidDeviceType === 'virtual' && (
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                    AVD Emulator Name
                  </label>
                  <select
                    value={emulatorName}
                    onChange={(e) => setEmulatorName(e.target.value)}
                    className="w-full text-xs p-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 font-mono"
                  >
                    {[5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16].map((num) => (
                      <option key={num} value={`DEVICE-ANDROID-${num}`}>
                        DEVICE-ANDROID-{num}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Optional Email Notification */}
        <div>
          <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
            Notification Email(s) (Optional)
          </label>
          <input
            type="text"
            value={emailRecipients}
            onChange={(e) => setEmailRecipients(e.target.value)}
            placeholder="qa-team@saral.qa, dev-lead@saral.qa"
            className="w-full text-xs p-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white"
          />
        </div>

        {/* Footer Actions */}
        <div className="pt-4 border-t border-slate-100 dark:border-slate-800 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="btn-secondary text-xs py-2 px-3.5"
            disabled={triggerMutation.isPending}
          >
            Cancel
          </button>
          <button
            type="submit"
            className="btn-primary text-xs py-2 px-4 flex items-center gap-2"
            disabled={triggerMutation.isPending}
          >
            <Play className="w-3.5 h-3.5 fill-white" />
            <span>{triggerMutation.isPending ? 'Submitting to Jenkins...' : 'Dispatch Build'}</span>
          </button>
        </div>
      </form>
    </Modal>
  );
};
