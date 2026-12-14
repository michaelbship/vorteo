import type { ReactNode } from "react";

interface MediaPreviewHeaderProps {
  title: ReactNode;
  fileName?: string;
  downloadName: string;
  disabled: boolean;
  saving: boolean;
  onDownload: () => void;
  children?: ReactNode;
}

export function MediaPreviewHeader({
  title,
  fileName,
  downloadName,
  disabled,
  saving,
  onDownload,
  children,
}: MediaPreviewHeaderProps) {
  return (
    <span className="v-clip-header">
      <span className="v-clip-names" aria-live="polite">
        <span className="v-clip-heading" title={typeof title === "string" ? title : undefined}>
          {title}
        </span>
        {fileName && (
          <span className="v-clip-filename" title={fileName}>
            {fileName}
          </span>
        )}
      </span>
      <button
        type="button"
        className="v-clip-download"
        disabled={disabled || saving}
        aria-label={"Download " + downloadName}
        onClick={onDownload}
      >
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          aria-hidden="true"
        >
          <path d="M12 3v11m-5-5 5 5 5-5M4 16v4h16v-4" />
        </svg>
        {saving ? "Saving…" : "Download"}
      </button>
      {children}
    </span>
  );
}
