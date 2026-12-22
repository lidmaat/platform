import type { ReactNode } from "react";
import { brandPalette } from "@/core/organization";
import { PRINT_COLORS as COLORS } from "@/core/print-colors";

// Building blocks for mails: tables and inline styles only, because mail clients (Outlook,
// Gmail) ignore stylesheets, flexbox and web fonts. Colours from design doc 06 (Petrol); the button and the
// organization's name take the organization's own colour when it chose one, as the buyer pages do.

/** The colours of a mail that follow the organization: the button and its name. */
export type MailBrand = { brand: string; brandDark: string };

/** Lidmaat's own Petrol (design doc 06), for an organization without a colour of its own. */
const LIDMAAT_BRAND: MailBrand = { brand: "#0e5a66", brandDark: "#0a414a" };

/**
 * The mail colours for the organization's colour (settings): darkened by brandPalette until white text and the warm
 * background both read well (WCAG AA), as on the buyer pages. Without one, Lidmaat's Petrol.
 */
export function mailBrand(brandColor: string | null | undefined): MailBrand {
  if (!brandColor) return LIDMAAT_BRAND;
  const palette = brandPalette(brandColor);
  return { brand: palette.brand, brandDark: palette.dark };
}

const FONT = "'IBM Plex Sans', -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

export function Layout({
  lang,
  title,
  preview,
  organizationName,
  footer,
  brand = LIDMAAT_BRAND,
  children,
}: {
  lang: string;
  title: string;
  /** Shown next to the subject in the inbox; hidden in the mail itself. */
  preview: string;
  organizationName: string;
  footer: string;
  /** The organization's colours (mailBrand); templates hand the same to Button. */
  brand?: MailBrand;
  children: ReactNode;
}) {
  return (
    <html lang={lang}>
      <head>
        <meta httpEquiv="Content-Type" content="text/html; charset=UTF-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>{title}</title>
      </head>
      <body style={{ margin: 0, padding: 0, backgroundColor: COLORS.ground, fontFamily: FONT, color: COLORS.ink }}>
        <div data-preview="" style={{ display: "none", overflow: "hidden", maxHeight: 0, opacity: 0 }}>
          {preview}
        </div>
        <table role="presentation" width="100%" cellPadding={0} cellSpacing={0} style={{ backgroundColor: COLORS.ground }}>
          <tbody>
            <tr>
              <td align="center" style={{ padding: "32px 16px" }}>
                <table role="presentation" width="100%" cellPadding={0} cellSpacing={0} style={{ maxWidth: 560 }}>
                  <tbody>
                    <tr>
                      <td style={{ padding: "0 4px 16px", fontSize: 18, fontWeight: 700, color: brand.brandDark }}>{organizationName}</td>
                    </tr>
                    <tr>
                      <td
                        style={{
                          backgroundColor: COLORS.surface,
                          border: `1px solid ${COLORS.line}`,
                          borderRadius: 10,
                          padding: "28px 28px 12px",
                          fontSize: 15,
                          lineHeight: "24px",
                        }}
                      >
                        {children}
                      </td>
                    </tr>
                    <tr>
                      <td data-footer="" style={{ padding: "16px 4px", fontSize: 12, lineHeight: "18px", color: COLORS.muted }}>
                        {footer}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </td>
            </tr>
          </tbody>
        </table>
      </body>
    </html>
  );
}

export function Heading({ children }: { children: ReactNode }) {
  return <h1 style={{ margin: "0 0 16px", fontSize: 22, lineHeight: "28px", fontWeight: 700, color: COLORS.ink }}>{children}</h1>;
}

export function Paragraph({ children }: { children: ReactNode }) {
  return <p style={{ margin: "0 0 16px" }}>{children}</p>;
}

/** A link styled as a button; padding on the cell so Outlook keeps the whole area clickable. */
export function Button({ href, brand, children }: { href: string; brand: MailBrand; children: ReactNode }) {
  return (
    <table role="presentation" cellPadding={0} cellSpacing={0} style={{ margin: "8px 0 24px" }}>
      <tbody>
        <tr>
          <td style={{ backgroundColor: brand.brand, borderRadius: 6 }}>
            <a
              href={href}
              data-button=""
              style={{
                display: "inline-block",
                padding: "10px 18px",
                color: "#ffffff",
                fontWeight: 600,
                textDecoration: "none",
              }}
            >
              {children}
            </a>
          </td>
        </tr>
      </tbody>
    </table>
  );
}
