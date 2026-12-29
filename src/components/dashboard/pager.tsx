import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { LinkSpinner } from "@/components/common/link-spinner";
import { buttonVariants } from "@/components/ui/button";

// The parts of a filtered list whose filters are in the address: reading them, and the links to the other pages.

/** The search params of a page, one value each; an empty field counts as left out. */
export const firstParams = (raw: Record<string, string | string[] | undefined>) =>
  Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v || undefined]));

/** Links to the previous and next page, with the filters kept; nothing when one page holds it all. */
export async function Pager({
  namespace,
  basePath,
  filters,
  pages,
}: {
  namespace: "audit" | "orders";
  basePath: string;
  filters: { page: number } & Record<string, string | number | undefined>;
  pages: number;
}) {
  if (pages <= 1) return null;
  const t = await getTranslations(namespace);
  const { page } = filters;
  const link = (to: number, text: string) => {
    const query = new URLSearchParams(
      Object.entries({ ...filters, page: String(to) }).filter((e): e is [string, string] => typeof e[1] === "string"),
    );
    return (
      <Link href={`${basePath}?${query}`} className={buttonVariants({ variant: "outline", size: "sm" })}>
        <LinkSpinner />
        {text}
      </Link>
    );
  };
  return (
    <nav className="flex items-center gap-3" aria-label={t("pagination")}>
      {page > 1 && link(page - 1, t("previous"))}
      <span className="text-sm text-muted-foreground">{t("page", { page, pages })}</span>
      {page < pages && link(page + 1, t("next"))}
    </nav>
  );
}
