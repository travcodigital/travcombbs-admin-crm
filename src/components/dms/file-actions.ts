import { toast } from "sonner";
import { signedFileUrlAction } from "@/app/actions/workflow";

export type StoredBucket = "student-documents" | "payment-receipts";

/**
 * 60-second signed link → preview URL (returned, inline) or a browser download (returns null). For downloads, `name`
 * is the standardized filename (lib/download-filename) that storage serves as Content-Disposition: attachment.
 */
export async function openStoredFile(bucket: StoredBucket, path: string, download: boolean, name?: string): Promise<string | null> {
  const result = await signedFileUrlAction(bucket, path, download ? (name || true) : false);
  if (!result.ok) {
    toast.error(result.error.message);
    return null;
  }
  if (!download) return result.data.url;
  const link = document.createElement("a");
  link.href = result.data.url;
  if (name) link.download = name;
  link.click();
  return null;
}
