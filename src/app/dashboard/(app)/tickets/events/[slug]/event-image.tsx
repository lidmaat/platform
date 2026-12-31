"use client";

import { ImageUpIcon, Trash2Icon } from "lucide-react";
import { useApiAction, useProblemText } from "@/lib/forms";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import type { Area } from "react-easy-crop";
import { Section } from "@/components/dashboard/page-parts";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EVENT_IMAGE_ASPECT, MAX_UPLOAD_BYTES, MAX_UPLOAD_MB, PHOTO_ACCEPT } from "@/core/files";
import type { FileView } from "@/modules/files";
import { apiRequest } from "@/lib/api-client";
import { BusyButton } from "@/components/common/busy-button";

// Only needed once someone picks an image: not in the page's first load. Cast back to the class type:
// `dynamic` would otherwise lose the defaultProps that make most props optional.
const Cropper = dynamic(() => import("react-easy-crop").then((m) => m.default), { ssr: false }) as typeof import("react-easy-crop").default;

/**
 * The event's main image, always 16:9. The browser only picks the area; the server cuts it
 * from the original (POST /files with crop), so nothing is lost to a canvas.
 */
export function EventImage({ eventId, image, title }: { eventId: string; image: FileView | null; title: string }) {
  const t = useTranslations("events.image");
  const problemText = useProblemText();
  const input = useRef<HTMLInputElement>(null);
  const [chosen, setChosen] = useState<{ file: File; url: string } | null>(null);
  const [crop, setCrop] = useState({ x: 0, y: 0 });
  const [zoom, setZoom] = useState(1);
  const [area, setArea] = useState<Area | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const { run, pending, error } = useApiAction();
  const chosenUrl = chosen?.url;

  // The preview URL lives as long as the choice: released when it is replaced, closed or the page unmounts.
  useEffect(() => {
    if (!chosenUrl) return;
    return () => URL.revokeObjectURL(chosenUrl);
  }, [chosenUrl]);

  function choose(file: File) {
    setUploadError(null);
    if (file.size > MAX_UPLOAD_BYTES) {
      setUploadError(t("tooLarge", { mb: MAX_UPLOAD_MB }));
      return;
    }
    setCrop({ x: 0, y: 0 });
    setZoom(1);
    setChosen({ file, url: URL.createObjectURL(file) });
  }

  function close() {
    setChosen(null);
  }

  async function save() {
    if (!chosen || !area) return;
    setUploading(true);
    setUploadError(null);
    const form = new FormData();
    form.append("purpose", "image");
    form.append("file", chosen.file);
    // react-easy-crop gives percentages of the (upright) image; the API wants fractions.
    form.append("cropX", String(area.x / 100));
    form.append("cropY", String(area.y / 100));
    form.append("cropWidth", String(area.width / 100));
    form.append("cropHeight", String(area.height / 100));
    const uploaded = await apiRequest("POST", "/files", { body: form });
    setUploading(false);
    if (!uploaded.ok) {
      const { code } = uploaded.problem;
      setUploadError(
        code === "unsupported_file_type"
          ? t("unsupported")
          : code === "payload_too_large"
            ? t("tooLarge", { mb: MAX_UPLOAD_MB })
            : problemText(uploaded.problem),
      );
      return;
    }
    if (await run(() => apiRequest("PATCH", "/events/{id}", { params: { id: eventId }, body: { imageFileId: uploaded.data.id } }))) close();
  }

  return (
    <Section title={t("title")} description={t("description")}>
      <div className="space-y-3">
        <div className="flex aspect-video w-full max-w-md items-center justify-center overflow-hidden rounded-md border bg-muted">
          {image ? (
            // Already resized WebP from /media; next/image would only resize it again.
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={image.url}
              srcSet={image.variants.map((v) => `${v.url} ${v.width}w`).join(", ")}
              sizes="28rem"
              alt={t("alt", { title })}
              className="size-full object-cover"
            />
          ) : (
            <span className="text-sm text-muted-foreground">{t("none")}</span>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <BusyButton type="button" variant="outline" pending={pending} onClick={() => input.current?.click()}>
            <ImageUpIcon />
            {image ? t("replace") : t("choose")}
          </BusyButton>
          {image && (
            <BusyButton
              type="button"
              variant="ghost"
              pending={pending}
              onClick={() => run(() => apiRequest("PATCH", "/events/{id}", { params: { id: eventId }, body: { imageFileId: null } }))}
            >
              <Trash2Icon />
              {t("remove")}
            </BusyButton>
          )}
        </div>
        <input
          ref={input}
          type="file"
          accept={PHOTO_ACCEPT}
          className="sr-only"
          tabIndex={-1}
          aria-hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) choose(file);
          }}
        />
        {(uploadError || error) && !chosen && (
          <Alert variant="destructive">
            <AlertDescription>{uploadError ?? error}</AlertDescription>
          </Alert>
        )}
      </div>

      <Dialog open={!!chosen} onOpenChange={(open) => !open && !uploading && !pending && close()}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{t("cropTitle")}</DialogTitle>
            <DialogDescription>{t("cropDescription")}</DialogDescription>
          </DialogHeader>
          <div className="relative aspect-video w-full overflow-hidden rounded-md bg-backdrop">
            {chosen && (
              <Cropper
                image={chosen.url}
                crop={crop}
                zoom={zoom}
                maxZoom={4}
                aspect={EVENT_IMAGE_ASPECT}
                onCropChange={setCrop}
                onZoomChange={setZoom}
                onCropComplete={(percentages) => setArea(percentages)}
                cropperProps={{ "aria-label": t("cropArea") }}
                mediaProps={{ alt: "" }}
              />
            )}
          </div>
          <label className="flex items-center gap-3 text-sm">
            <span className="shrink-0">{t("zoom")}</span>
            <input
              type="range"
              min={1}
              max={4}
              step={0.05}
              value={zoom}
              onChange={(e) => setZoom(Number(e.target.value))}
              className="w-full accent-brand"
            />
          </label>
          <p className="text-sm text-muted-foreground">{t("keyboardHint")}</p>
          {(uploadError || error) && (
            <Alert variant="destructive">
              <AlertDescription>{uploadError ?? error}</AlertDescription>
            </Alert>
          )}
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={uploading || pending} onClick={close}>
              {t("cancel")}
            </Button>
            <BusyButton type="button" pending={uploading || pending} disabled={!area} onClick={save}>
              {uploading ? t("uploading") : t("save")}
            </BusyButton>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Section>
  );
}
