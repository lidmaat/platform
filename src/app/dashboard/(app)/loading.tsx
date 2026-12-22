import { getTranslations } from "next-intl/server";
import { Skeleton } from "@/components/ui/skeleton";

// Shown inside the admin frame while a page loads (the event page reads quite a bit).
export default async function AdminLoading() {
  const t = await getTranslations("errorPage");
  return (
    <div aria-busy="true" className="space-y-6">
      <span className="sr-only" role="status">
        {t("loading")}
      </span>
      <Skeleton className="h-8 w-64" />
      <Skeleton className="h-4 w-96 max-w-full" />
      <div className="space-y-3">
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-24 w-full" />
      </div>
    </div>
  );
}
