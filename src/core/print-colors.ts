// Lidmaat's fixed colours (design doc 06) for what is drawn outside the browser, where the CSS tokens of
// src/app/globals.css do not reach: mails and PDFs. A test keeps them equal to those tokens.

export const PRINT_COLORS = {
  /** Text (--ink). */
  ink: "#1c1f24",
  /** Secondary text (--ink-muted). */
  muted: "#5f6670",
  /** The warm page ground of a mail (--ground). */
  ground: "#faf8f3",
  /** Cards and paper (--surface). */
  surface: "#ffffff",
  /** Borders and rules (--line). */
  line: "#e3ded3",
} as const;
