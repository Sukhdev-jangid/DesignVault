import type { DesignVaultApiClient } from '@/api/client';
import type { DesignItem, DxfTraceOptions, ToastMessage } from '@/types/api';

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export async function exportDesignAsDxf(
  api: DesignVaultApiClient,
  design: DesignItem,
  pushToast: (toast: Omit<ToastMessage, 'id'>) => void,
  options?: DxfTraceOptions,
): Promise<void> {
  const base = design.pdf_filename.replace(/\.pdf$/i, '').replace(/[^a-zA-Z0-9._-]/g, '_');
  const suggested = `${base}_p${design.page_number}_d${design.design_number}.dxf`;

  try {
    if (window.designVault) {
      const dest = await window.designVault.selectDxfDestination(suggested);
      if (!dest) return;
      const summary = await api.exportDesignDxf(design.id, dest, options);
      const srcLabel =
        summary.vector_source === 'pdf_native_vectors'
          ? 'Exact PDF Vectors'
          : 'OpenCV Contour Trace';
      pushToast({
        type: 'success',
        title: `DXF Saved (${srcLabel})`,
        description: `${summary.cutout_count} cutouts · ${summary.width_units}×${summary.height_units} ${summary.units} -> ${summary.export_path ?? dest}`,
      });
      return;
    }

    const blob = await api.downloadDesignDxfBlob(design.id, options);
    triggerBlobDownload(blob, suggested);
    pushToast({
      type: 'success',
      title: 'DXF Downloaded',
      description: suggested,
    });
  } catch (err) {
    pushToast({
      type: 'error',
      title: 'DXF Export Failed',
      description: err instanceof Error ? err.message : 'Unable to generate DXF',
    });
  }
}
