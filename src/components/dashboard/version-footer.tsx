"use client";

import { ArrowUpCircleIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "@/components/ui/sidebar";

/** A newer version to tell the administrator about. `dashboard`: the address of the dashboard that hosts this instance (ADR-014). */
export type AvailableUpdate = { version: string; dashboard: string | null };

/** The version this instance runs, for everyone; for an administrator also a newer one and how to get it. */
export function VersionFooter({ current, update }: { current: string; update: AvailableUpdate | null }) {
  const t = useTranslations("versionFooter");
  return (
    <SidebarMenu>
      {update && (
        <SidebarMenuItem>
          <Dialog>
            <DialogTrigger render={<SidebarMenuButton className="text-brand-dark" />}>
              <ArrowUpCircleIcon aria-hidden />
              <span>{t("badge", { version: update.version })}</span>
            </DialogTrigger>
            <DialogContent className="sm:max-w-lg">
              <DialogHeader>
                <DialogTitle>{t("title", { version: update.version })}</DialogTitle>
                <DialogDescription>
                  {t("running", { current })}{" "}
                  <a href={`https://github.com/lidmaat/platform/releases/tag/v${update.version}`} target="_blank" rel="noreferrer">
                    {t("notes")}
                  </a>
                </DialogDescription>
              </DialogHeader>
              {update.dashboard ? (
                <p>{t("hosted")}</p>
              ) : (
                <ol className="grid list-decimal gap-3 pl-5">
                  <li>
                    {t("stepBackup")}
                    <pre className="mt-1 overflow-x-auto rounded-md bg-muted px-3 py-2 font-mono text-xs select-all">
                      docker compose -f compose.prod.yaml restart backup
                    </pre>
                  </li>
                  <li>
                    {t("stepVersion")}
                    <pre className="mt-1 rounded-md bg-muted px-3 py-2 font-mono text-xs select-all">LIDMAAT_VERSION={update.version}</pre>
                  </li>
                  <li>
                    {t("stepPull")}
                    <pre className="mt-1 overflow-x-auto rounded-md bg-muted px-3 py-2 font-mono text-xs select-all">
                      docker compose -f compose.prod.yaml pull && docker compose -f compose.prod.yaml up -d
                    </pre>
                  </li>
                </ol>
              )}
              <DialogFooter showCloseButton>
                {update.dashboard && (
                  <Button render={<a href={`${update.dashboard}/dashboard`} target="_blank" rel="noreferrer" />}>{t("toDashboard")}</Button>
                )}
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </SidebarMenuItem>
      )}
      <SidebarMenuItem>
        <p className="px-2 font-mono text-xs text-muted-foreground group-data-[collapsible=icon]:hidden">v{current}</p>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}
