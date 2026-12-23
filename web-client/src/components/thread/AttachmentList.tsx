import { useState, useEffect, useRef, useCallback } from 'react';
import type { AttachmentMeta } from '../../types';
import { getAttachmentBlob } from '../../api/emails';
import { decryptBlob, decryptAttachment, unwrapEmailKey } from '../../crypto/BlobCrypto';

function formatBytes(n: number): string {
  if (n < 1024)        return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function isImage(a: AttachmentMeta): boolean {
  return !!a.contentType && a.contentType.startsWith('image/');
}

interface Props {
  attachments: AttachmentMeta[];
  emailUlid: string;
  privateKey: CryptoKey;
  /** Present for draft/sent emails; absent for inbound (RSA-hybrid). */
  wrappedEmailKey?: string | null;
}

export default function AttachmentList({ attachments, emailUlid, privateKey, wrappedEmailKey }: Props) {
  const [downloading, setDownloading] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  // Collapsed by default on mobile so the attachments don't claim the bottom of the
  // screen; expanded by default on wider viewports where there's room.
  const [expanded, setExpanded] = useState(() => window.innerWidth >= 768);
  // Currently-previewed image: index into `images` + its decrypted object URL.
  const [preview, setPreview] = useState<{ index: number; url: string } | null>(null);

  // Image-only subset, for the lightbox and its prev/next navigation.
  const images = attachments.filter(isImage);

  // Keep the live object URL in a ref so we can revoke it on unmount even though
  // the cleanup effect closes over the first render.
  const previewUrlRef = useRef<string | null>(null);
  useEffect(() => { previewUrlRef.current = preview?.url ?? null; }, [preview]);
  useEffect(() => () => { if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current); }, []);

  const decryptBytes = useCallback(async (a: AttachmentMeta): Promise<ArrayBuffer> => {
    const encryptedBuffer = await getAttachmentBlob(emailUlid, a.attachmentId);
    if (wrappedEmailKey) {
      const emailKey = await unwrapEmailKey(wrappedEmailKey, privateKey);
      return decryptAttachment(encryptedBuffer, emailKey);
    }
    return (await decryptBlob(encryptedBuffer, privateKey)).buffer as ArrayBuffer;
  }, [emailUlid, wrappedEmailKey, privateKey]);

  function errorMessage(err: unknown): string {
    return err instanceof Error && err.message.includes('404')
      ? 'Not available (email predates download support)'
      : 'Could not open attachment';
  }

  const closePreview = useCallback(() => {
    setPreview(prev => {
      if (prev) URL.revokeObjectURL(prev.url);
      return null;
    });
  }, []);

  // Decrypt image at `index` and show it, revoking any previously shown image.
  const showImage = useCallback(async (index: number) => {
    const a = images[index];
    if (!a) return;
    setDownloading(a.attachmentId);
    setErrors(prev => { const n = { ...prev }; delete n[a.attachmentId]; return n; });
    try {
      const bytes = await decryptBytes(a);
      const url = URL.createObjectURL(new Blob([bytes], { type: a.contentType }));
      setPreview(prev => {
        if (prev) URL.revokeObjectURL(prev.url);
        return { index, url };
      });
    } catch (err) {
      setErrors(prev => ({ ...prev, [a.attachmentId]: errorMessage(err) }));
    } finally {
      setDownloading(null);
    }
  }, [images, decryptBytes]);

  async function download(a: AttachmentMeta) {
    setDownloading(a.attachmentId);
    setErrors(prev => { const n = { ...prev }; delete n[a.attachmentId]; return n; });
    try {
      const bytes = await decryptBytes(a);
      const url = URL.createObjectURL(new Blob([bytes], { type: a.contentType }));
      const el = document.createElement('a');
      el.href = url;
      el.download = a.filename;
      el.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setErrors(prev => ({ ...prev, [a.attachmentId]: errorMessage(err) }));
    } finally {
      setDownloading(null);
    }
  }

  // Download the image already open in the lightbox — reuse its object URL,
  // no re-decrypt needed.
  function downloadCurrent() {
    if (!preview) return;
    const a = images[preview.index];
    if (!a) return;
    const el = document.createElement('a');
    el.href = preview.url;
    el.download = a.filename;
    el.click();
  }

  const navigate = useCallback((delta: number) => {
    if (!preview || images.length < 2) return;
    const next = (preview.index + delta + images.length) % images.length;
    void showImage(next);
  }, [preview, images.length, showImage]);

  // Keyboard: Esc closes, arrows step through images.
  useEffect(() => {
    if (!preview) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closePreview();
      else if (e.key === 'ArrowRight') navigate(1);
      else if (e.key === 'ArrowLeft') navigate(-1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [preview, navigate, closePreview]);

  if (!attachments.length) return null;

  const currentName = preview ? images[preview.index]?.filename : '';

  return (
    <div className="border-t border-gray-200 px-4 py-3">
      <button
        onClick={() => setExpanded(v => !v)}
        className="flex items-center gap-1.5 w-full text-left mb-2 group cursor-pointer"
        aria-expanded={expanded}
      >
        <p className="text-xs font-medium text-gray-500 uppercase tracking-wide">
          Attachments ({attachments.length})
        </p>
        <span className="text-gray-400 text-xs group-hover:text-gray-600 transition-colors ml-auto">
          {expanded ? '▲ collapse' : '▼ show'}
        </span>
      </button>

      {expanded && (
        <div className="flex flex-wrap gap-2 max-h-40 overflow-y-auto pr-1">
          {attachments.map((a) => {
            const image = isImage(a);
            return (
              <div key={a.attachmentId} className="flex flex-col">
                <button
                  onClick={() => image ? void showImage(images.indexOf(a)) : void download(a)}
                  disabled={downloading !== null}
                  title={image ? 'Preview image' : 'Download'}
                  className="flex items-center gap-1.5 px-3 py-1.5 bg-gray-100 hover:bg-gray-200
                             disabled:opacity-50 disabled:cursor-not-allowed rounded-lg text-sm
                             transition-colors text-left"
                >
                  <span className="text-gray-600">{a.filename}</span>
                  <span className="text-gray-400 text-xs">{formatBytes(a.size)}</span>
                  {downloading === a.attachmentId ? (
                    <span className="text-gray-400 text-xs">…</span>
                  ) : image ? (
                    <EyeIcon />
                  ) : (
                    <span className="text-gray-400 text-xs">↓</span>
                  )}
                </button>
                {errors[a.attachmentId] && (
                  <span className="text-xs text-red-500 px-1 mt-0.5">{errors[a.attachmentId]}</span>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Image lightbox */}
      {preview && (
        <div className="fixed inset-0 z-50 flex flex-col bg-black/85" onClick={closePreview}>
          {/* Top bar */}
          <div
            className="flex items-center justify-between gap-3 px-4 py-3 text-white shrink-0"
            onClick={e => e.stopPropagation()}
          >
            <span className="text-sm truncate">{currentName}</span>
            <div className="flex items-center gap-2 shrink-0">
              <button
                onClick={downloadCurrent}
                className="flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium bg-white/15 hover:bg-white/25 rounded-lg transition-colors"
              >
                <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4" /><polyline points="7 10 12 15 17 10" /><line x1="12" y1="15" x2="12" y2="3" />
                </svg>
                Download
              </button>
              <button
                onClick={closePreview}
                aria-label="Close preview"
                className="p-1.5 rounded-lg hover:bg-white/15 transition-colors"
              >
                <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                  <line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              </button>
            </div>
          </div>

          {/* Image area */}
          <div className="flex-1 min-h-0 flex items-center justify-center px-4 pb-2 relative" onClick={closePreview}>
            {images.length > 1 && (
              <button
                onClick={e => { e.stopPropagation(); navigate(-1); }}
                aria-label="Previous image"
                className="absolute left-2 top-1/2 -translate-y-1/2 p-2 rounded-full bg-white/10 hover:bg-white/20 text-white transition-colors"
              >
                <svg className="w-6 h-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="15 18 9 12 15 6" />
                </svg>
              </button>
            )}
            <img
              src={preview.url}
              alt={currentName}
              onClick={e => e.stopPropagation()}
              className="max-w-full max-h-full object-contain select-none"
            />
            {images.length > 1 && (
              <button
                onClick={e => { e.stopPropagation(); navigate(1); }}
                aria-label="Next image"
                className="absolute right-2 top-1/2 -translate-y-1/2 p-2 rounded-full bg-white/10 hover:bg-white/20 text-white transition-colors"
              >
                <svg className="w-6 h-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="9 18 15 12 9 6" />
                </svg>
              </button>
            )}
          </div>

          {images.length > 1 && (
            <div className="text-center text-white/70 text-xs pb-3 shrink-0">
              {preview.index + 1} / {images.length}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function EyeIcon() {
  return (
    <svg className="w-3.5 h-3.5 text-gray-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}
