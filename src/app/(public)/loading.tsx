import { getTranslations } from "next-intl/server";
import { Skeleton } from "@/components/ui/skeleton";

// Shown inside the public frame while a buyer page loads (a busy hall can take a moment).
export default async function PublicLoading() {
  const t = await getTranslations("errorPage");
  return (
    <div aria-busy="true" className="space-y-6">
      <span className="sr-only" role="status">
        {t("loading")}
      </span>
      <Skeleton className="h-9 w-72 max-w-full" />
      <Skeleton className="h-4 w-96 max-w-full" />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <Skeleton className="h-72 w-full" />
        <Skeleton className="h-40 w-full" />
      </div>
    </div>
  );
}
