"use client";

import dynamic from "next/dynamic";
import { Skeleton } from "@/components/ui/skeleton";

// The text editor (TipTap) is large: loaded on its own, after the rest of the settings page.
export const DescriptionEditorLazy = dynamic(() => import("./description-editor").then((m) => m.DescriptionEditor), {
  ssr: false,
  loading: () => <Skeleton className="h-64 w-full" />,
});
