import type { DesignVaultApiClient } from '@/api/client';
import type { ImportPdfResult, ToastMessage } from '@/types/api';

export async function runPdfImport(
  api: DesignVaultApiClient,
  filePaths: string[],
  pushToast: (toast: Omit<ToastMessage, 'id'>) => void,
  onImported?: () => void,
): Promise<ImportPdfResult | null> {
  if (filePaths.length === 0) return null;

  const result = await api.importPdfs(filePaths);
  const impCount = result.imported.length;
  const dupCount = result.duplicates.length;
  const errCount = result.errors.length;

  if (impCount > 0) {
    pushToast({
      type: 'success',
      title: `Queued ${impCount} PDF${impCount === 1 ? '' : 's'} for Indexing`,
      description:
        dupCount > 0
          ? `${dupCount} duplicate PDF${dupCount === 1 ? ' was' : 's were'} skipped automatically.`
          : 'Background page rendering and design extraction started.',
    });
    onImported?.();
  } else if (dupCount > 0) {
    pushToast({
      type: 'warning',
      title: 'Duplicate PDF Detected',
      description:
        dupCount === 1
          ? `Already in library as "${result.duplicates[0].existing_filename}".`
          : `${dupCount} PDFs already exist in your library (matched by SHA-256 hash).`,
    });
  }

  if (errCount > 0) {
    pushToast({
      type: 'error',
      title: `${errCount} File${errCount === 1 ? '' : 's'} Failed to Import`,
      description: result.errors[0].error,
    });
  }

  return result;
}
