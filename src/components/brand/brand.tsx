import Image from "next/image";
import { cn } from "@/lib/utils";
import { type FileView } from "@/modules/files";

// The icon is public/brand/lidmaat-icon.svg (working version, design doc 06 §3); its colours are
// fixed, so it stays Lidmaat petrol when an organization's brand colour is set.
export function LidmaatIcon({ className }: { className?: string }) {
  return <Image src="/brand/lidmaat-icon.svg" alt="" width={32} height={32} className={cn("size-6 shrink-0", className)} />;
}

const SIZES = {
  sm: { icon: "size-5", text: "text-base" },
  md: { icon: "size-6", text: "text-xl" },
  lg: { icon: "size-8", text: "text-2xl" },
};

/** Icon + "Lidmaat" wordmark. The word is live text so it uses our self-hosted Bricolage. */
export function LidmaatLogo({ size = "md", className }: { size?: keyof typeof SIZES; className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5", className)}>
      <LidmaatIcon className={SIZES[size].icon} />
      <span className={cn("font-heading leading-none font-bold tracking-tight text-brand-dark", SIZES[size].text)}>Lidmaat</span>
    </span>
  );
}

/**
 * The organization's uploaded logo. A plain <img>: /media already serves resized WebP,
 * next/image would only resize it again. `sizes` = how wide it is shown.
 */
export function OrganizationLogo({ logo, alt, sizes, className }: { logo: FileView; alt: string; sizes: string; className?: string }) {
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={logo.url}
      srcSet={logo.variants.map((v) => `${v.url} ${v.width}w`).join(", ")}
      sizes={sizes}
      width={logo.width}
      height={logo.height}
      alt={alt}
      className={cn("object-contain", className)}
    />
  );
}
