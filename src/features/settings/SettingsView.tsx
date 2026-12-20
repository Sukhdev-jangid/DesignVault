import React, { useEffect, useState } from 'react';
import {
  ArchiveRestore,
  DatabaseBackup,
  FolderOpen,
  RotateCcw,
  Save,
} from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { useApp } from '@/store/AppContext';
import type { AppSettings } from '@/types/api';

export const SettingsView: React.FC = () => {
  const {
    api,
    dataDir,
    settings,
    refreshSettings,
    switchStorageDirectory,
    pushToast,
    bumpLibraryRefresh,
    theme,
    toggleTheme,
  } = useApp();

  const [form, setForm] = useState<AppSettings | null>(settings);
  const [saving, setSaving] = useState(false);
  const [backingUp, setBackingUp] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [pendingRestorePath, setPendingRestorePath] = useState<string | null>(null);
  const [switchingDir, setSwitchingDir] = useState(false);

  useEffect(() => {
    if (settings) setForm(settings);
  }, [settings]);

  if (!form || !api) {
    return (
      <Card>
        <p className="text-sm text-ink-secondary">Loading configuration...</p>
      </Card>
    );
  }

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const updated = await api.updateSettings({
        default_similarity_threshold: form.default_similarity_threshold,
        pdf_render_dpi: form.pdf_render_dpi,
        max_search_results: form.max_search_results,
        processing_concurrency: form.processing_concurrency,
        thumbnail_quality: form.thumbnail_quality,
        segmentation: form.segmentation,
        matching: form.matching,
      });
      setForm(updated);
      await refreshSettings();
      pushToast({
        type: 'success',
        title: 'Settings Saved',
        description: 'Processing and OpenCV matching preferences updated.',
      });
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Save Failed',
        description: err instanceof Error ? err.message : 'Unable to save settings',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleChooseStorageDir = async () => {
    if (!window.designVault) return;
    const chosen = await window.designVault.selectFolder('Select DesignVault Storage Directory');
    if (!chosen || chosen === dataDir) return;
    setSwitchingDir(true);
    try {
      await switchStorageDirectory(chosen);
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Storage Switch Failed',
        description: err instanceof Error ? err.message : 'Unable to switch storage folder',
      });
    } finally {
      setSwitchingDir(false);
    }
  };

  const handleBackup = async () => {
    if (!window.designVault) return;
    const stamp = new Date().toISOString().slice(0, 10);
    const dest = await window.designVault.selectBackupDestination(
      `designvault-backup-${stamp}.zip`,
    );
    if (!dest) return;
    setBackingUp(true);
    try {
      const res = await api.createBackup(dest);
      pushToast({
        type: 'success',
        title: 'Backup Created Successfully',
        description: `Saved to ${res.backup_path}`,
      });
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Backup Failed',
        description: err instanceof Error ? err.message : 'Unable to write backup',
      });
    } finally {
      setBackingUp(false);
    }
  };

  const handlePickRestoreFile = async () => {
    if (!window.designVault) return;
    const chosen = await window.designVault.selectRestoreFile();
    if (chosen) {
      setPendingRestorePath(chosen);
    }
  };

  const confirmRestore = async () => {
    if (!pendingRestorePath) return;
    setRestoring(true);
    try {
      const res = await api.restoreBackup(pendingRestorePath);
      setPendingRestorePath(null);
      await refreshSettings();
      bumpLibraryRefresh();
      pushToast({
        type: 'success',
        title: 'Restore Complete',
        description: res.message,
      });
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Restore Failed',
        description: err instanceof Error ? err.message : 'Invalid backup file',
      });
    } finally {
      setRestoring(false);
    }
  };

  const handleResetDefaults = () => {
    setForm({
      ...form,
      default_similarity_threshold: 90,
      pdf_render_dpi: 200,
      max_search_results: 40,
      processing_concurrency: 2,
      thumbnail_quality: 95,
      segmentation: {
        adaptive_block_size: 35,
        adaptive_c: 10,
        morph_kernel_ratio: 0.011,
        merge_gap_ratio: 0.008,
        min_area_ratio: 0.002,
        max_area_ratio: 0.38,
        ignore_outer_border: true,
        split_oversized_blobs: true,
      },
      matching: {
        orb_weight: 0.3,
        template_weight: 0.35,
        contour_weight: 0.15,
        structural_weight: 0.2,
        orb_max_features: 500,
        check_inverted_polarity: true,
        check_rotations: true,
      },
    });
  };

  return (
    <form onSubmit={(e) => void handleSaveSettings(e)} className="space-y-6 max-w-4xl">
      {/* Storage Directory & Appearance */}
      <Card className="space-y-4">
        <div className="flex items-center justify-between gap-4">
          <div>
            <h2 className="text-sm font-semibold text-ink-primary">
              Local Storage & Appearance
            </h2>
            <p className="text-xs text-ink-muted mt-0.5">
              All PDF catalogs, extracted design crops, thumbnails, and the SQLite database
              live inside this local folder.
            </p>
          </div>
          <Button variant="secondary" size="sm" onClick={() => void toggleTheme()}>
            Theme: {theme === 'light' ? 'Light (Default)' : 'Dark'}
          </Button>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
          <input
            type="text"
            readOnly
            value={dataDir || form.storage_dir}
            className="flex-1 h-9 px-3 rounded-lg bg-surface-canvas border border-line text-xs font-mono text-ink-primary"
          />
          <Button
            variant="secondary"
            size="md"
            icon={<FolderOpen className="w-4 h-4" />}
            loading={switchingDir}
            onClick={() => void handleChooseStorageDir()}
          >
            Change Storage Directory
          </Button>
        </div>
      </Card>

      {/* Search & Rendering Parameters */}
      <Card className="space-y-4">
        <h2 className="text-sm font-semibold text-ink-primary">
          Search & PDF Processing Configuration
        </h2>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
          <label className="space-y-1.5">
            <div className="flex justify-between text-xs font-medium text-ink-secondary">
              <span>Default Similarity Threshold</span>
              <span className="tabular-nums text-ink-primary font-semibold">
                {form.default_similarity_threshold.toFixed(0)}%
              </span>
            </div>
            <input
              type="range"
              min={10}
              max={98}
              step={1}
              value={form.default_similarity_threshold}
              onChange={(e) =>
                setForm({ ...form, default_similarity_threshold: Number(e.target.value) })
              }
              className="w-full accent-accent"
            />
          </label>

          <label className="space-y-1.5">
            <span className="block text-xs font-medium text-ink-secondary">
              PDF Rendering DPI (Higher = Sharper Crops, Slower Indexing)
            </span>
            <select
              value={form.pdf_render_dpi}
              onChange={(e) =>
                setForm({ ...form, pdf_render_dpi: Number(e.target.value) })
              }
              className="w-full h-9 px-3 rounded-lg bg-surface-canvas border border-line text-sm tabular-nums"
            >
              <option value={150}>150 DPI (Fast)</option>
              <option value={200}>200 DPI (Recommended)</option>
              <option value={250}>250 DPI (High Detail)</option>
              <option value={300}>300 DPI (Ultra Sharp)</option>
            </select>
          </label>

          <label className="space-y-1.5">
            <span className="block text-xs font-medium text-ink-secondary">
              Maximum Search Results
            </span>
            <input
              type="number"
              min={5}
              max={300}
              value={form.max_search_results}
              onChange={(e) =>
                setForm({ ...form, max_search_results: Number(e.target.value) || 40 })
              }
              className="w-full h-9 px-3 rounded-lg bg-surface-canvas border border-line text-sm tabular-nums"
            />
          </label>

          <label className="space-y-1.5">
            <span className="block text-xs font-medium text-ink-secondary">
              Processing Concurrency (Worker Threads)
            </span>
            <select
              value={form.processing_concurrency}
              onChange={(e) =>
                setForm({ ...form, processing_concurrency: Number(e.target.value) })
              }
              className="w-full h-9 px-3 rounded-lg bg-surface-canvas border border-line text-sm tabular-nums"
            >
              <option value={1}>1 Thread (Low CPU)</option>
              <option value={2}>2 Threads (Balanced)</option>
              <option value={4}>4 Threads (Fast)</option>
              <option value={6}>6 Threads (Max Throughput)</option>
            </select>
          </label>

          <label className="space-y-1.5">
            <div className="flex justify-between text-xs font-medium text-ink-secondary">
              <span>Thumbnail Quality (WebP)</span>
              <span className="tabular-nums">{form.thumbnail_quality}%</span>
            </div>
            <input
              type="range"
              min={40}
              max={100}
              step={5}
              value={form.thumbnail_quality}
              onChange={(e) =>
                setForm({ ...form, thumbnail_quality: Number(e.target.value) })
              }
              className="w-full accent-accent"
            />
          </label>
        </div>
      </Card>

      {/* OpenCV Matching & Segmentation Parameters */}
      <Card className="space-y-4">
        <h2 className="text-sm font-semibold text-ink-primary">
          Image Matching & Segmentation Tuning
        </h2>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
          <label className="space-y-1">
            <span className="text-ink-secondary">ORB Weight</span>
            <input
              type="number"
              step={0.05}
              min={0}
              max={1}
              value={form.matching.orb_weight}
              onChange={(e) =>
                setForm({
                  ...form,
                  matching: { ...form.matching, orb_weight: Number(e.target.value) },
                })
              }
              className="w-full h-9 px-2.5 rounded-lg bg-surface-canvas border border-line tabular-nums"
            />
          </label>

          <label className="space-y-1">
            <span className="text-ink-secondary">Template NCC Weight</span>
            <input
              type="number"
              step={0.05}
              min={0}
              max={1}
              value={form.matching.template_weight}
              onChange={(e) =>
                setForm({
                  ...form,
                  matching: { ...form.matching, template_weight: Number(e.target.value) },
                })
              }
              className="w-full h-9 px-2.5 rounded-lg bg-surface-canvas border border-line tabular-nums"
            />
          </label>

          <label className="space-y-1">
            <span className="text-ink-secondary">Contour Shape Weight</span>
            <input
              type="number"
              step={0.05}
              min={0}
              max={1}
              value={form.matching.contour_weight}
              onChange={(e) =>
                setForm({
                  ...form,
                  matching: { ...form.matching, contour_weight: Number(e.target.value) },
                })
              }
              className="w-full h-9 px-2.5 rounded-lg bg-surface-canvas border border-line tabular-nums"
            />
          </label>

          <label className="space-y-1">
            <span className="text-ink-secondary">Structural Grid Weight</span>
            <input
              type="number"
              step={0.05}
              min={0}
              max={1}
              value={form.matching.structural_weight}
              onChange={(e) =>
                setForm({
                  ...form,
                  matching: {
                    ...form.matching,
                    structural_weight: Number(e.target.value),
                  },
                })
              }
              className="w-full h-9 px-2.5 rounded-lg bg-surface-canvas border border-line tabular-nums"
            />
          </label>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs pt-1">
          <label className="space-y-1">
            <span className="text-ink-secondary">ORB Max Features</span>
            <input
              type="number"
              min={100}
              max={2000}
              step={50}
              value={form.matching.orb_max_features}
              onChange={(e) =>
                setForm({
                  ...form,
                  matching: {
                    ...form.matching,
                    orb_max_features: Number(e.target.value) || 500,
                  },
                })
              }
              className="w-full h-9 px-2.5 rounded-lg bg-surface-canvas border border-line tabular-nums"
            />
          </label>

          <label className="space-y-1">
            <span className="text-ink-secondary">Segmentation Grouping Ratio</span>
            <input
              type="number"
              step={0.001}
              min={0.003}
              max={0.03}
              value={form.segmentation.morph_kernel_ratio}
              onChange={(e) =>
                setForm({
                  ...form,
                  segmentation: {
                    ...form.segmentation,
                    morph_kernel_ratio: Number(e.target.value),
                  },
                })
              }
              className="w-full h-9 px-2.5 rounded-lg bg-surface-canvas border border-line tabular-nums"
            />
          </label>

          <label className="space-y-1">
            <span className="text-ink-secondary">Adaptive Threshold Constant (C)</span>
            <input
              type="number"
              min={2}
              max={35}
              value={form.segmentation.adaptive_c}
              onChange={(e) =>
                setForm({
                  ...form,
                  segmentation: {
                    ...form.segmentation,
                    adaptive_c: Number(e.target.value) || 10,
                  },
                })
              }
              className="w-full h-9 px-2.5 rounded-lg bg-surface-canvas border border-line tabular-nums"
            />
          </label>
        </div>

        <div className="flex flex-wrap gap-5 pt-2 text-xs text-ink-secondary">
          <label className="inline-flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={form.matching.check_rotations}
              onChange={(e) =>
                setForm({
                  ...form,
                  matching: { ...form.matching, check_rotations: e.target.checked },
                })
              }
              className="rounded accent-accent"
            />
            <span>Check 90°/180°/270° Orientations</span>
          </label>

          <label className="inline-flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={form.matching.check_inverted_polarity}
              onChange={(e) =>
                setForm({
                  ...form,
                  matching: {
                    ...form.matching,
                    check_inverted_polarity: e.target.checked,
                  },
                })
              }
              className="rounded accent-accent"
            />
            <span>Check Inverted Dark-Background Laser-Cut Polarity</span>
          </label>

          <label className="inline-flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={form.segmentation.ignore_outer_border}
              onChange={(e) =>
                setForm({
                  ...form,
                  segmentation: {
                    ...form.segmentation,
                    ignore_outer_border: e.target.checked,
                  },
                })
              }
              className="rounded accent-accent"
            />
            <span>Ignore Outer Page Frame Borders</span>
          </label>
        </div>

        <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-line">
          <Button
            variant="ghost"
            size="sm"
            icon={<RotateCcw className="w-3.5 h-3.5" />}
            onClick={handleResetDefaults}
          >
            Reset Defaults
          </Button>
          <Button
            type="submit"
            variant="primary"
            icon={<Save className="w-4 h-4" />}
            loading={saving}
          >
            Save Settings
          </Button>
        </div>
      </Card>

      {/* Database Backup & Restore */}
      <Card className="space-y-3">
        <h2 className="text-sm font-semibold text-ink-primary">
          Database Backup & Restore
        </h2>
        <p className="text-xs text-ink-secondary">
          Export a complete offline ZIP archive (SQLite database + stored PDFs + extracted
          designs) or a standalone SQLite `.db` snapshot, and restore anytime.
        </p>
        <div className="flex flex-wrap items-center gap-3 pt-1">
          <Button
            variant="secondary"
            icon={<DatabaseBackup className="w-4 h-4" />}
            loading={backingUp}
            onClick={() => void handleBackup()}
          >
            Backup Database & Library
          </Button>
          <Button
            variant="secondary"
            icon={<ArchiveRestore className="w-4 h-4" />}
            loading={restoring}
            onClick={() => void handlePickRestoreFile()}
          >
            Restore from Backup
          </Button>
        </div>
      </Card>

      <ConfirmDialog
        open={Boolean(pendingRestorePath)}
        onClose={() => setPendingRestorePath(null)}
        onConfirm={() => void confirmRestore()}
        title="Restore Database Backup?"
        description={`Restoring from "${pendingRestorePath}" will replace the current local DesignVault SQLite database. Continue?`}
        confirmLabel="Restore Backup"
        danger
        loading={restoring}
      />
    </form>
  );
};
