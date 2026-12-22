"use client";

import { ImageUpIcon, Trash2Icon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { OrganizationLogo } from "@/components/brand/brand";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { FieldDescription, FieldLabel } from "@/components/ui/field";
import { type FilePurpose, MAX_UPLOAD_BYTES } from "@/core/files";
import type { FileView } from "@/modules/files";
import { apiRequest } from "@/lib/api-client";
import { cn } from "@/lib/utils";

const ACCEPT = "image/png,image/jpeg,image/webp,image/svg+xml";
const MAX_MB = MAX_UPLOAD_BYTES / 1024 / 1024;

type FileField = "logoFileId" | "iconFileId" | "iconDarkFileId";

async function uploadAs(file: File, purpose: FilePurpose) {
  const form = new FormData();
  form.append("purpose", purpose);
  form.append("file", file);
  return apiRequest("POST", "/files", { body: form });
}

/**
 * Upload or remove one image of the organization (logo, tab icon). Saves right away,
 * apart from the rest of the form. `alsoAsIcon`: use the same upload as the tab icon too
 * (when there is no icon yet).
 */
export function ImageField({
  field,
  purpose,
  current,
  label,
  hint,
  alt,
  shape,
  dark = false,
  alsoAsIcon = false,
}: {
  field: FileField;
  purpose: FilePurpose;
  current: FileView | null;
  label: string;
  hint: string;
  alt: string;
  shape: "wide" | "square";
  dark?: boolean;
  alsoAsIcon?: boolean;
}) {
  const t = useTranslations("settings.branding");
  const common = useTranslations("common");
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(patch: Partial<Record<FileField, string | null>>) {
    const saved = await apiRequest("PATCH", "/settings", { body: patch });
    if (!saved.ok) {
      setError(common(saved.problem.code === "network_error" ? "networkError" : "unexpectedError"));
      return;
    }
    router.refresh();
  }

  async function upload(file: File) {
    setError(null);
    if (file.size > MAX_UPLOAD_BYTES) {
      setError(t("tooLarge", { mb: MAX_MB }));
      return;
    }
    setPending(true);
    const uploaded = await uploadAs(file, purpose);
    if (uploaded.ok) {
      const icon = alsoAsIcon ? await uploadAs(file, "icon") : null;
      await save({ [field]: uploaded.data.id, ...(icon?.ok ? { iconFileId: icon.data.id } : {}) });
    } else {
      const { code } = uploaded.problem;
      setError(
        code === "unsupported_file_type"
          ? t("unsupported")
          : code === "payload_too_large"
            ? t("tooLarge", { mb: MAX_MB })
            : common(code === "network_error" ? "networkError" : "unexpectedError"),
      );
    }
    setPending(false);
  }

  async function remove() {
    setError(null);
    setPending(true);
    await save({ [field]: null });
    setPending(false);
  }

  return (
    <div className="space-y-2">
      <FieldLabel>{label}</FieldLabel>
      <div className="flex flex-wrap items-center gap-4">
        <div
          className={cn(
            "flex items-center justify-center rounded-md border p-2",
            shape === "wide" ? "h-20 w-40" : "size-20",
            dark ? "bg-backdrop" : "bg-card",
          )}
        >
          {current ? (
            <OrganizationLogo
              logo={current}
              sizes={shape === "wide" ? "160px" : "64px"}
              alt={alt}
              className={shape === "wide" ? "max-h-full w-auto max-w-full" : "size-16"}
            />
          ) : (
            <span className={cn("text-sm", dark ? "text-backdrop-foreground" : "text-muted-foreground")}>{t("none")}</span>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" disabled={pending} onClick={() => input.current?.click()}>
            <ImageUpIcon />
            {pending ? t("uploading") : current ? t("replace") : t("choose")}
          </Button>
          {current && (
            <Button type="button" variant="ghost" disabled={pending} onClick={remove}>
              <Trash2Icon />
              {t("remove")}
            </Button>
          )}
        </div>
        <input
          ref={input}
          type="file"
          accept={ACCEPT}
          className="sr-only"
          tabIndex={-1}
          aria-hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void upload(file);
          }}
        />
      </div>
      <FieldDescription>{hint}</FieldDescription>
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
    </div>
  );
}
