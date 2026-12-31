import { type ReactNode } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useTranslations } from "next-intl";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { BusyButton } from "@/components/common/busy-button";

/**
 * The title and the line under it at the top of an admin page; `children` is an action beside it. `sub`: a page inside
 * tabs whose layout has the page's title already (an h2, one h1 per page).
 */
export function PageHeader({
  title,
  description,
  children,
  sub = false,
}: {
  title: string;
  description: string;
  children?: ReactNode;
  sub?: boolean;
}) {
  const Heading = sub ? "h2" : "h1";
  const heading = (
    <div className="space-y-1">
      <Heading className={sub ? "text-lg font-semibold" : "text-2xl font-semibold"}>{title}</Heading>
      <p className="text-muted-foreground">{description}</p>
    </div>
  );
  return children ? (
    <div className="flex flex-wrap items-start justify-between gap-4">
      {heading}
      {children}
    </div>
  ) : (
    heading
  );
}

/** One block of a settings-like admin page: heading, short explanation, content. */
export function Section({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <section className="space-y-4">
      <div className="space-y-1">
        <h2 className="text-lg font-semibold">{title}</h2>
        {description && <p className="text-sm text-muted-foreground">{description}</p>}
      </div>
      {children}
    </section>
  );
}

/** A page that only says something, with optional buttons or links under it. */
export function MessageCard({ title, description, children }: { title: string; description: string; children?: ReactNode }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h1>{title}</h1>
        </CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      {children && <CardContent className="flex gap-2">{children}</CardContent>}
    </Card>
  );
}

/** The outcome of a form, told under it. */
export type Status = { ok: boolean; text: string };

export function StatusAlert({ status }: { status: Status | null }) {
  if (!status) return null;
  return (
    <Alert variant={status.ok ? "default" : "destructive"}>
      <AlertDescription>{status.text}</AlertDescription>
    </Alert>
  );
}

/** Status line + submit button at the bottom of a form; the button says "Save" unless `label` does otherwise. */
export function SaveBar({ pending, status, label }: { pending: boolean; status: Status | null; label?: string }) {
  const t = useTranslations("settings");
  return (
    <>
      <StatusAlert status={status} />
      <div>
        <BusyButton type="submit" pending={pending}>
          {label ?? t("save")}
        </BusyButton>
      </div>
    </>
  );
}

/** The error of a form, when there is one. */
export function FormError({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <Alert variant="destructive">
      <AlertDescription>{message}</AlertDescription>
    </Alert>
  );
}
