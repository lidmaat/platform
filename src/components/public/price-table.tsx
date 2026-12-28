import { useTranslations } from "next-intl";

/** What each ticket type costs: per zone of the seating plan, or as a list when there are no zones. */
export function PriceTable({
  types,
  zones,
}: {
  /** `price`: for seats without a zone. */
  types: { id: string; name: string; entry?: string | null; description: string; price: string }[];
  /** `prices` in the order of `types`. */
  zones: { key: string; name: string; color: string; prices: string[] }[];
}) {
  const t = useTranslations("public");
  if (zones.length === 0) {
    return (
      <ul className="divide-y rounded-xl lg:mr-86 border bg-card">
        {types.map((type) => (
          <li key={type.id} className="flex justify-between gap-4 px-4 py-3 text-sm">
            <span>
              {type.name}
              {type.entry && <span className="block">{type.entry}</span>}
              {type.description && <span className="block text-muted-foreground">{type.description}</span>}
            </span>
            <span className="tabular-nums">{type.price}</span>
          </li>
        ))}
      </ul>
    );
  }
  return (
    <div className="overflow-x-auto rounded-xl lg:mr-86 border bg-card">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b text-left">
            <th scope="col" className="px-4 py-3 font-medium">
              {t("zone")}
            </th>
            {types.map((type) => (
              <th key={type.id} scope="col" className="px-4 py-3 font-medium">
                {type.name}
                {type.entry && <span className="block font-normal">{type.entry}</span>}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {zones.map((z) => (
            <tr key={z.key} className="border-b last:border-0">
              <th scope="row" className="px-4 py-3 text-left font-normal">
                <span className="mr-2 inline-block size-3 rounded-full align-middle" style={{ backgroundColor: z.color }} aria-hidden />
                {z.name}
              </th>
              {z.prices.map((price, i) => (
                <td key={types[i]!.id} className="px-4 py-3 tabular-nums">
                  {price}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
